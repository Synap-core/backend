/**
 * A CHECK GATE WHOSE AI JUDGE COULD NOT RUN HOLDS; IT NEVER SENDS THE RUN BACK.
 *
 * Live (20 Nov 2026, findings 881e0b61 and 0f4fd344): two playbook sessions
 * finished their work, the stage's AI judge got `HTTP 429 … account_quota_exceeded`
 * from the IS, its criteria were skipped, and the check gate applied `onFail`:
 * the run went back a stage as if the work had failed. Founder decision: a
 * judge that cannot run holds the stage, with a human grade available.
 *
 * Through the REAL advance door (`advanceSessionStage` → `applyStageGateOnAdvance`
 * → `evaluateSession` → the REAL judge client and transport against a fake IS
 * at `fetch`), the REAL gate and its `onFail`, and the REAL owner-grade door
 * (`gradeCriterionAsOwner` → `resumeCheckGateIfMet`), on one PGlite:
 *  - the IS refuses the judge (account quota): the session is held at the
 *    gate, paused, with the failure in words and the owner's way out; it is
 *    NOT moved to `onFail.toStage`;
 *  - the judge answers `fail`: the run still goes back to `onFail` (a door
 *    that never sent back fails this);
 *  - the owner grades the held criterion: the gate resumes.
 *
 * And when AI comes back by itself (W3): the hold of an AVAILABILITY failure
 * also waits on `ai:available`; the pod's pull recording AI available again
 * and the REAL hold-resume worker (its devFact wake and its hourly sweep,
 * with the REAL regrader in its slot) grade the gate again:
 *  - the judge now passes: the run moves on by itself;
 *  - AI is still refused: it stays held, the same hold;
 *  - the judge now says fail: the check's own hold, and back to `onFail`;
 *  - AI available BEFORE the pause began is no news: nothing runs;
 *  - a judge failure that is not about availability (a 5xx) holds for the
 *    owner's grade only, with no wait on AI.
 *
 * Stubbed, and why: the IS service lookup (`resolveIntelligenceService`) and
 * the produced-work read (`loadProducedMaterial`, its own suite in
 * `judge-material.test.ts`), the subject-status writers (the session has no
 * subject; their suite covers the governed door), event fan-out.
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
    endpoint: "http://is",
    serviceApiKey: "k",
  })),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { advanceSessionStage } from "../advance-stage.js";
import { gradeCriterionAsOwner } from "../evaluations/evaluate.js";
import { regradeAiHeldGate } from "../ai-held-gate.js";
import { listHolds, recordPodAiAvailability } from "@synap/database";
import {
  AI_HOLD_RETRY_AFTER_S,
  handleHoldResume,
  registerAiHeldGateRegrader,
} from "@synap/jobs/workers/hold-resume.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const AGENT = randomUUID();

const STAGES = [
  { key: "work", name: "Work" },
  {
    key: "review",
    name: "Review",
    gate: { kind: "check" },
    onFail: { toStage: "work" },
  },
  { key: "done", name: "Done" },
];
const CRITERIA = [
  {
    key: "audit",
    statement: "The audit cites file:line evidence",
    check: { kind: "judge" },
    stageKey: "work",
  },
];

/** The IS quota middleware's refusal, as it answered on 20 Nov 2026. */
const QUOTA_429 = () =>
  new Response(
    JSON.stringify({
      error: "Token quota exceeded",
      message: "Monthly token quota exceeded for this account",
      failure: { code: "account_quota_exceeded", retryable: false },
    }),
    { status: 429, statusText: "Too Many Requests" }
  );

/**
 * The judge answered with no verdict: the only model left to grade is the
 * one that did the work (`decider: "none"`, IS judge.ts).
 */
const NO_DECIDER = () =>
  Response.json({
    decider: "none",
    verdicts: [
      {
        key: "audit",
        verdict: "unmeasured",
        rationale:
          "The only available judge is the model that did the work — it may not grade itself.",
      },
    ],
  });

const VERDICT = (verdict: "pass" | "fail") => () =>
  Response.json({
    decider: "llm",
    model: "judge/model-b",
    verdicts: [{ key: "audit", verdict, rationale: "read the audit" }],
  });

