/**
 * THE RUN FENCE (0510, plan d8d386c6 item 1), driven through the real doors on
 * PGlite: a worker's run that was REPLACED can no longer write to its session.
 *
 * Rules out:
 *   - a claim that launches a second run while one is live (RUN_HELD), or
 *     that leaves the older, quiet run able to write;
 *   - a replaced run whose writes pass, or whose reads are refused;
 *   - a woken laptop's poll making its replaced run live again, or a replaced
 *     run read as live (the waker, "nobody runs it", the holder);
 *   - an older CLI (no claim) never fenced, or fencing a run that is live;
 *   - a hand-off or the session's end that leaves the run it replaced able to
 *     write, that fences another agent's run or a conversation that is not a
 *     worker's run, or that fences the run closing its own session;
 *   - a later row of a replaced run (another client key shape) read as live;
 *   - the poll reply naming another key's runs;
 *   - a claim's row drawn as a second runner beside its conversation's.
 *
 * Real: the migrations 0342 → 0510 (the table, its primary key), the runner
 * stamps, the claim, the fence, the roster and status doors. Stubbed: nothing
 * but the database handle (PGlite).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.setConfig({ testTimeout: 120_000 });

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import {
  runWithCallingKey,
  runWithClientKey,
  runWithRunReport,
  setSessionStatus,
  workUnitActorOf,
  writeSessionPatch,
} from "@synap/database";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import {
  assertRunNotFenced,
  checkLiveClaimedRun,
  claimRun,
  fencedProcessesAmong,
  readRequestRunFence,
  resetLazyClaims,
  RunSupersededError,
} from "../run-fence.js";
import {
  bumpRunningRunners,
  loadSessionRunners,
  reportRunnerState,
  resetRunnerReportDebounce,
} from "../session-runners.js";
import {
  attachSessionAgent,
  detachSessionAgent,
} from "../attach-session-agent.js";
import { readHandedToYou } from "../../discover/start-here.js";
import { registerFocusSessionsRoutes } from "../../../routers/hub-protocol/rest/focus-sessions.js";
import { OpenAPIHono } from "@hono/zod-openapi";
import { deriveSessionHolder } from "../session-holder.js";

const OWNER = randomUUID();
const MACHINE = randomUUID();
const AGENT = randomUUID();
const AGENT_2 = randomUUID();
const KEY = randomUUID();
const KEY_2 = randomUUID();
const CONV = randomUUID();

const MIGRATIONS = resolve(__dirname, "../../../../../database/migrations");
const migration = (f: string) => readFileSync(resolve(MIGRATIONS, f), "utf8");

let client: PGlite;
const q = <T>(sql: string, params?: unknown[]) =>
  client.query<T>(sql, params).then((r) => r.rows);
const db = () => holder.db as Parameters<typeof setSessionStatus>[0];

/** A process key, `<host>:<pid>:<launchedAtMs>`, unique per call. */
let pid = 1000;
const proc = (host = "mac-a") => `${host}:${++pid}:1765400000000`;

async function session(agentIds: string[] = [AGENT]): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, agent_ids, expected_outputs, metadata, criteria, created_at, updated_at, started_at)
     values ($1, $2, 'Ship billing', 'Ship billing', 'active', $3, '[]'::jsonb, '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
    [id, OWNER, agentIds]
  );
  return id;
}

/** A runner row as an earlier call left it. `epoch: null` = not a worker's run (the bridge). */
async function row(p: {
  session: string;
  proc: string;
  key?: string;
  agent?: string;
  epoch: number | null;
  seenSecondsAgo: number;
}): Promise<void> {
  const key = p.key ?? KEY;
  await q(
    `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, machine_user_id, process_key, process_host, run_epoch, state, first_seen_at, last_seen_at)
     values ($1, $2, $3, $4, $5, 'claude-code', $6, $7, $8, split_part($8::text, ':', 1), $9::int, 'busy',
       now() - make_interval(secs => $10::int + 60), now() - make_interval(secs => $10::int))`,
    [
      p.session,
      `key:${key}|conv:claude-code:${randomUUID()}`,
      OWNER,
      p.agent ?? AGENT,
      key,
      randomUUID(),
      MACHINE,
      p.proc,
      p.epoch,
      p.seenSecondsAgo,
    ]
  );
}

/**
 * A run that ENDED on its conversation's row while its claim's row
 * (`key:<id>`, no conversation, state unsaid) still reads open: ended is the
 * run's, never one row's (review of #1867).
 */
async function endedRunWithOpenClaimRow(session: string, processKey: string) {
  await row({ session, proc: processKey, epoch: 1, seenSecondsAgo: 600 });
  await q(
    `update session_runners set state = 'ended' where session_id = $1 and process_key = $2`,
    [session, processKey]
  );
  await q(
    `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, run_epoch, first_seen_at, last_seen_at)
     values ($1, $2, $3, $4, $5, '', '', $6, 1, now() - interval '20 minutes', now() - interval '10 minutes')`,
    [session, `key:${KEY}`, OWNER, AGENT, KEY, processKey]
  );
}

const fenceOf = async (session: string, processKey: string) =>
  (
    await q<{ fenced_by: string | null; run_epoch: number | null }>(
      `select fenced_by, run_epoch from session_runners where session_id = $1 and process_key = $2 order by fenced_by nulls last limit 1`,
      [session, processKey]
    )
  )[0];

