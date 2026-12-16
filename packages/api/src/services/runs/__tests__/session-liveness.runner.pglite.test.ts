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
  endedWithLabel,
  loadSessionLiveness,
} from "../session-liveness.js";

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
    exitCode?: string | null;
    fencedAgo?: number;
    harness?: string;
  }
) {
  await q(
    `insert into session_runners (session_id, client_key, user_id, harness, conversation_id, process_key, state, state_since, verdict, exit_code, fenced_at, fenced_by, first_seen_at, last_seen_at)
     values ($1, $2, $3, $4, '', $5, $6,
             case when $7::int is null then null else now() - ($7::int * interval '1 minute') end,
             $8, $9,
             case when $10::int is null then null else now() - ($10::int * interval '1 minute') end,
             case when $10::int is null then null else 'person' end,
             now() - interval '1 hour',
             now() - ($11::int * interval '1 minute'))`,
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
        exitCode: "0",
        outputs: "unmet",
      },
    });
    const now = Date.now();
    expect(isSessionWorkingNow(live, now)).toBe(false);
    expect(sessionLiveState(live, now)).toBe("ended");
    expect(endedWithLabel(sessionLiveEnd(live, now))).toMatchObject({
      result: "no_result",
      label: "Ended: no result",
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
    expect(runEndResult(end!)).toBe("blocked");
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

  it("no runner ever: nothing ended, D1 decides", async () => {
    const s = await session();
    const live = await read(s);
    expect(live.runner).toEqual({ live: false, ended: null });
    expect(isSessionWorkingNow(live, Date.now())).toBe(true);
  });
});

describe("declaredOutputsState", () => {
  it("met / unmet / none / not read", () => {
    expect(declaredOutputsState(OUTPUTS_MET)).toBe("met");
    expect(declaredOutputsState(OUTPUTS_UNMET)).toBe("unmet");
    expect(declaredOutputsState([])).toBe("none");
    expect(
      declaredOutputsState([{ key: "a", label: "A", owner: "human" }])
    ).toBe("none");
    expect(declaredOutputsState(undefined)).toBeNull();
  });
});