/** An active session at "work", following its playbook's run. */
async function sessionAtWork(): Promise<string> {
  const playbookId = randomUUID();
  await q(
    `insert into playbooks
       (id, workspace_id, created_by, name, goal_template, executor, stages, criteria, expected_outputs, params, version, status, created_at, updated_at)
     values ($1, null, $2, 'Ship an audit', 'Ship it', 'is-agent',
             $3::jsonb, $4::jsonb, '[]'::jsonb, '[]'::jsonb, 1, 'active', now(), now())`,
    [playbookId, USER, JSON.stringify(STAGES), JSON.stringify(CRITERIA)]
  );
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, playbook_id, current_stage, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Ship the audit', 'Ship the audit', 'active', 'playbook', $3, 'work',
             '[]'::jsonb, $4::jsonb, '{}'::jsonb, '{}', now(), now(), now())`,
    [id, USER, playbookId, JSON.stringify(CRITERIA)]
  );
  await q(
    `insert into playbook_runs (id, playbook_id, session_id, executor, status, created_by, definition_snapshot, started_at)
     values ($1, $2, $3, 'is-agent', 'running', $4, $5::jsonb, now())`,
    [
      randomUUID(),
      playbookId,
      id,
      USER,
      JSON.stringify({ version: 1, stages: STAGES }),
    ]
  );
  return id;
}

/** The agent finishes "work" and moves into the check-gated "review". */
async function advanceToReview(sessionId: string) {
  const [row] = (
    await q<{ playbook_id: string }>(
      `select playbook_id from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows;
  return advanceSessionStage({
    session: {
      id: sessionId,
      currentStage: "work",
      workspaceId: null,
      projectId: null,
      channelId: null,
      playbookId: row!.playbook_id,
      subjectEntityId: null,
    },
    toStage: "review",
    userId: USER,
    agentUserId: AGENT,
    stageWrite: "door",
  });
}

const sessionOf = async (id: string) =>
  (
    await q<{
      status: string;
      current_stage: string | null;
      metadata: Record<string, unknown> | null;
    }>(
      `select status, current_stage, metadata from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0];

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Agent', 'a@x', 'agent', 'claude-code', '{}'::jsonb, $2)`,
    [AGENT, USER]
  );
}, 120_000);

beforeEach(() => {
  h.judge = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      String(url).endsWith("/api/judge-criteria") && h.judge
        ? h.judge()
        : new Response("not found", { status: 404 })
    )
  );
});

describe("a check gate whose AI judge could not run", () => {
  it("holds the session at the gate, paused, and never moves it to onFail", async () => {
    h.judge = QUOTA_429;
    const sessionId = await sessionAtWork();

    const res = await advanceToReview(sessionId);

    expect(res).toMatchObject({ gated: true, paused: true });
    expect(res.onFail).toBeUndefined();
    expect(await sessionOf(sessionId)).toMatchObject({
      status: "paused",
      current_stage: "review",
    });
    // The hold says the AI judge could not run, why (the described failure,
    // never the raw HTTP body), and that the owner can grade by hand.
    const gate = (await sessionOf(sessionId))!.metadata?.checkGate as {
      reason?: string;
    };
    expect(gate.reason).toContain("The AI judge could not run");
    expect(gate.reason).toContain("out of AI credits");
    expect(gate.reason).toContain('the owner can grade "audit" by hand');
    expect(gate.reason).not.toContain("HTTP 429");
  });

  it("the owner's grade resumes the held gate", async () => {
    h.judge = QUOTA_429;
    const sessionId = await sessionAtWork();
    await advanceToReview(sessionId);

    const { resumed } = await gradeCriterionAsOwner({
      sessionId,
      userId: USER,
      criterionKey: "audit",
      verdict: "pass",
    });

    expect(resumed).toBe(true);
    expect(await sessionOf(sessionId)).toMatchObject({
      status: "active",
      current_stage: "review",
    });
  });
});

