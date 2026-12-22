/**
 * AN ENDED PLAYBOOK RUN IS GRADED ONCE, whichever door closed it.
 *
 * Before: nothing asked for an evaluation when a run ended (session 8c4cf092,
 * "Plan Next Content", closed by the ended-run sweep with every criterion
 * unmeasured, and 29 more like it).
 *
 * Through the REAL sweep and the REAL close door, whose owed `closed` fact is
 * handed to the REAL reactor; the job it queues runs the REAL grader, the
 * REAL `evaluateSession` and the REAL judge client against a fake IS at
 * `fetch`, on one PGlite. The verdict is `fail` where "once" is asserted: a
 * criterion that failed once is still pending, so only the claim (never the
 * pending filter) can stop a second paid call.
 *
 * Stubbed, and why: the governance membrane (its own suites), the IS service
 * lookup, the produced-work read (`judge-material.test.ts`), event fan-out.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    facts: [] as Array<Record<string, unknown>>,
    /** What the fake IS answers on `/api/judge-criteria`, and how often it was asked. */
    judge: null as null | (() => Response),
    judgeCalls: 0,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, (f) => h.facts.push(f)),
    dispatchOwed: vi.fn(async () => undefined),
    emitSideEffects: vi.fn(async () => undefined),
    dispatchLifecycleTransition: vi.fn(async () => undefined),
    getBoss: () => ({ send: async () => null }),
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../../lib/event-helpers.js", () => ({
  logEvent: async () => undefined,
}));
vi.mock("../evaluations/judge-material.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadProducedMaterial: async () => [],
}));
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: vi.fn(async () => ({
    endpoint: "http://is",
    serviceApiKey: "k",
  })),
}));

import type { ReactorDeps, ReactorPayload } from "@synap/events";
import { ENDED_RUN_GRADE_QUEUE } from "@synap/jobs/workers/ended-run-grade-worker.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { completeFocusSession } from "../complete-session.js";
import { closeEndedRunSessions } from "../session-lifecycle-sweep.js";
import { endedRunGradeReactor, gradeEndedRun } from "../grade-ended-run.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const CRITERIA = [
  {
    key: "pairs-only",
    statement: "Every post is planned with its pair",
    check: { kind: "judge" },
  },
];

const VERDICT = (verdict: "pass" | "fail") => () =>
  Response.json({
    decider: "llm",
    model: "judge/model-b",
    verdicts: [{ key: "pairs-only", verdict, rationale: "read the plan" }],
  });
const QUOTA_429 = () =>
  new Response(
    JSON.stringify({
      error: "Token quota exceeded",
      failure: { code: "account_quota_exceeded", retryable: false },
    }),
    { status: 429 }
  );

type Holder = { kind: string; claimed: boolean };
const POD: Holder = { kind: "synap_ai", claimed: true };

/** An open run session whose playbook run stands at `runStatus`. */
async function run(
  runStatus: string,
  holder: Holder = POD,
  metadata: Record<string, unknown> = {}
): Promise<string> {
  const id = randomUUID();
  const playbookId = randomUUID();
  const at = new Date().toISOString();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, playbook_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Plan Next Content', 'Plan it', 'active', 'playbook', $3,
             '[]'::jsonb, $4::jsonb, $5::jsonb, '{}', now(), now(), now())`,
    [id, USER, playbookId, JSON.stringify(CRITERIA), JSON.stringify(metadata)]
  );
  await q(
    `insert into playbook_runs (id, playbook_id, session_id, executor, status, holder, created_by, started_at)
     values ($1, $2, $3, 'is-agent', $4, $5::jsonb, $6, now())`,
    [
      randomUUID(),
      playbookId,
      id,
      runStatus,
      JSON.stringify({
        kind: holder.kind,
        id: null,
        assignedAt: at,
        claimedAt: holder.claimed ? at : null,
      }),
      USER,
    ]
  );
  return id;
}

/** Deliver every `closed` fact owed so far to the reactor; the jobs it queued. */
async function deliverCloses(): Promise<string[]> {
  const jobs: string[] = [];
  const boss = {
    send: async (queue: string, data: { sessionId: string }) => {
      expect(queue).toBe(ENDED_RUN_GRADE_QUEUE);
      jobs.push(data.sessionId);
      return "job";
    },
  };
  for (const fact of h.facts) {
    const payload = fact as unknown as ReactorPayload;
    if (endedRunGradeReactor.match!(payload)) {
      await endedRunGradeReactor.handler(payload, {
        boss,
      } as unknown as ReactorDeps);
    }
  }
  return jobs;
}

const grades = async (id: string) =>
  (
    await q<{ criterion_key: string; verdict: string }>(
      `select criterion_key, verdict from session_evaluations where session_id = $1`,
      [id]
    )
  ).rows;
const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(
      `select status from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.status;