/** One call of a worker's run: its key, its process, and (unless a bridge) its session. */
function asRun<T>(
  o: {
    proc: string;
    session?: string;
    key?: string;
    conv?: string;
    state?: string;
    verdict?: string;
    reason?: string;
  },
  fn: () => Promise<T>
): Promise<T> {
  const key = o.key ?? KEY;
  const headers: Record<string, string> = {
    "x-synap-runner": "synap-worker/1.13.1",
    ...(o.session ? { "x-synap-session": o.session } : {}),
    ...(o.verdict ? { "x-synap-run-verdict": o.verdict } : {}),
    ...(o.reason ? { "x-synap-run-reason": encodeURIComponent(o.reason) } : {}),
  };
  return runWithCallingKey(key, () =>
    runWithClientKey(
      `key:${key}|conv:claude-code:${o.conv ?? CONV}`,
      () => runWithRunReport((n) => headers[n.toLowerCase()], fn),
      null,
      o.proc,
      o.state ?? "busy"
    )
  );
}

const claim = (
  session: string,
  processKey: string,
  key: string = KEY,
  agent: string = AGENT
) =>
  claimRun({
    sessionId: session,
    ownerId: OWNER,
    agentUserId: agent,
    apiKeyId: key,
    processKey,
    clientKey: `key:${key}`,
    harness: "",
    conversationId: "",
    launchedBy: "worker",
  });

beforeAll(async () => {
  client = new PGlite();
  for (const t of allSchemaTables()) {
    if (t === (schema.sessionRunners as unknown)) continue;
    if (t === (schema.eventOutbox as unknown)) continue;
    await client.exec(pgliteTableDdl(t));
  }
  // The real table: its primary key is what the claim and the stamps upsert on.
  for (const f of [
    "0342_session_runners.sql",
    "0373_session_runners_process.sql",
    "0384_session_runners_state.sql",
    "0389_session_runners_model.sql",
    "0497_session_runners_run_end.sql",
    "0510_session_runners_fence.sql",
    "0537_session_runners_verdict_reason.sql",
    "0538_session_runners_fence_actor.sql",
    "0557_session_runners_reason_code.sql",
    // The open-block index a run's end upserts on.
    "0572_session_blocks.sql",
    // The outbox as shipped (its dedupe index): a run's end owes its fact.
    "0502_event_outbox.sql",
  ])
    await client.exec(migration(f));
  // The derived DDL carries no index: the roster enrolment's
  // `on conflict (channel_id, member_id)` needs the real unique one
  // (0000_baseline_schema.sql, `channel_members_channel_member_unique`).
  await client.exec(
    `create unique index if not exists "channel_members_channel_member_unique"
       on "channel_members" ("channel_id", "member_id");`
  );
  holder.db = drizzle(client, { schema });
  await q(
    `insert into users (id, email, name, user_type, agent_type, host_user_id) values
      ($1, 'o@x.test', 'Owner', 'human', null, null),
      ($2, 'm@x.test', 'devbox', 'agent', 'machine', null),
      ($3, 'a@x.test', 'Claude', 'agent', 'claude-code', $2),
      ($4, 'b@x.test', 'Codex', 'agent', 'codex', $2)`,
    [OWNER, MACHINE, AGENT, AGENT_2]
  );
});

beforeEach(() => {
  resetRunnerReportDebounce();
  resetLazyClaims();
});

