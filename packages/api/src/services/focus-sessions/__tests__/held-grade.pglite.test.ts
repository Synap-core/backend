/**
 * A CHECK THE AI JUDGE COULD NOT GRADE is kept with its reason, does not hold
 * the agent's close, and is graded again by the pod's one Waits evaluator.
 *
 * Real: `evaluateSession`, the judge client against a fake IS at `fetch`, the
 * failure door, the close's own reading (`loadOpenRequiredWork`), the Wait and
 * its evaluator (`evaluateWait`) with the real effect, on PGlite. Stubbed as in
 * `judge-unavailable-gate.pglite.test.ts`: the IS lookup, the produced work,
 * event fan-out.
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
    /** What the fake IS answers on `/api/judge-criteria`. */
    judge: null as null | (() => Response),
    endpoint: "http://is",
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
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../stage-subject-status.js", () => ({
  writeStageSubjectStatus: async () => ({ status: "skipped" }),
  writeGatePassStatuses: async () => ({ entered: { status: "skipped" } }),
}));
vi.mock("../evaluations/judge-material.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadProducedMaterial: async () => [],
}));
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: vi.fn(async () => ({
    endpoint: h.endpoint,
    serviceApiKey: "k",
  })),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import {
  HELD_GRADE_METADATA_KEY,
  readHeldGrade,
} from "@synap-core/types/focus-sessions";
import { recordPodAiAvailability } from "@synap/database";
import { evaluateWait, registerWaitEffect } from "@synap/jobs/workers/waits.js";
import {
  evaluateSession,
  gradeCriterionAsOwner,
} from "../evaluations/evaluate.js";
import { loadOpenRequiredWork } from "../close-not-done.js";
import {
  GIVE_UP_AFTER_MS,
  HELD_GRADE_RETRY_MS,
  NO_SERVICE_GIVE_UP_MS,
  NO_SERVICE_LOOK_MS,
  regradeChecksWaitEffect,
} from "../held-grade.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const USER = randomUUID();
const CRITERIA = [
  {
    key: "audit",
    statement: "The audit cites its evidence",
    check: { kind: "judge" },
  },
];
const VERDICT = (verdict: "pass" | "fail") => () =>
  Response.json({
    decider: "llm",
    model: "judge/model-b",
    verdicts: [{ key: "audit", verdict, rationale: "read the audit" }],
  });
const DOWN = () => new Response("bad gateway", { status: 502 });
const NO_CREDITS = () =>
  new Response(
    JSON.stringify({
      failure: { code: "credits_empty", retryable: false },
    }),
    { status: 402 }
  );

let asked = 0;

async function session(status = "active"): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, criteria, expected_outputs, metadata, created_at, updated_at)
     values ($1, $2, 'Audit', $3, $4::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [id, USER, status, JSON.stringify(CRITERIA)]
  );
  return id;
}
const row = async (id: string) =>
  (
    await q<Record<string, unknown>>(
      `select * from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!;
const held = async (id: string) => readHeldGrade((await row(id)).metadata);
const waitsOf = async (id: string) =>
  (
    await q<{
      id: string;
      state: string;
      until_ref: string;
      until_at: Date | null;
      outcome_code: string | null;
    }>(`select * from waits where subject_id = $1 order by created_at`, [id])
  ).rows;
const grades = async (id: string) =>
  (
    await q<{ verdict: string }>(
      `select verdict from session_evaluations where session_id = $1`,
      [id]
    )
  ).rows;
const grade = async (id: string) => {
  const out = await evaluateSession({ sessionId: id, userId: USER });
  if (out.status !== "evaluated") throw new Error(out.status);
  return out;
};
const required = async (id: string) => {
  const s = await row(id);
  return loadOpenRequiredWork({
    id,
    userId: USER,
    criteria: s.criteria,
    expectedOutputs: s.expected_outputs,
    metadata: s.metadata,
  } as never);
};
const due = async (id: string, afterMs: number) => {
  const [w] = (await waitsOf(id)).filter((x) => x.state === "waiting");
  const now = new Date(Date.now() + afterMs);
  return evaluateWait(
    { waitId: w!.id, eventId: null, why: "due", dueAt: now.toISOString() },
    now
  );
};

/** What the pod's pull of its own AI availability reads. */
const pull = (state: "ok" | "empty", at: Date) =>
  recordPodAiAvailability(
    {
      billing: {
        readFailed: false,
        state,
        threshold: null,
        dismissKey: null,
        resetsAt: null,
        viewerRole: "pod_owner",
        canTopUp: true,
        action: state === "ok" ? "none" : "top_up",
        actionUrl: null,
      },
      checkedAt: at.toISOString(),
    },
    at
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Owner', 'human')`,
    [USER]
  );
  registerWaitEffect("regrade_checks", regradeChecksWaitEffect);
}, 120_000);

