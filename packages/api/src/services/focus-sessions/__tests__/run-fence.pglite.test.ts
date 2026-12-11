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

const fenceOf = async (session: string, processKey: string) =>
  (
    await q<{ fenced_by: string | null; run_epoch: number | null }>(
      `select fenced_by, run_epoch from session_runners where session_id = $1 and process_key = $2 order by fenced_by nulls last limit 1`,
      [session, processKey]
    )
  )[0];

/** One call of a worker's run: its key, its process, and (unless a bridge) its session. */
function asRun<T>(
  o: { proc: string; session?: string; key?: string; conv?: string },
  fn: () => Promise<T>
): Promise<T> {
  const key = o.key ?? KEY;
  const headers: Record<string, string> = {
    "x-synap-runner": "synap-worker/1.13.1",
    ...(o.session ? { "x-synap-session": o.session } : {}),
  };
  return runWithCallingKey(key, () =>
    runWithClientKey(
      `key:${key}|conv:claude-code:${o.conv ?? CONV}`,
      () => runWithRunReport((n) => headers[n.toLowerCase()], fn),
      null,
      o.proc,
      "busy"
    )
  );
}

const claim = (session: string, processKey: string, key = KEY) =>
  claimRun({
    sessionId: session,
    ownerId: OWNER,
    agentUserId: AGENT,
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
  ])
    await client.exec(migration(f));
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

  it("the poll reply names the caller's replaced runs, never another key's", async () => {
    const s = await session();
    const old = proc("laptop");
    await row({ session: s, proc: old, epoch: 1, seenSecondsAgo: 600 });
    const p = proc("devbox");
    await claim(s, p);
    expect(
      await asRun({ proc: proc("poll") }, () => fencedProcessesAmong([old, p]))
    ).toEqual([old]);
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
    expect(refused).toMatchObject({ kind: "handoff", by: "handoff" });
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
    expect(h.runner).toMatchObject({
      live: true,
      tookOver: {
        epoch: 2,
        from: { machineUserId: MACHINE, processHost: "laptop" },
      },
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
    await q(
      `update focus_sessions set started_at = $2::timestamptz, created_at = $2::timestamptz where id = $1`,
      [s, START]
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