describe("the claim (option B)", () => {
  it("the first run of a session gets epoch 1; the same process again gets the same epoch", async () => {
    const s = await session();
    const p = proc();
    const first = await claim(s, p);
    expect(first).toMatchObject({ status: "claimed", epoch: 1 });
    // claimedAt: the pod's time of the claim, the same on a repeat.
    const at = (first as { claimedAt: string }).claimedAt;
    expect(Math.abs(Date.parse(at) - Date.now())).toBeLessThan(60_000);
    expect(await claim(s, p)).toEqual({
      status: "claimed",
      epoch: 1,
      claimedAt: at,
    });
    expect(await fenceOf(s, p)).toEqual({ fenced_by: null, run_epoch: 1 });
  });

  it("another worker run still live: RUN_HELD, nothing written, nothing fenced", async () => {
    const s = await session();
    const live = proc("devbox");
    await row({ session: s, proc: live, epoch: 1, seenSecondsAgo: 10 });
    const p = proc();
    const held = await claim(s, p);
    expect(held).toMatchObject({
      status: "held",
      heldBy: { process: live },
    });
    expect(await fenceOf(s, p)).toBeUndefined();
    expect(await fenceOf(s, live)).toEqual({ fenced_by: null, run_epoch: 1 });
  });

  it("the older run went quiet: the claim fences it, takes epoch 2; the older run's writes are refused, its reads pass, the newer's pass", async () => {
    const s = await session();
    const old = proc("laptop");
    await row({ session: s, proc: old, epoch: 1, seenSecondsAgo: 600 });
    const p = proc("devbox");
    expect(await claim(s, p)).toMatchObject({ status: "claimed", epoch: 2 });
    expect(await fenceOf(s, old)).toEqual({ fenced_by: p, run_epoch: 1 });

    // The replaced run: its writes are refused (409 RUN_SUPERSEDED, by, epoch).
    const refused = await asRun({ proc: old, session: s }, () =>
      assertRunNotFenced().then(
        () => null,
        (e: unknown) => e
      )
    );
    expect(refused).toBeInstanceOf(RunSupersededError);
    expect(refused).toMatchObject({
      statusCode: 409,
      code: "RUN_SUPERSEDED",
      context: { by: p, epoch: 2 },
    });
    expect((refused as Error).message).toMatch(
      /replaced \(run 2 took over on devbox .*do not retry, do not post, do not push\. End\.$/
    );
    // The run that took over, and a call naming no run (the bridge), pass.
    await expect(
      asRun({ proc: p, session: s }, () => assertRunNotFenced())
    ).resolves.toBeUndefined();
    expect(await asRun({ proc: old }, () => readRequestRunFence())).toBeNull();

    // Read: the replaced run is ended, not live, with its mark.
    const runners = await loadSessionRunners(s);
    expect(runners.find((r) => r.processId === old)).toMatchObject({
      live: false,
      state: "ended",
      epoch: 1,
      fenced: { by: p, epoch: 2 },
    });
    expect(runners.find((r) => r.processId === p)).toMatchObject({
      epoch: 2,
      live: true,
    });
    expect(runners.find((r) => r.processId === p)).not.toHaveProperty("fenced");
  });

  it("a process already replaced cannot claim again: RUN_SUPERSEDED", async () => {
    const s = await session();
    const old = proc("laptop");
    await row({ session: s, proc: old, epoch: 1, seenSecondsAgo: 600 });
    await claim(s, proc("devbox"));
    expect(await claim(s, old)).toMatchObject({
      status: "superseded",
      fence: { kind: "run", epoch: 2 },
    });
  });

  it("another person's session: not yours, nothing written", async () => {
    const s = await session();
    await q(`update focus_sessions set user_id = $2 where id = $1`, [
      s,
      randomUUID(),
    ]);
    const p = proc();
    expect(await claim(s, p)).toEqual({ status: "not_yours" });
    expect(await fenceOf(s, p)).toBeUndefined();
  });

  it("a session taken off the agent, ended, or never handed to it: not yours, nothing written (review of #1867)", async () => {
    // Detached: the hand-off fenced its runs, and a claim must not start one.
    const detached = await session([AGENT, AGENT_2]);
    await detachSessionAgent({
      sessionId: detached,
      agentId: AGENT,
      userId: OWNER,
    });
    // Ended: nothing is launched on finished work.
    const closed = await session();
    await setSessionStatus(db(), {
      sessionId: closed,
      from: "active",
      to: "closed",
      actor: workUnitActorOf(OWNER, null),
    });
    // Another agent of the same person, never on its roster.
    const others = await session([AGENT]);
    const cases: Array<[string, string]> = [
      [detached, AGENT],
      [closed, AGENT],
      [others, AGENT_2],
    ];
    for (const [s, agent] of cases) {
      const p = proc();
      expect({ s, r: await claim(s, p, KEY, agent) }).toEqual({
        s,
        r: { status: "not_yours" },
      });
      expect(await fenceOf(s, p)).toBeUndefined();
    }
  });

  it("a run that ENDED holds nothing: a resume right after its end claims at once (review of #1867)", async () => {
    // The claim writes a row on the key (`key:<id>`, no conversation); the
    // run's end report names its conversation. The end must end the run,
    // claim row included, or the resume reads RUN_HELD for 90-150 s.
    const s = await session();
    const first = proc("devbox");
    expect(await claim(s, first)).toMatchObject({
      status: "claimed",
      epoch: 1,
    });
    await asRun({ proc: first, session: s, state: "ended" }, () =>
      reportRunnerState({ personId: OWNER, agentUserId: AGENT })
    );
    const states = await q<{ state: string | null }>(
      `select state from session_runners where session_id = $1 and process_key = $2`,
      [s, first]
    );
    expect(states.map((r) => r.state)).toEqual(["ended", "ended"]);
    expect(await claim(s, proc("devbox"))).toMatchObject({
      status: "claimed",
      epoch: 2,
    });
  });

  it("a subagent's end ends its own rows only: its lead and the other subagents of the process go on", async () => {
    const mine = await session();
    const lead = await session();
    const p = proc("laptop");
    const helper = (n: number) => `claude-code-subagent:${CONV}/agent-${n}/x`;
    const add = (s: string, name: string) =>
      q(
        `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, first_seen_at, last_seen_at)
         values ($1, $2, $3, $4, $5, split_part($6::text, ':', 1), split_part($6::text, ':', 2), $7, 'busy', now(), now())`,
        [s, `key:${KEY}|conv:${name}`, OWNER, AGENT, KEY, name, p]
      );
    await add(lead, `claude-code:${CONV}`);
    await add(lead, helper(1));
    await add(mine, helper(1));
    await add(mine, helper(2));
    const says = (name: string) =>
      runWithCallingKey(KEY, () =>
        runWithClientKey(
          `key:${KEY}|conv:${name}`,
          () => reportRunnerState({ personId: OWNER, agentUserId: AGENT }),
          null,
          p,
          "ended"
        )
      );
    const live = async () =>
      (
        await q<{ client_key: string }>(
          `select client_key from session_runners where process_key = $1 and state = 'busy' order by client_key`,
          [p]
        )
      ).map((r) => r.client_key.split("|conv:")[1]);

    expect(await says(helper(1))).toBe(2);
    expect(await live()).toEqual([`claude-code:${CONV}`, helper(2)].sort());
    // The lead's own end is the process's: nothing of it is left running.
    expect(await says(`claude-code:${CONV}`)).toBe(2);
    expect(await live()).toEqual([]);
  });

  it("a process with an ended row is never the one holding the session, whatever row of it is still in the window", async () => {
    // Rows an earlier pod left: the run's conversation row said `ended`, its
    // claim's row (no conversation, state unsaid) is still in the window.
    const s = await session();
    const done = proc("devbox");
    await row({ session: s, proc: done, epoch: 1, seenSecondsAgo: 5 });
    await q(
      `update session_runners set state = 'ended' where session_id = $1 and process_key = $2`,
      [s, done]
    );
    await q(
      `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, run_epoch, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5, '', '', $6, 1, now() - interval '2 minutes', now() - interval '5 seconds')`,
      [s, `key:${KEY}`, OWNER, AGENT, KEY, done]
    );
    expect(await claim(s, proc("devbox"))).toMatchObject({
      status: "claimed",
      epoch: 2,
    });
  });

  it("a run that ended is not REPLACED by the next claim: no 'took over' line after a normal end", async () => {
    const s = await session();
    const done = proc("laptop");
    await row({ session: s, proc: done, epoch: 1, seenSecondsAgo: 600 });
    await q(
      `update session_runners set state = 'ended' where session_id = $1`,
      [s]
    );
    const p = proc("devbox");
    expect(await claim(s, p)).toMatchObject({ status: "claimed", epoch: 2 });
    expect(await fenceOf(s, done)).toEqual({ fenced_by: null, run_epoch: 1 });
    await q(
      `update session_runners set state = 'busy' where session_id = $1 and process_key = $2`,
      [s, p]
    );
    const h = deriveSessionHolder({
      session: { status: "active", agentIds: [AGENT], expectedOutputs: [] },
      externalAgent: null,
      runners: await loadSessionRunners(s),
      live: { turnInFlight: false, since: null, lastAt: null },
      waitingOn: [],
      now: Date.now(),
    });
    expect(h.runner).toMatchObject({ live: true });
    expect(h.runner).not.toHaveProperty("tookOver");
  });

  it("a run that ended on ONE of its rows is not replaced by the next claim on its other row", async () => {
    const s = await session();
    const done = proc("laptop");
    await endedRunWithOpenClaimRow(s, done);
    expect(await claim(s, proc("devbox"))).toMatchObject({
      status: "claimed",
      epoch: 2,
    });
    expect((await fenceOf(s, done))!.fenced_by).toBeNull();
  });
});

describe("a replaced run stays replaced", () => {
  it("a woken laptop's poll never makes it live again", async () => {
    const s = await session();
    const old = proc("laptop");
    await row({ session: s, proc: old, epoch: 1, seenSecondsAgo: 600 });
    const p = proc("devbox");
    await claim(s, p);
    await q(
      `update session_runners set last_seen_at = now() - interval '2 minutes' where session_id = $1`,
      [s]
    );
    // The poll names both runs: only the one that holds the session moves.
    expect(
      await asRun({ proc: proc("poll") }, () =>
        bumpRunningRunners({ running: [old, p] })
      )
    ).toBe(1);
    // Even seen a moment ago, a replaced run is not live (THE runner rule).
    await q(
      `update session_runners set last_seen_at = now() where session_id = $1 and process_key = $2`,
      [s, old]
    );
    expect(
      (await loadSessionRunners(s)).find((r) => r.processId === old)
    ).toMatchObject({ live: false, state: "ended" });
  });

  it("a later row of a replaced run (another conversation shape) is replaced too", async () => {
    const s = await session();
    const old = proc("laptop");
    await claim(s, old);
    await q(
      `update session_runners set last_seen_at = now() - interval '10 minutes' where session_id = $1`,
      [s]
    );
    await claim(s, proc("devbox"));
    // The replaced run calls again, naming a conversation it had not named.
    await asRun({ proc: old, session: s, conv: randomUUID() }, () =>
      reportRunnerState({ personId: OWNER, agentUserId: AGENT })
    );
    const rows = await q<{ fenced_at: string | null; run_epoch: number }>(
      `select fenced_at, run_epoch from session_runners where session_id = $1 and process_key = $2`,
      [s, old]
    );
    expect(rows.length).toBe(2);
    for (const r of rows) {
      expect(r.fenced_at).not.toBeNull();
      expect(r.run_epoch).toBe(1);
    }
  });

  it("a replaced run's late end keeps its verdict and reason off its row: the session reads the stop, not the run's own word", async () => {
    const s = await session();
    const old = proc("laptop");
    await claim(s, old);
    await q(
      `update session_runners set last_seen_at = now() - interval '10 minutes' where session_id = $1`,
      [s]
    );
    await claim(s, proc("devbox"));
    await asRun(
      {
        proc: old,
        session: s,
        state: "ended",
        verdict: "blocked",
        reason: "nobody answered",
      },
      () => reportRunnerState({ personId: OWNER, agentUserId: AGENT })
    );
    const rows = await q<{
      fenced_at: string | null;
      verdict: string | null;
      verdict_reason: string | null;
    }>(
      `select fenced_at, verdict, verdict_reason from session_runners where session_id = $1 and process_key = $2`,
      [s, old]
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.fenced_at).not.toBeNull();
      expect(r.verdict).toBeNull();
      expect(r.verdict_reason).toBeNull();
    }
    // Nor does it reach the event chain: a replaced run owes no run_ended.
    expect(
      await q(
        `select id from event_outbox where subject_key = $1 and type = 'focus_session.run_ended.completed'`,
        [`focus_session:${s}`]
      )
    ).toEqual([]);
  });

  it("the poll reply names the caller's replaced runs, never another key's", async () => {
    const s = await session();
    const old = proc("laptop");
    await row({ session: s, proc: old, epoch: 1, seenSecondsAgo: 600 });
    const p = proc("devbox");
    await claim(s, p);
    expect(
      await asRun({ proc: proc("poll") }, () => fencedProcessesAmong([old, p]))
    ).toEqual([{ process: old, cause: "run" }]);
    expect(
      await asRun({ proc: proc("poll"), key: KEY_2 }, () =>
        fencedProcessesAmong([old, p])
      )
    ).toEqual([]);
  });

  it("a claim's row and its conversation's row are ONE runner", async () => {
    const s = await session();
    const p = proc();
    await claim(s, p);
    await asRun({ proc: p, session: s }, () =>
      reportRunnerState({ personId: OWNER, agentUserId: AGENT })
    );
    const runners = await loadSessionRunners(s);
    expect(runners).toHaveLength(1);
    expect(runners[0]).toMatchObject({
      processId: p,
      harness: "claude-code",
      conversationId: CONV,
      epoch: 1,
    });
  });
});