beforeEach(async () => {
  await q(`delete from pod_settings`);
  asked = 0;
  h.endpoint = "http://is";
  h.judge = DOWN;
  delete process.env.INTELLIGENCE_HUB_URL;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      asked++;
      if (String(url).startsWith("http://localhost:3002")) {
        throw new TypeError("fetch failed");
      }
      return h.judge!();
    })
  );
});

describe("a judge that could not run", () => {
  it("is kept as that, with its reason: no grade, and the caller is told to go on", async () => {
    const id = await session();
    const out = await grade(id);
    expect(out.notGraded).toMatchObject({
      criteria: ["audit"],
      reason: "The AI service returned a server error.",
    });
    expect(out.notGraded!.next).toMatch(/^Leave these\./);
    expect(JSON.stringify(out)).not.toContain("Sending again may work");
    expect(await held(id)).toMatchObject({ keys: ["audit"] });
    expect(await grades(id)).toEqual([]);
    expect(out.verdict.passed).toBe(0);
  });

  it("waits once, however often it is asked", async () => {
    const id = await session();
    await grade(id);
    const first = await held(id);
    await grade(id);
    expect(await waitsOf(id)).toHaveLength(1);
    expect((await held(id))!.since).toBe(first!.since);
  });

  it("does not hold the agent's close, and is never counted as met", async () => {
    const id = await session();
    expect((await required(id)).criteria.map((c) => c.key)).toEqual(["audit"]);
    await grade(id);
    const work = await required(id);
    expect(work.criteria).toEqual([]);
    expect(work.waiting.criteria).toMatchObject([
      { key: "audit", waitingOn: "ai" },
    ]);
  });

  it("a check that failed before stays the agent's to fix", async () => {
    const id = await session();
    h.judge = VERDICT("fail");
    await grade(id);
    h.judge = DOWN;
    await grade(id);
    expect((await required(id)).criteria).toMatchObject([
      { key: "audit", verdict: "fail" },
    ]);
  });
});