const count = async (table: string) =>
  (await q<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!
    .n;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [USER]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from session_evaluations; delete from playbook_runs; delete from focus_sessions;"
  );
  h.facts.length = 0;
  h.judgeCalls = 0;
  h.judge = VERDICT("fail");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (!String(url).endsWith("/api/judge-criteria") || !h.judge) {
        return new Response("not found", { status: 404 });
      }
      h.judgeCalls++;
      return h.judge();
    })
  );
});

describe("an ended playbook run is graded once", () => {
  it("closed by the sweep: graded once; a second sweep, a redelivered close and a retried job grade nothing more", async () => {
    const id = await run("completed");
    expect(await closeEndedRunSessions()).toBe(1);
    expect(await statusOf(id)).toBe("closed");

    const jobs = await deliverCloses();
    expect(jobs).toEqual([id]);
    // The close itself never waits on the judge.
    expect(h.judgeCalls).toBe(0);

    const notified = await count("notifications");
    expect(await gradeEndedRun({ sessionId: id })).toEqual({
      status: "graded",
      recorded: 1,
      notJudged: 0,
    });
    expect(await grades(id)).toEqual([
      { criterion_key: "pairs-only", verdict: "fail" },
    ]);
    expect(h.judgeCalls).toBe(1);
    // Never reopened, and the person is told nothing.
    expect(await statusOf(id)).toBe("closed");
    expect(await count("notifications")).toBe(notified);

    expect(await closeEndedRunSessions()).toBe(0);
    expect(await deliverCloses()).toEqual([]);
    expect(await gradeEndedRun({ sessionId: id })).toEqual({
      status: "skipped",
    });
    expect(h.judgeCalls).toBe(1);
    expect(await grades(id)).toHaveLength(1);
  });

  it("two jobs of one run at once pay the judge once", async () => {
    const id = await run("completed");
    await closeEndedRunSessions();
    const out = await Promise.all([
      gradeEndedRun({ sessionId: id }),
      gradeEndedRun({ sessionId: id }),
    ]);
    expect(out.map((r) => r.status).sort()).toEqual(["graded", "skipped"]);
    expect(h.judgeCalls).toBe(1);
  });

  it("closed while its run was live (its agent finished it): graded too", async () => {
    const id = await run("running");
    await completeFocusSession({ sessionId: id, userId: USER });
    expect(await deliverCloses()).toEqual([id]);
  });

  it("an outside agent's run is graded only when an automation started it", async () => {
    const agent: Holder = { kind: "agent", claimed: true };
    const own = await run("completed", agent);
    const automated = await run("completed", agent, {
      automationId: randomUUID(),
    });
    await completeFocusSession({ sessionId: own, userId: USER });
    await completeFocusSession({ sessionId: automated, userId: USER });
    expect(await deliverCloses()).toEqual([automated]);
  });
});

describe("a judge that cannot run", () => {
  it("leaves the criterion not judged, never failed, and is not asked again", async () => {
    h.judge = QUOTA_429;
    const id = await run("completed");
    await closeEndedRunSessions();
    expect(await gradeEndedRun({ sessionId: id })).toEqual({
      status: "graded",
      recorded: 0,
      notJudged: 1,
    });
    expect(await grades(id)).toEqual([]);
    expect(await statusOf(id)).toBe("closed");

    const calls = h.judgeCalls;
    expect(calls).toBeGreaterThan(0);
    await gradeEndedRun({ sessionId: id });
    expect(h.judgeCalls).toBe(calls);
  });
});

describe("a run that did not do its work is not graded", () => {
  const skipped = async (id: string) => {
    expect(await deliverCloses()).toEqual([]);
    // The job itself refuses it too, not only the reactor.
    expect(await gradeEndedRun({ sessionId: id })).toEqual({
      status: "skipped",
    });
    expect(h.judgeCalls).toBe(0);
    expect(await grades(id)).toEqual([]);
  };

  it("cancelled", async () => {
    // Its run had completed: only the session's own cancel can skip it.
    const id = await run("completed");
    await completeFocusSession({
      sessionId: id,
      userId: USER,
      terminalStatus: "cancelled",
    });
    expect(await statusOf(id)).toBe("cancelled");
    await skipped(id);
  });

  it("closed before anyone claimed its run (it never started)", async () => {
    const id = await run("queued", { kind: "synap_ai", claimed: false });
    await completeFocusSession({ sessionId: id, userId: USER });
    expect(await statusOf(id)).toBe("closed");
    await skipped(id);
  });

  it("closed over a run that failed (the run reaper's timeout)", async () => {
    const id = await run("failed");
    await completeFocusSession({ sessionId: id, userId: USER });
    expect(await statusOf(id)).toBe("closed");
    await skipped(id);
  });
});