describe("a check gate whose judge answered with no decider", () => {
  it("holds at the gate like any judge that could not run, and never moves to onFail", async () => {
    h.judge = NO_DECIDER;
    const sessionId = await sessionAtWork();

    const res = await advanceToReview(sessionId);

    expect(res).toMatchObject({ gated: true, paused: true });
    expect(res.onFail).toBeUndefined();
    expect(await sessionOf(sessionId)).toMatchObject({
      status: "paused",
      current_stage: "review",
    });
    const gate = (await sessionOf(sessionId))!.metadata?.checkGate as {
      reason?: string;
    };
    expect(gate.reason).toContain(
      "The AI judge could not run: The only available judge is the model that did the work"
    );
    expect(gate.reason).toContain('the owner can grade "audit" by hand');
  });
});

describe("a check gate whose judge ran and said fail", () => {
  it("still sends the run back to its onFail stage", async () => {
    h.judge = VERDICT("fail");
    const sessionId = await sessionAtWork();

    const res = await advanceToReview(sessionId);

    expect(res.onFail).toEqual({ toStage: "work" });
    expect(await sessionOf(sessionId)).toMatchObject({
      status: "active",
      current_stage: "work",
    });
  });
});

/** The session's current hold, as the transition log records it. */
const currentOf = async (sessionId: string, now?: Date) =>
  (
    await listHolds(
      (await h.init()) as Parameters<typeof listHolds>[0],
      { subjects: [{ subjectType: "focus_session", subjectId: sessionId }] },
      now
    )
  )[0];
const holdOf = async (sessionId: string) => (await currentOf(sessionId))?.hold;

/** Every move the log recorded for the session, as `from→to`, oldest first. */
const movesOf = async (sessionId: string) =>
  (
    await q<{ m: string }>(
      `select (transition->>'from') || '→' || (transition->>'to') as m
         from lifecycle_transition_outbox
        where transition->>'subjectId' = $1
        order by coalesce((transition->>'recordedAt')::timestamptz, created_at), created_at`,
      [sessionId]
    )
  ).rows.map((r) => r.m);