describe("it is graded again", () => {
  for (const status of ["active", "closed"]) {
    it(`when the AI is back, on a session that is ${status}`, async () => {
      const id = await session();
      await grade(id);
      await q(`update focus_sessions set status = $2 where id = $1`, [
        id,
        status,
      ]);

      // Still down: it waits on, with nothing recorded.
      expect(await due(id, HELD_GRADE_RETRY_MS + 1000)).toBe("deferred");
      expect(await held(id)).not.toBeNull();
      expect(await grades(id)).toEqual([]);

      h.judge = VERDICT("pass");
      expect(await due(id, 3 * HELD_GRADE_RETRY_MS)).toBe("fired");
      expect(await grades(id)).toEqual([{ verdict: "pass" }]);
      expect(await held(id)).toBeNull();
      expect((await waitsOf(id)).map((w) => w.state)).toEqual(["fired"]);
    });
  }

  it("a grade given meanwhile ends the wait, with no call", async () => {
    const id = await session();
    await grade(id);
    h.judge = VERDICT("pass");
    await grade(id);
    asked = 0;
    expect(await due(id, HELD_GRADE_RETRY_MS + 1000)).toBe("superseded");
    expect(asked).toBe(0);
  });

  it("the person's own grade ends it, with no call", async () => {
    const id = await session();
    await grade(id);
    await gradeCriterionAsOwner({
      sessionId: id,
      userId: USER,
      criterionKey: "audit",
      verdict: "fail",
    });
    expect(await held(id)).toBeNull();
    asked = 0;
    expect(await due(id, HELD_GRADE_RETRY_MS + 1000)).toBe("superseded");
    expect(asked).toBe(0);
  });

  it("so does their changed grade: a Fail made a Pass ends the wait too", async () => {
    const id = await session();
    const byOwner = (verdict: "pass" | "fail") =>
      gradeCriterionAsOwner({
        sessionId: id,
        userId: USER,
        criterionKey: "audit",
        verdict,
      });
    await grade(id);
    const waiting = await held(id);
    expect(waiting).not.toBeNull();
    await byOwner("fail");
    // The record a retry racing the first grade put back.
    await q(
      `update focus_sessions set metadata = jsonb_set(metadata, '{${HELD_GRADE_METADATA_KEY}}', $2::jsonb) where id = $1`,
      [id, JSON.stringify(waiting)]
    );
    expect(await held(id)).not.toBeNull();
    await byOwner("pass");
    expect(await held(id)).toBeNull();
    expect(await grades(id)).toEqual([
      { verdict: "fail" },
      { verdict: "pass" },
    ]);
  });

  it("a criterion withdrawn meanwhile ends it, with no call", async () => {
    const id = await session();
    await grade(id);
    await q(`update focus_sessions set criteria = '[]' where id = $1`, [id]);
    asked = 0;
    expect(await due(id, HELD_GRADE_RETRY_MS + 1000)).toBe("fired");
    expect(asked).toBe(0);
    expect(await held(id)).toBeNull();
  });

  it("empty credits wait for the AI to be back, not for a date", async () => {
    await pull("empty", new Date());
    const id = await session();
    h.judge = NO_CREDITS;
    await grade(id);
    expect((await waitsOf(id))[0]!.until_ref).toBe("ai:available");
  });

  it("but a pod that never hears of its credits retries on a date", async () => {
    const id = await session();
    h.judge = NO_CREDITS;
    await grade(id);
    expect((await waitsOf(id))[0]!.until_ref).toMatch(/^date:/);
  });

  it("weeks of waiting for credits are not tries: it is still graded", async () => {
    const id = await session();
    await grade(id);
    h.judge = VERDICT("pass");
    expect(await due(id, 3 * GIVE_UP_AFTER_MS)).toBe("fired");
    expect(await grades(id)).toEqual([{ verdict: "pass" }]);
  });

  it("an outage that never ends is given up, and stays said", async () => {
    const id = await session();
    await grade(id);
    const first = new Date(Date.now() - GIVE_UP_AFTER_MS - 60_000);
    await q(
      `update focus_sessions set metadata = jsonb_set(metadata, '{heldGrade,since}', to_jsonb($2::text)) where id = $1`,
      [id, first.toISOString()]
    );
    asked = 0;
    expect(await due(id, HELD_GRADE_RETRY_MS + 1000)).toBe("superseded");
    expect((await waitsOf(id))[0]!.outcome_code).toBe("gave_up");
    expect(asked).toBe(0);
    expect((await held(id))!.stopped).toBe(true);
    expect((await required(id)).criteria).toEqual([]);

    // Asked by hand, however late: it starts anew, with its own wait.
    await grade(id);
    expect((await held(id))!.stopped).toBeUndefined();
    expect((await waitsOf(id)).map((w) => w.state).sort()).toEqual([
      "superseded",
      "waiting",
    ]);
    h.judge = VERDICT("pass");
    await grade(id);
    expect(await grades(id)).toEqual([{ verdict: "pass" }]);
  });
});