describe("the lazy claim (a CLI that never calls the claim door)", () => {
  it("the run's first call naming its session takes the next epoch and fences the older runs that are not live, never a live one", async () => {
    const s = await session();
    const quiet = proc("laptop");
    const live = proc("devbox");
    await row({ session: s, proc: quiet, epoch: 1, seenSecondsAgo: 600 });
    await row({
      session: s,
      proc: live,
      key: KEY_2,
      epoch: 2,
      seenSecondsAgo: 5,
    });
    const p = proc("mac-b");
    await asRun({ proc: p, session: s }, () =>
      reportRunnerState({ personId: OWNER, agentUserId: AGENT })
    );
    expect(await fenceOf(s, p)).toEqual({ fenced_by: null, run_epoch: 3 });
    expect(await fenceOf(s, quiet)).toEqual({ fenced_by: p, run_epoch: 1 });
    expect(await fenceOf(s, live)).toEqual({ fenced_by: null, run_epoch: 2 });
  });

  it("liveness is the RUN's: an older run live on one of its rows is never fenced for a quiet other row", async () => {
    const s = await session();
    const older = proc("devbox");
    // Two conversation rows of one run: one quiet, one live.
    await row({ session: s, proc: older, epoch: 1, seenSecondsAgo: 600 });
    await row({ session: s, proc: older, epoch: 1, seenSecondsAgo: 5 });
    const p = proc("mac-b");
    await asRun({ proc: p, session: s, key: KEY_2 }, () =>
      reportRunnerState({ personId: OWNER, agentUserId: AGENT })
    );
    const fenced = await q<{ fenced_by: string | null }>(
      `select fenced_by from session_runners where session_id = $1 and process_key = $2`,
      [s, older]
    );
    expect(fenced.map((r) => r.fenced_by)).toEqual([null, null]);
  });

  it("a conversation that names no session (the bridge) gets no epoch and is never fenced", async () => {
    const s = await session();
    const quiet = proc("laptop");
    await row({ session: s, proc: quiet, epoch: 1, seenSecondsAgo: 600 });
    const bridge = proc("mac-b");
    await row({ session: s, proc: bridge, epoch: null, seenSecondsAgo: 5 });
    await asRun({ proc: bridge }, () =>
      reportRunnerState({ personId: OWNER, agentUserId: AGENT })
    );
    expect(await fenceOf(s, bridge)).toEqual({
      fenced_by: null,
      run_epoch: null,
    });
    expect(await fenceOf(s, quiet)).toEqual({ fenced_by: null, run_epoch: 1 });
  });
});