const updatedAtOf = async (sessionId: string) =>
  (
    await q<{ updated_at: string }>(
      `select updated_at::text from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.updated_at;

/** The pod's pull records an answer from the CP at `at`. */
const pulled = (state: "ok" | "empty", at: Date) =>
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
        actionUrl: state === "ok" ? null : "https://cp.example/credits",
      },
      checkedAt: at.toISOString(),
    },
    at
  );

/** A UPSTREAM fault, not an availability state. */
const UPSTREAM_502 = () =>
  new Response(JSON.stringify({ error: "Bad gateway" }), { status: 502 });

/** The AI service's own spend guard: an operator state the pull cannot see. */
const BUDGET_503 = () =>
  new Response(
    JSON.stringify({
      error: "Budget exceeded",
      failure: { code: "llm_budget_exceeded", retryable: false },
    }),
    { status: 503 }
  );

/** A sweep this long after now: past any retry date the gate wrote. */
const later = (ms: number) => new Date(Date.now() + ms);

describe("a check gate held because AI was not available grades again when AI is back", () => {
  beforeAll(() => {
    registerAiHeldGateRegrader((held) => regradeAiHeldGate(held));
  });
  beforeEach(async () => {
    await q(`delete from pod_settings`);
    // AI was out before the pause: the pull's memory says not available.
    await pulled("empty", new Date(Date.now() - 60_000));
  });

  /** Credits empty at the advance: held on the check AND on AI. */
  async function heldOnAi(): Promise<string> {
    h.judge = QUOTA_429;
    const sessionId = await sessionAtWork();
    await advanceToReview(sessionId);
    return sessionId;
  }

  it("holds on ai:available with the payer's wait, and a pass after AI is back moves on by itself", async () => {
    const sessionId = await heldOnAi();
    expect(await holdOf(sessionId)).toMatchObject({
      on: "external",
      ref: "check:review",
      until: { moves: "ai:available" },
    });

    // The credits came back: the pull sees it, the wake runs the worker.
    h.judge = VERDICT("pass");
    await pulled("ok", new Date(Date.now() + 1_000));
    await handleHoldResume({ devFact: "ai:available" });

    expect(await sessionOf(sessionId)).toMatchObject({
      status: "active",
      current_stage: "review",
    });
    expect(await holdOf(sessionId)).toBeUndefined();
  });

  it("the hourly sweep re-checks it too", async () => {
    const sessionId = await heldOnAi();
    h.judge = VERDICT("pass");
    await pulled("ok", new Date(Date.now() + 1_000));
    await handleHoldResume({});
    expect(await sessionOf(sessionId)).toMatchObject({ status: "active" });
  });

  it("AI still refused when it is graded again: it stays held, the same hold", async () => {
    const sessionId = await heldOnAi();
    const before = await holdOf(sessionId);
    await pulled("ok", new Date(Date.now() + 1_000));
    await handleHoldResume({ devFact: "ai:available" });
    expect(await sessionOf(sessionId)).toMatchObject({
      status: "paused",
      current_stage: "review",
    });
    expect(await holdOf(sessionId)).toEqual(before);
  });

  it("the judge says fail once AI is back: the check's own hold, then back to onFail", async () => {
    const sessionId = await heldOnAi();
    h.judge = VERDICT("fail");
    await pulled("ok", new Date(Date.now() + 1_000));
    await handleHoldResume({ devFact: "ai:available" });
    expect(await sessionOf(sessionId)).toMatchObject({
      status: "active",
      current_stage: "work",
    });
  });

  it("an answer computed before the pause says nothing about it: nothing is graded", async () => {
    await pulled("ok", new Date(Date.now() - 30_000));
    const sessionId = await heldOnAi();
    h.judge = VERDICT("pass");
    await handleHoldResume({ devFact: "ai:available" });
    expect(await sessionOf(sessionId)).toMatchObject({ status: "paused" });
  });

  it("AI back by the pull before the regrade could pass is still met on a later wake (met while true)", async () => {
    const sessionId = await heldOnAi();
    // The pull saw AI come back, but the AI service still refused (its
    // entitlement cache): held.
    await pulled("ok", new Date(Date.now() + 1_000));
    await handleHoldResume({ devFact: "ai:available" });
    expect(await sessionOf(sessionId)).toMatchObject({ status: "paused" });
    // A wake before the AI service's cache could catch up grades nothing,
    // though the judge would now pass: the first grade's claim on the hold's
    // Wait still runs (W-off-a, the one runner of the dual-run).
    h.judge = VERDICT("pass");
    await handleHoldResume({ devFact: "ai:available" });
    expect(await sessionOf(sessionId)).toMatchObject({ status: "paused" });
    // The delayed re-wake, no new transition: met.
    await handleHoldResume(
      { devFact: "ai:available" },
      later((AI_HOLD_RETRY_AFTER_S + 1) * 1000)
    );
    expect(await sessionOf(sessionId)).toMatchObject({ status: "active" });
  });

  it("a judge failure that is not about availability holds for the owner's grade, with a dated retry", async () => {
    h.judge = UPSTREAM_502;
    const sessionId = await sessionAtWork();
    const res = await advanceToReview(sessionId);
    expect(res).toMatchObject({ gated: true, paused: true });
    expect(res.onFail).toBeUndefined();
    const hold = await holdOf(sessionId);
    expect(hold).toMatchObject({ on: "thing", ref: "check:review" });
    const until = hold?.until as { date?: string } | undefined;
    expect(Date.parse(until?.date ?? "")).toBeGreaterThan(Date.now());

    // The date comes and the judge still fails: still held at the same
    // check, never resumed ungraded (decision 8), and the hold RE-DATED
    // (finding b058af24): its date lies ahead again, so it no longer reads
    // due; the wait keeps its start; one paused → paused move, no `active`.
    const movesBefore = await movesOf(sessionId);
    const updatedBefore = await updatedAtOf(sessionId);
    await handleHoldResume({}, later(2 * 3_600_000));
    expect(await sessionOf(sessionId)).toMatchObject({
      status: "paused",
      current_stage: "review",
    });
    const redated = await currentOf(sessionId);
    expect(redated?.hold).toMatchObject({
      on: "thing",
      ref: "check:review",
      since: hold!.since,
      resumeTo: hold!.resumeTo,
    });
    const next = (redated?.hold.until as { date?: string } | undefined)?.date;
    expect(Date.parse(next ?? "")).toBeGreaterThan(Date.parse(until!.date!));
    expect(Date.parse(next ?? "")).toBeGreaterThan(Date.now());
    expect(redated?.resumeDue).toBe(false);
    expect(await movesOf(sessionId)).toEqual([...movesBefore, "paused→paused"]);
    // A regrade is not activity: the session's last real touch stays.
    expect(await updatedAtOf(sessionId)).toBe(updatedBefore);

    // A later sweep, the judge runs and passes: the run moves on.
    h.judge = VERDICT("pass");
    await handleHoldResume({}, later(3 * 3_600_000));
    expect(await sessionOf(sessionId)).toMatchObject({
      status: "active",
      current_stage: "review",
    });
  });

  it("the AI budget still paused when its date comes: held at the same check, re-dated, graded again only once the new date comes", async () => {
    h.judge = BUDGET_503;
    const sessionId = await sessionAtWork();
    await advanceToReview(sessionId);
    const first = await holdOf(sessionId);
    expect(first).toMatchObject({ on: "external", ref: "check:review" });
    const firstDate = (first?.until as { date: string }).date;

    let judged = 0;
    h.judge = () => {
      judged++;
      return BUDGET_503();
    };
    await handleHoldResume({}, later(2 * 3_600_000));
    expect(judged).toBe(1);
    expect(await sessionOf(sessionId)).toMatchObject({
      status: "paused",
      current_stage: "review",
    });
    const after = await currentOf(sessionId);
    expect(after?.hold.ref).toBe("check:review");
    const nextDate = (after?.hold.until as { date: string }).date;
    expect(Date.parse(nextDate)).toBeGreaterThan(Date.parse(firstDate));
    expect(after?.resumeDue).toBe(false);

    // The next sweep before the new date grades nothing.
    await handleHoldResume({});
    expect(judged).toBe(1);
    expect(await sessionOf(sessionId)).toMatchObject({ status: "paused" });
  });

  it("a session that moved to another gate while the judge was asked is left as it stands: no re-hold over the newer gate", async () => {
    h.judge = BUDGET_503;
    const sessionId = await sessionAtWork();
    await advanceToReview(sessionId);
    const due = await holdOf(sessionId);
    const movesBefore = await movesOf(sessionId);
    // While the judge is asked, the session's gate record moves on (an
    // advance and a pause at another gate, compressed to its record).
    h.judge = (async () => {
      await q(
        `update focus_sessions
            set metadata = jsonb_set(metadata, '{checkGate,stageKey}', '"publish"')
          where id = $1`,
        [sessionId]
      );
      return BUDGET_503();
    }) as unknown as () => Response;
    // The door itself, for this session only: a sweep would also grade the
    // other suites' due holds, and their judge calls would move this record
    // before its own grade began (then nothing is graded at all).
    let judged = 0;
    const moveOn = h.judge;
    h.judge = (async () => {
      judged++;
      return (moveOn as unknown as () => Promise<Response>)();
    }) as unknown as () => Response;
    const graded = await regradeAiHeldGate({
      sessionId,
      userId: USER,
      until: due!.until,
    });
    expect(judged).toBe(1);
    expect(graded).toBe("held");
    expect(await movesOf(sessionId)).toEqual(movesBefore);
  });

  it("the AI service's own state (budget, provider, service) retries on a date, never on ai:available", async () => {
    h.judge = BUDGET_503;
    const sessionId = await sessionAtWork();
    await advanceToReview(sessionId);
    const hold = await holdOf(sessionId);
    expect(hold).toMatchObject({ on: "external", ref: "check:review" });
    expect(hold?.until).toHaveProperty("date");

    h.judge = VERDICT("pass");
    await handleHoldResume({}, later(2 * 3_600_000));
    expect(await sessionOf(sessionId)).toMatchObject({ status: "active" });
  });

  it("a payer hold whose judge now fails for the AI service's own reason is re-held on a date", async () => {
    const sessionId = await heldOnAi();
    h.judge = BUDGET_503;
    await pulled("ok", new Date(Date.now() + 1_000));
    await handleHoldResume({ devFact: "ai:available" });
    expect(await sessionOf(sessionId)).toMatchObject({
      status: "paused",
      current_stage: "review",
    });
    expect((await holdOf(sessionId))?.until).toHaveProperty("date");
  });
});