describe("each try reads the reason anew", () => {
  const DAY = 24 * 60 * 60_000;
  const waiting = async (id: string) =>
    (await waitsOf(id)).filter((w) => w.state === "waiting");

  it("an outage that turns into empty credits waits for the payment, and asks nobody meanwhile", async () => {
    const id = await session();
    await grade(id);
    h.judge = NO_CREDITS;
    await pull("empty", new Date());
    await due(id, HELD_GRADE_RETRY_MS + 1000);
    expect((await waiting(id)).map((w) => w.until_ref)).toEqual([
      "ai:available",
    ]);

    asked = 0;
    await pull("empty", new Date(Date.now() + 8 * DAY));
    expect(await due(id, 8 * DAY + 1000)).toBe("waiting");
    expect(asked).toBe(0);
    expect((await held(id))!.stopped).toBeUndefined();

    await pull("ok", new Date(Date.now() + 10 * DAY));
    h.judge = VERDICT("pass");
    expect(await due(id, 10 * DAY + 1000)).toBe("fired");
    expect(await grades(id)).toEqual([{ verdict: "pass" }]);
    expect(await waiting(id)).toEqual([]);
  });

  it("and back: paid, but the service is down, waits for a date", async () => {
    const id = await session();
    h.judge = NO_CREDITS;
    await pull("empty", new Date());
    await grade(id);
    await pull("ok", new Date(Date.now() + DAY));
    h.judge = DOWN;
    await due(id, DAY + 1000);
    const [wait, ...more] = await waiting(id);
    expect(more).toEqual([]);
    expect(wait!.until_ref).toMatch(/^date:/);
  });
});

describe("the only AI here did the work itself", () => {
  const SAME = () =>
    Response.json({
      decider: "none",
      verdicts: [
        { key: "audit", verdict: "unmeasured", rationale: "It did the work." },
      ],
    });

  it("is said as that; nobody is asked again, and it does not hold the close", async () => {
    const id = await session();
    await grade(id);
    h.judge = SAME;
    const out = await grade(id);
    expect(out.notGraded!.reason).toContain("No other AI is here to grade it");
    expect(out.notGraded!.next).not.toContain("by itself");
    expect((await waitsOf(id)).map((w) => w.state)).toEqual(["cancelled"]);
    expect((await required(id)).criteria).toEqual([]);
  });
});

it("a waiting check replaced by another kind holds the close as any new check", async () => {
  const id = await session();
  await grade(id);
  await q(`update focus_sessions set criteria = $2::jsonb where id = $1`, [
    id,
    JSON.stringify([
      { ...CRITERIA[0], check: { kind: "evidence", evidenceKey: "audit" } },
    ]),
  ]);
  expect((await required(id)).criteria.map((c) => c.key)).toEqual(["audit"]);
});

describe("a pod with no AI service", () => {
  it("says so, looks once a day without asking, and stops", async () => {
    const id = await session();
    h.endpoint = "http://localhost:3002";
    const out = await grade(id);
    expect(out.notGraded!.reason).toContain("No AI service is connected");
    expect(out.notGraded!.next).toContain("once an AI service is connected");
    asked = 0;
    expect(await due(id, NO_SERVICE_LOOK_MS + 1000)).toBe("deferred");
    expect(asked).toBe(0);
    expect(await due(id, NO_SERVICE_GIVE_UP_MS + 60_000)).toBe("superseded");
    expect(asked).toBe(0);
    expect((await held(id))!.stopped).toBe(true);
  });

  it("grades once a service is connected", async () => {
    const id = await session();
    h.endpoint = "http://localhost:3002";
    await grade(id);
    h.endpoint = "http://is";
    h.judge = VERDICT("pass");
    expect(await due(id, NO_SERVICE_LOOK_MS + 1000)).toBe("fired");
    expect(await grades(id)).toEqual([{ verdict: "pass" }]);
  });
});