describe("who else fences", () => {
  it("a hand-off taking the agent off fences its worker runs, never another agent's nor a non-worker conversation", async () => {
    const s = await session([AGENT, AGENT_2]);
    const mine = proc("laptop");
    const other = proc("devbox");
    const bridge = proc("mac-b");
    await row({ session: s, proc: mine, epoch: 1, seenSecondsAgo: 5 });
    await row({
      session: s,
      proc: other,
      key: KEY_2,
      agent: AGENT_2,
      epoch: 2,
      seenSecondsAgo: 5,
    });
    await row({ session: s, proc: bridge, epoch: null, seenSecondsAgo: 5 });
    expect(
      await detachSessionAgent({ sessionId: s, agentId: AGENT, userId: OWNER })
    ).toMatchObject({ status: "detached", removed: true });
    expect(await fenceOf(s, mine)).toEqual({
      fenced_by: "handoff",
      run_epoch: 1,
    });
    expect((await fenceOf(s, other))!.fenced_by).toBeNull();
    expect((await fenceOf(s, bridge))!.fenced_by).toBeNull();
    const refused = await asRun({ proc: mine, session: s }, () =>
      readRequestRunFence()
    );
    // No run took over a hand-off: no epoch (never the session's newest).
    expect(refused).toMatchObject({
      kind: "handoff",
      by: "handoff",
      epoch: null,
    });
  });

  it("a CHILD ACT fences with its cause and who did it (0538): the poll says why, the write is refused in its words", async () => {
    const s = await session([AGENT]);
    const mine = proc("laptop");
    await row({ session: s, proc: mine, epoch: 1, seenSecondsAgo: 5 });
    expect(
      await detachSessionAgent({
        sessionId: s,
        agentId: AGENT,
        userId: OWNER,
        fence: { cause: "stop", actor: { userId: OWNER } },
      })
    ).toMatchObject({ status: "detached", removed: true, fenced: 1 });
    const [who] = await q<{
      fenced_by: string;
      fenced_by_user_id: string | null;
      fenced_by_agent_id: string | null;
    }>(
      `select fenced_by, fenced_by_user_id, fenced_by_agent_id from session_runners where session_id = $1 and process_key = $2`,
      [s, mine]
    );
    expect(who).toEqual({
      fenced_by: "stop",
      fenced_by_user_id: OWNER,
      fenced_by_agent_id: null,
    });
    expect(
      await asRun({ proc: proc("poll") }, () => fencedProcessesAmong([mine]))
    ).toEqual([{ process: mine, cause: "stop" }]);
    const refused = await asRun({ proc: mine, session: s }, () =>
      assertRunNotFenced().then(
        () => null,
        (e: unknown) => e
      )
    );
    expect(refused).toBeInstanceOf(RunSupersededError);
    expect((refused as Error).message).toMatch(
      /replaced \(the person stopped this run at .*\)\. Stop now/
    );
  });

  it("a fence that recorded no cause is named without one: never guessed as `closed`", async () => {
    const s = await session([AGENT]);
    const mine = proc("laptop");
    await row({ session: s, proc: mine, epoch: 1, seenSecondsAgo: 5 });
    await q(
      `update session_runners set fenced_at = now(), fenced_by = null where session_id = $1 and process_key = $2`,
      [s, mine]
    );
    expect(
      await asRun({ proc: proc("poll") }, () => fencedProcessesAmong([mine]))
    ).toEqual([{ process: mine }]);
  });

  it("a later row of a run a child act fenced carries WHO fenced it too, not only why (0538)", async () => {
    const s = await session([AGENT]);
    const mine = proc("laptop");
    await row({ session: s, proc: mine, epoch: 1, seenSecondsAgo: 5 });
    await detachSessionAgent({
      sessionId: s,
      agentId: AGENT,
      userId: OWNER,
      fence: { cause: "stop", actor: { userId: OWNER, agentUserId: AGENT_2 } },
    });
    // The stopped run calls again, naming a conversation it had not named.
    await asRun({ proc: mine, session: s, conv: randomUUID() }, () =>
      reportRunnerState({ personId: OWNER, agentUserId: AGENT })
    );
    const rows = await q<{
      fenced_by: string | null;
      fenced_by_user_id: string | null;
      fenced_by_agent_id: string | null;
    }>(
      `select fenced_by, fenced_by_user_id, fenced_by_agent_id from session_runners where session_id = $1 and process_key = $2`,
      [s, mine]
    );
    expect(rows.length).toBe(2);
    for (const r of rows) {
      expect(r).toEqual({
        fenced_by: "stop",
        fenced_by_user_id: OWNER,
        fenced_by_agent_id: AGENT_2,
      });
    }
  });

  it("a wholesale roster replace that also brings an agent fences the dropped one as a reassign, with who", async () => {
    const s = await session([AGENT]);
    const mine = proc("laptop");
    await row({ session: s, proc: mine, epoch: 1, seenSecondsAgo: 5 });
    await writeSessionPatch(db(), {
      sessionId: s,
      set: { agentIds: [AGENT_2] },
      actor: workUnitActorOf(OWNER, null),
    });
    expect(await fenceOf(s, mine)).toEqual({
      fenced_by: "reassign",
      run_epoch: 1,
    });
  });

  it("a wholesale roster replace fences the runs of the agents it drops", async () => {
    const s = await session([AGENT, AGENT_2]);
    const mine = proc("laptop");
    const other = proc("devbox");
    await row({ session: s, proc: mine, epoch: 1, seenSecondsAgo: 5 });
    await row({
      session: s,
      proc: other,
      key: KEY_2,
      agent: AGENT_2,
      epoch: 2,
      seenSecondsAgo: 5,
    });
    await writeSessionPatch(db(), {
      sessionId: s,
      set: { agentIds: [AGENT_2] },
      actor: workUnitActorOf(OWNER, null),
    });
    expect((await fenceOf(s, mine))!.fenced_by).toBe("handoff");
    expect((await fenceOf(s, other))!.fenced_by).toBeNull();
  });

  it("the session ending fences every worker run, except the run that closes it", async () => {
    const s = await session([AGENT, AGENT_2]);
    const quiet = proc("laptop");
    const closer = proc("devbox");
    const bridge = proc("mac-b");
    await row({ session: s, proc: quiet, epoch: 1, seenSecondsAgo: 600 });
    await row({
      session: s,
      proc: closer,
      key: KEY_2,
      agent: AGENT_2,
      epoch: 2,
      seenSecondsAgo: 5,
    });
    await row({ session: s, proc: bridge, epoch: null, seenSecondsAgo: 5 });
    await asRun({ proc: closer, session: s, key: KEY_2 }, () =>
      setSessionStatus(db(), {
        sessionId: s,
        from: "active",
        to: "closed",
        actor: workUnitActorOf(OWNER, AGENT_2),
      })
    );
    expect((await fenceOf(s, quiet))!.fenced_by).toBe("closed");
    expect((await fenceOf(s, closer))!.fenced_by).toBeNull();
    expect((await fenceOf(s, bridge))!.fenced_by).toBeNull();
  });

  it("a run that already ENDED is not fenced by the person's close: its settle still lands", async () => {
    const s = await session();
    const done = proc("laptop");
    await row({ session: s, proc: done, epoch: 1, seenSecondsAgo: 30 });
    await q(
      `update session_runners set state = 'ended' where session_id = $1`,
      [s]
    );
    await setSessionStatus(db(), {
      sessionId: s,
      from: "active",
      to: "closed",
      actor: workUnitActorOf(OWNER, null),
    });
    expect((await fenceOf(s, done))!.fenced_by).toBeNull();
    expect(
      await asRun({ proc: done, session: s }, () => readRequestRunFence())
    ).toBeNull();
  });

  it("a run that ended on ONE of its rows is not fenced by the close on its other row", async () => {
    const s = await session();
    const done = proc("laptop");
    await endedRunWithOpenClaimRow(s, done);
    await setSessionStatus(db(), {
      sessionId: s,
      from: "active",
      to: "closed",
      actor: workUnitActorOf(OWNER, null),
    });
    expect((await fenceOf(s, done))!.fenced_by).toBeNull();
  });

  it("a subagent's end is not its lead's run's: the run still holds the session, passes the live check, and is fenced by the close", async () => {
    const s = await session();
    const p = proc("laptop");
    await row({ session: s, proc: p, epoch: 1, seenSecondsAgo: 5 });
    const name = `claude-code-subagent:${CONV}/agent-1/x`;
    await q(
      `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, run_epoch, state, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, $5, split_part($6::text, ':', 1), split_part($6::text, ':', 2), $7, 1, 'ended', now(), now())`,
      [s, `key:${KEY}|conv:${name}`, OWNER, AGENT, KEY, name, p]
    );
    expect(await claim(s, proc("devbox"))).toMatchObject({ status: "held" });
    expect(
      await checkLiveClaimedRun({
        sessionId: s,
        ownerId: OWNER,
        agentUserId: AGENT,
        apiKeyId: KEY,
        processKey: p,
        epoch: 1,
      })
    ).toEqual({ status: "live", epoch: 1 });
    await setSessionStatus(db(), {
      sessionId: s,
      from: "active",
      to: "closed",
      actor: workUnitActorOf(OWNER, null),
    });
    expect((await fenceOf(s, p))!.fenced_by).toBe("closed");
  });

  it("a wholesale roster replace is ONE update of the session: the hand marks ride it", async () => {
    // Counted by a trigger: the doors' own statements, transactions included.
    await client.exec(`
      create table if not exists fs_update_count (session_id uuid);
      create or replace function fs_count_update() returns trigger language plpgsql as $$
        begin insert into fs_update_count values (new.id); return new; end $$;
      drop trigger if exists fs_count on focus_sessions;
      create trigger fs_count after update on focus_sessions for each row execute function fs_count_update();
    `);
    try {
      const s = await session([AGENT]);
      await writeSessionPatch(db(), {
        sessionId: s,
        set: { agentIds: [AGENT, AGENT_2], progress: 10 },
        actor: workUnitActorOf(OWNER, null),
      });
      const [n] = await q<{ n: number }>(
        `select count(*)::int as n from fs_update_count where session_id = $1`,
        [s]
      );
      expect(n!.n).toBe(1);
      const [meta] = await q<{ marked: string | null }>(
        `select metadata -> 'handedAt' ->> $2 as marked from focus_sessions where id = $1`,
        [s, AGENT_2]
      );
      expect(meta!.marked).not.toBeNull();
    } finally {
      await client.exec(`drop trigger if exists fs_count on focus_sessions;`);
    }
  });
});

