/**
 * loadSessionLiveness reads the session's RUNNERS (finding 6a5973e9), on
 * PGlite through its REAL SQL, and the working rule then lets an ended run
 * win over the activity window. The live case: session c6bcd037 on 16 Dec
 * 2026, its worker's run ended (exit 0, no verdict the pod heard) and every
 * surface still said "working".
 *
 * Every session here has an agent note 2 minutes ago (inside the 5-minute
 * window), so the D1 rule alone says "working" for all of them. Fixtures sit
 * where the plausible wrong reads disagree:
 *   - "the runner is not read"                 → ENDED reads working
 *   - "any ended row ends the session"         → BACK (a newer live row) reads ended
 *   - "a quiet row (left the window) is an end" → QUIET reads ended
 *   - "a subagent's end is the session's"      → SUB reads ended
 *   - "a replaced run is not an end"           → FENCED reads working
 *   - "the oldest row decides"                 → ENDED_THEN_DONE reads blocked
 *   - "a tie on the last word is arbitrary"    → TIE reads the fenced run
 *   - "an end is final"                        → REVIVED reads ended
 *   - "any agent event after the end revives"  → ASKED reads working
 *   - "the run's own closing write revives"    → CLOSING reads working
 *   - "only the ending agent's work revives"   → OTHER reads ended
 *   - "another session's work revives"         → ELSEWHERE reads working
 *   - "delivered = stamped done only"          → DECIDED reads no result
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client);
  return { ...actual, db, getDb: async () => db };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  isSessionWorkingNow,
  runEndResult,
  sessionLiveEnd,
  sessionLiveState,
  sessionRunEnded,
} from "@synap-core/types/run-activity";
import {
  declaredOutputsState,
  endedWithLabelKey,
  loadSessionLiveness,
} from "../session-liveness.js";
import { installEventProjections } from "@synap/database/testing/event-projections";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const OWNER = "owner-liveness-runner";
const WS = randomUUID();

const OUTPUTS_UNMET = [
  { key: "pull-request", label: "Pull request", kind: "pull_request" },
];
const OUTPUTS_MET = [
  {
    key: "pull-request",
    label: "Pull request",
    kind: "pull_request",
    status: "done",
  },
  // Not deliverables: the person's own input, a withdrawn one, an optional one.
  { key: "answer", label: "Pick", owner: "human" },
  { key: "old", label: "Old", retiredAt: "2026-12-01T00:00:00.000Z" },
  { key: "nice", label: "Nice to have", optional: true },
];

/** A session with an agent note 2 minutes ago in its own room. */
async function session(outputs: unknown[] = OUTPUTS_UNMET) {
  const id = randomUUID();
  const room = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, metadata, expected_outputs, channel_id, created_at, updated_at, started_at)
     values ($1, $2, $3, 'Packs', 'active', '{}'::jsonb, $4::jsonb, $5, now() - interval '1 hour', now(), now() - interval '1 hour')`,
    [id, OWNER, WS, JSON.stringify(outputs), room]
  );
  await q(
    `insert into messages (id, channel_id, role, author_type, content, user_id, timestamp)
     values ($1, $2, 'assistant', 'ai_agent', 'Look at first: nothing was produced', $3, now() - interval '2 minutes')`,
    [randomUUID(), room, OWNER]
  );
  return { id, channelId: room, expectedOutputs: outputs };
}

/** A runner row. `seenAgo`/`endedAgo` in minutes; `state` as stored. */
async function runner(
  sessionId: string,
  over: {
    state?: string | null;
    seenAgo: number;
    endedAgo?: number;
    verdict?: string | null;
    /** Why, with the verdict (`verdict_reason`, 0537). */
    reason?: string | null;
    exitCode?: string | null;
    fencedAgo?: number;
    harness?: string;
    epoch?: number;
    /** The run's agent (`agent_user_id`). */
    agent?: string;
  }
) {
  await q(
    `insert into session_runners (session_id, client_key, user_id, harness, conversation_id, process_key, state, state_since, verdict, exit_code, fenced_at, fenced_by, first_seen_at, last_seen_at, run_epoch, agent_user_id, verdict_reason)
     values ($1, $2, $3, $4, '', $5, $6,
             case when $7::int is null then null else now() - ($7::int * interval '1 minute') end,
             $8, $9,
             case when $10::int is null then null else now() - ($10::int * interval '1 minute') end,
             case when $10::int is null then null else 'person' end,
             now() - interval '1 hour',
             now() - ($11::int * interval '1 minute'),
             $12, $13, $14)`,
    [
      sessionId,
      `key:${randomUUID()}`,
      OWNER,
      over.harness ?? "",
      `host:${randomUUID()}`,
      over.state ?? null,
      over.endedAgo ?? null,
      over.verdict ?? null,
      over.exitCode ?? null,
      over.fencedAgo ?? null,
      over.seenAgo,
      over.epoch ?? null,
      over.agent ?? null,
      over.reason ?? null,
    ]
  );
}

/**
 * An event on the session `minutesAgo` ago (fractions allowed); `agent` =
 * whose (default "agent-1"), `false` = a person's.
 */
async function event(
  sessionId: string,
  minutesAgo: number,
  opts: { agent?: string | false; type?: string } = {}
) {
  await q(
    `insert into events (id, session_id, agent_user_id, user_id, subject_type, subject_id, type, timestamp, data)
     values ($1, $2, $3, $4, 'entity', $5, $6, now() - ($7::float8 * interval '1 minute'), '{}'::jsonb)`,
    [
      randomUUID(),
      sessionId,
      opts.agent === false ? null : (opts.agent ?? "agent-1"),
      OWNER,
      randomUUID(),
      opts.type ?? "entity.update.completed",
      minutesAgo,
    ]
  );
}

const read = async (s: Awaited<ReturnType<typeof session>>) =>
  (await loadSessionLiveness({ userId: OWNER, roster: true }, [s])).get(s.id)!;

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));
  // The events log's projections (0548), as a pod has them: triggers and keys.
  await installEventProjections((s) => h.client!.exec(s));
});

describe("loadSessionLiveness reads the runners: a run that ended wins (finding 6a5973e9)", () => {
  it("ENDED (the live case): exit 0, no verdict, an agent note 2 min ago → not working, ended, no result", async () => {
    const s = await session();
    await runner(s.id, {
      state: "ended",
      seenAgo: 4,
      endedAgo: 4,
      exitCode: "0",
    });

    const live = await read(s);
    expect(live.runner).toEqual({
      live: false,
      ended: {
        at: expect.any(Date),
        verdict: null,
        reason: null,
        exitCode: "0",
        outputs: "unmet",
      },
    });
    const now = Date.now();
    expect(isSessionWorkingNow(live, now)).toBe(false);
    expect(sessionLiveState(live, now)).toBe("ended");
    expect(endedWithLabelKey(sessionLiveEnd(live, now))).toMatchObject({
      result: "no_result",
      labelKey: "run_no_result",
      exitCode: "0",
    });
  });

  it("BLOCKED: the verdict the run said is read and named", async () => {
    const s = await session();
    await runner(s.id, {
      state: "ended",
      seenAgo: 3,
      endedAgo: 3,
      verdict: "blocked",
      exitCode: "0",
    });

    const end = sessionRunEnded(await read(s));
    expect(end?.verdict).toBe("blocked");
    expect(end?.reason).toBeNull();
    expect(runEndResult(end!)).toBe("blocked");
  });

  it("BLOCKED with its reason (0537): the reason is read from the runner row and printed with the end", async () => {
    const why = "un environnement inscriptible est nécessaire";
    const s = await session();
    await runner(s.id, {
      state: "ended",
      seenAgo: 3,
      endedAgo: 3,
      verdict: "blocked",
      reason: why,
      exitCode: "0",
    });

    const live = await read(s);
    expect(sessionRunEnded(live)?.reason).toBe(why);
    expect(endedWithLabelKey(sessionLiveEnd(live, Date.now()))).toMatchObject({
      result: "blocked",
      labelKey: "run_blocked",
      verdict: "blocked",
      reason: why,
    });
  });

  it("DELIVERED: the declared deliverables are met", async () => {
    const s = await session(OUTPUTS_MET);
    await runner(s.id, {
      state: "ended",
      seenAgo: 3,
      endedAgo: 3,
      verdict: "done",
      exitCode: "0",
    });

    const end = sessionRunEnded(await read(s));
    expect(end?.outputs).toBe("met");
    expect(runEndResult(end!)).toBe("delivered");
  });

  it("BACK: a newer LIVE runner beside the ended one → not ended, working", async () => {
    const s = await session();
    await runner(s.id, { state: "ended", seenAgo: 10, endedAgo: 10 });
    await runner(s.id, { state: "busy", seenAgo: 0 });

    const live = await read(s);
    expect(live.runner).toEqual({ live: true, ended: null });
    expect(isSessionWorkingNow(live, Date.now())).toBe(true);
  });

  it("QUIET: a runner that only left the live window did not END", async () => {
    const s = await session();
    await runner(s.id, { state: "busy", seenAgo: 30 });

    const live = await read(s);
    expect(live.runner).toEqual({ live: false, ended: null });
    expect(isSessionWorkingNow(live, Date.now())).toBe(true);
  });

  it("SUB: a subagent's rows are never read (they run inside their lead)", async () => {
    const s = await session();
    await runner(s.id, {
      state: "ended",
      seenAgo: 1,
      endedAgo: 1,
      harness: "claude-code-subagent",
    });

    expect((await read(s)).runner).toEqual({ live: false, ended: null });
  });

  it("FENCED: a replaced run is an end, dated when it was replaced", async () => {
    const s = await session();
    await runner(s.id, { state: "busy", seenAgo: 6, fencedAgo: 5 });

    const live = await read(s);
    expect(live.runner?.live).toBe(false);
    expect(live.runner?.ended?.verdict).toBeNull();
    expect(isSessionWorkingNow(live, Date.now())).toBe(false);
  });

  it("the NEWEST run decides: an old done run, then a newer one that ended blocked", async () => {
    const s = await session();
    await runner(s.id, {
      state: "ended",
      seenAgo: 50,
      endedAgo: 50,
      verdict: "done",
    });
    await runner(s.id, {
      state: "ended",
      seenAgo: 3,
      endedAgo: 3,
      verdict: "blocked",
    });

    expect(sessionRunEnded(await read(s))?.verdict).toBe("blocked");
  });

  it("TIE: a fence stamped at the instant the next run was last seen → the run still holding the session decides", async () => {
    const s = await session();
    // Run 1 replaced 4 min ago; run 2, not ended, last seen at that SAME
    // instant and quiet since (not live): no run ended. The replaced row is
    // written first, so an order without the tiebreak meets it first.
    await runner(s.id, { state: "busy", seenAgo: 20, fencedAgo: 4, epoch: 1 });
    await runner(s.id, { state: "busy", seenAgo: 4, epoch: 2 });
    await q(
      `update session_runners set last_seen_at = (
         select fenced_at from session_runners where session_id = $1 and run_epoch = 1)
       where session_id = $1 and run_epoch = 2`,
      [s.id]
    );
    expect((await read(s)).runner).toEqual({ live: false, ended: null });
  });

  it("TIE between two ended runs at one instant → the newer run (epoch) decides", async () => {
    const s = await session();
    // The older run is written first, so an order without the tiebreak
    // meets it first.
    await runner(s.id, {
      state: "ended",
      seenAgo: 3,
      endedAgo: 3,
      verdict: "done",
      epoch: 1,
    });
    await runner(s.id, {
      state: "ended",
      seenAgo: 3,
      endedAgo: 3,
      verdict: "blocked",
      epoch: 2,
    });
    const at = new Date(Date.now() - 3 * 60_000).toISOString();
    await q(
      `update session_runners set state_since = $2, last_seen_at = $2 where session_id = $1`,
      [s.id, at]
    );
    expect(sessionRunEnded(await read(s))?.verdict).toBe("blocked");
  });

  it("REVIVED: the run's own agent works again past the closing grace → not ended, the window decides", async () => {
    const s = await session();
    await runner(s.id, {
      state: "ended",
      seenAgo: 4,
      endedAgo: 4,
      agent: "agent-1",
    });
    // 3 minutes after the end: past RUN_END_OWN_WRITES_GRACE_MS (2 min).
    await event(s.id, 1, { agent: "agent-1" });

    const live = await read(s);
    expect(live.runner).toEqual({ live: false, ended: null });
    expect(isSessionWorkingNow(live, Date.now())).toBe(true);
  });

  it("not revived: a person's event, the agent's asking, or agent work before the end", async () => {
    const s = await session();
    await runner(s.id, { state: "ended", seenAgo: 4, endedAgo: 4 });
    await event(s.id, 1, { agent: false });
    await event(s.id, 1, { type: "focus_session.slot_asked.completed" });
    await event(s.id, 6);

    const live = await read(s);
    expect(live.runner?.ended).not.toBeNull();
    expect(isSessionWorkingNow(live, Date.now())).toBe(false);
  });

  it("CLOSING: the end is reported on a request that also writes → its own writes after the end keep it ended", async () => {
    const s = await session();
    // The runner's `ended` is dated at its request's START; that request's
    // update_session and post land a few seconds later, by the same agent.
    await runner(s.id, {
      state: "ended",
      seenAgo: 4,
      endedAgo: 4,
      exitCode: "0",
      agent: "agent-1",
    });
    await event(s.id, 4 - 5 / 60, { agent: "agent-1" });
    await event(s.id, 4 - 20 / 60, {
      agent: "agent-1",
      type: "focus_session.completed",
    });

    const live = await read(s);
    expect(live.runner?.ended).not.toBeNull();
    expect(isSessionWorkingNow(live, Date.now())).toBe(false);
    expect(sessionLiveState(live, Date.now())).toBe("ended");
  });

  it("OTHER: a later write by another actor (a connector, an MCP client with no runner row) → working", async () => {
    const s = await session();
    await runner(s.id, {
      state: "ended",
      seenAgo: 4,
      endedAgo: 4,
      agent: "agent-1",
    });
    await event(s.id, 4 - 5 / 60, { agent: "agent-1" });
    // Inside the closing grace, but another agent: it is back at the work.
    await event(s.id, 3, { agent: "agent-cp" });

    const live = await read(s);
    expect(live.runner).toEqual({ live: false, ended: null });
    expect(isSessionWorkingNow(live, Date.now())).toBe(true);
  });

  it("ELSEWHERE: another agent's work on ANOTHER session never revives this one", async () => {
    const s = await session();
    const other = await session();
    await runner(s.id, {
      state: "ended",
      seenAgo: 4,
      endedAgo: 4,
      agent: "agent-1",
    });
    await runner(other.id, { state: "ended", seenAgo: 10, endedAgo: 10 });
    await event(other.id, 1, { agent: "agent-cp" });

    expect((await read(s)).runner?.ended).not.toBeNull();
  });

  it("DECIDED: an output the person's answer decided is delivered", async () => {
    const decided = {
      key: "pick",
      label: "Pick the plan",
      kind: "decision",
      decisionId: randomUUID(),
      answer: {
        value: "a",
        askSnapshot: { mode: "choose", options: [{ label: "A" }] },
      },
    };
    const s = await session([decided]);
    await runner(s.id, {
      state: "ended",
      seenAgo: 3,
      endedAgo: 3,
      exitCode: "0",
    });

    const end = sessionRunEnded(await read(s));
    expect(end?.outputs).toBe("met");
    expect(runEndResult(end!)).toBe("delivered");
  });

  it("no runner ever: nothing ended, D1 decides", async () => {
    const s = await session();
    const live = await read(s);
    expect(live.runner).toEqual({ live: false, ended: null });
    expect(isSessionWorkingNow(live, Date.now())).toBe(true);
  });
});

describe("declaredOutputsState", () => {
  it("met / unmet / none / not read", () => {
    // A declared statement (`fact`) is a deliverable like any other.
    expect(
      declaredOutputsState([{ key: "f", label: "It holds", kind: "fact" }])
    ).toBe("unmet");
    expect(declaredOutputsState(OUTPUTS_MET)).toBe("met");
    expect(declaredOutputsState(OUTPUTS_UNMET)).toBe("unmet");
    expect(declaredOutputsState([])).toBe("none");
    expect(
      declaredOutputsState([{ key: "a", label: "A", owner: "human" }])
    ).toBe("none");
    expect(declaredOutputsState(undefined)).toBeNull();
  });
});