describe("the holder names the run it took over from", () => {
  it("the live run's holder runner carries the replaced run's computer and when it was last heard", async () => {
    const s = await session();
    const old = proc("laptop");
    await row({ session: s, proc: old, epoch: 1, seenSecondsAgo: 600 });
    const p = proc("devbox");
    await claim(s, p);
    await q(
      `update session_runners set state = 'busy' where session_id = $1 and process_key = $2`,
      [s, p]
    );
    const h = deriveSessionHolder({
      session: { status: "active", agentIds: [AGENT], expectedOutputs: [] },
      externalAgent: null,
      runners: await loadSessionRunners(s),
      live: { turnInFlight: false, since: null, lastAt: null },
      waitingOn: [],
      now: Date.now(),
    });
    // The replaced run's computer by NAME, as the pod reads it (`computerOf`):
    // its machine is "devbox", though its process named the host "laptop".
    expect(h.runner).toMatchObject({
      live: true,
      tookOver: { epoch: 2, from: { computer: "devbox" } },
    });
  });
});

describe("the claim door (Hub)", () => {
  function door(o: { runner?: string; agent?: string } = {}) {
    const a = new OpenAPIHono();
    a.use("*", async (c, next) => {
      c.set("userId" as never, OWNER as never);
      c.set("scopes" as never, ["hub-protocol.write"] as never);
      c.set("agentUserId" as never, (o.agent ?? AGENT) as never);
      await next();
    });
    registerFocusSessionsRoutes(a as never);
    return (session: string, processKey: string) =>
      runWithCallingKey(KEY, async () => {
        const res = await a.request(`/focus-sessions/${session}/run-claim`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(o.runner ? { "x-synap-runner": o.runner } : {}),
          },
          body: JSON.stringify({ process: processKey }),
        });
        return {
          status: res.status,
          body: (await res.json()) as Record<string, unknown>,
        };
      });
  }

  it("200 {epoch, claimedAt}", async () => {
    const s = await session();
    const r = await door({ runner: "synap-worker/9.0.0" })(s, proc());
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ epoch: 1, claimedAt: expect.any(String) });
  });

  it("a session that is not the key's person's is 403 SESSION_NOT_YOURS, never 404 (a 404 tells the CLI to launch)", async () => {
    const s = await session();
    await q(`update focus_sessions set user_id = $2 where id = $1`, [
      s,
      randomUUID(),
    ]);
    const r = await door()(s, proc());
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ code: "SESSION_NOT_YOURS" });
    const gone = await door()(randomUUID(), proc());
    expect(gone.status).toBe(403);
  });

  it("a CLI below the minimum is 426 cli_outdated with its computer, and claims nothing", async () => {
    const s = await session();
    const p = proc();
    const r = await door({ runner: "synap-worker/1.0.0" })(s, p);
    expect(r.status).toBe(426);
    expect(r.body).toMatchObject({
      code: "cli_outdated",
      current: "1.0.0",
      minimum: expect.any(String),
      computer: { id: MACHINE, name: "devbox" },
    });
    expect(await fenceOf(s, p)).toBeUndefined();
  });
});

describe("handedAt: when THIS agent was last put on the roster", () => {
  // Agents of their own: the read is capped, and earlier tests hand AGENT
  // many sessions.
  const HA = randomUUID();
  const HB = randomUUID();
  beforeAll(async () => {
    await q(
      `insert into users (id, email, name, user_type, agent_type, host_user_id) values
        ($1, 'ha@x.test', 'Handed A', 'agent', 'claude-code', $3),
        ($2, 'hb@x.test', 'Handed B', 'agent', 'codex', $3)`,
      [HA, HB, MACHINE]
    );
  });
  const handedAt = async (s: string, agent: string = HA) => {
    const r = await readHandedToYou(OWNER, agent);
    if (!("items" in r))
      throw new Error(`handedToYou unread: ${JSON.stringify(r)}`);
    return r.items.find((i) => i.id === s)?.handedAt;
  };
  const START = "2026-11-01T10:00:00.000Z";
  const OLD = "2026-12-01T10:00:00.000Z";
  const pinMark = (s: string, agent: string = HA) =>
    q(
      `update focus_sessions set metadata = jsonb_set(metadata, '{handedAt}', jsonb_build_object($2::text, $3::text)) where id = $1`,
      [s, agent, OLD]
    );

  it("moves when the agent is added; never on a roster patch that keeps it; again on a re-add", async () => {
    const HA_3 = HB;
    const s = await session([HA_3]);
    // A room: every attach enrols the agent there (the trace of a hand), and
    // the mark, not that trace, is the hand time once there is one.
    await q(
      `update focus_sessions set started_at = $2::timestamptz, created_at = $2::timestamptz, channel_id = $3 where id = $1`,
      [s, START, randomUUID()]
    );
    // Added now: handed now, not at the session's start.
    await attachSessionAgent({ sessionId: s, agentId: HA, userId: OWNER });
    expect(Date.now() - Date.parse((await handedAt(s))!)).toBeLessThan(60_000);

    // Pin the mark in the past so a move would show.
    await pinMark(s);
    expect(await handedAt(s)).toBe(OLD);
    // Another agent taken off, the agent attached again, a wholesale set
    // that already holds it: none moves it.
    await detachSessionAgent({ sessionId: s, agentId: HA_3, userId: OWNER });
    await attachSessionAgent({ sessionId: s, agentId: HA, userId: OWNER });
    await writeSessionPatch(db(), {
      sessionId: s,
      set: { agentIds: [HA_3, HA] },
      actor: workUnitActorOf(OWNER, null),
    });
    expect(await handedAt(s)).toBe(OLD);

    // Taken off and handed again: it moves.
    await detachSessionAgent({ sessionId: s, agentId: HA, userId: OWNER });
    await attachSessionAgent({ sessionId: s, agentId: HA, userId: OWNER });
    expect(Date.now() - Date.parse((await handedAt(s))!)).toBeLessThan(60_000);
  });

  it("a room made after the hand (a lazy room enrols the roster) never moves a hand that has its mark", async () => {
    const s = await session([HB]);
    await attachSessionAgent({ sessionId: s, agentId: HA, userId: OWNER });
    await pinMark(s);
    // The room is created now and the roster enrolled in it.
    const room = randomUUID();
    await q(`update focus_sessions set channel_id = $2 where id = $1`, [
      s,
      room,
    ]);
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind, role, created_at)
       values ($1, $3, $4, 'ai_agent', 'member', now()), ($2, $3, $5, 'ai_agent', 'member', now())`,
      [randomUUID(), randomUUID(), room, HA, HB]
    );
    expect(await handedAt(s)).toBe(OLD);
  });

  it("a mark that is not an instant counts as none: the read never fails (a forged or broken value)", async () => {
    const s = await session([HB, HA]);
    await q(
      `update focus_sessions set started_at = $2::timestamptz where id = $1`,
      [s, START]
    );
    for (const bad of [
      "not-a-date",
      "2026-02-30T10:00:00.000Z",
      "2026-13-01T10:00:00Z",
      "",
    ]) {
      await q(
        `update focus_sessions set metadata = jsonb_build_object('handedAt', jsonb_build_object($2::text, $3::text)) where id = $1`,
        [s, HA, bad]
      );
      expect({ bad, at: await handedAt(s) }).toEqual({ bad, at: START });
    }
    // A mark that IS an instant, as `to_jsonb(now())` writes one, is read.
    await q(
      `update focus_sessions set metadata = jsonb_build_object('handedAt', jsonb_build_object($2::text, to_jsonb($3::timestamptz))) where id = $1`,
      [s, HA, OLD]
    );
    expect(await handedAt(s)).toBe(OLD);
  });

  it("a wholesale roster set that BRINGS the agent hands it now; a session it was on from the start reads its start", async () => {
    const s = await session([HB]);
    await q(
      `update focus_sessions set started_at = $2::timestamptz where id = $1`,
      [s, OLD]
    );
    // On the roster since the start, never added since: its start.
    expect(await handedAt(s, HB)).toBe(OLD);
    await writeSessionPatch(db(), {
      sessionId: s,
      set: { agentIds: [HB, HA] },
      actor: workUnitActorOf(OWNER, null),
    });
    expect(Date.now() - Date.parse((await handedAt(s))!)).toBeLessThan(60_000);
    expect(await handedAt(s, HB)).toBe(OLD);
  });
});
