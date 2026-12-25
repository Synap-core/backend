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
    sends: [] as Array<{
      queue: string;
      sessionId: string;
      agentClose?: true;
    }>,
    facts: [] as Array<Record<string, unknown>>,
    /** What the fake IS answers on `/api/judge-criteria`, and how often it was asked. */
    judge: null as null | ((keys: string[]) => Response | Promise<Response>),
    judgeCalls: 0,
    /** The criterion keys of each judge call. */
    asked: [] as string[][],
    /** What the judge was last given to read. */
    material: "",
    /** Per-criterion verdicts; a key not named fails. */
    verdicts: {} as Record<string, string>,
    capabilityRuns: 0,
    /** Runs in place of the evaluation, when set. */
    evaluate: null as null | (() => Promise<never>),
    roomPosts: [] as Array<Record<string, unknown>>,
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
    getBoss: () => ({
      send: async (
        queue: string,
        data: { sessionId: string; agentClose?: true }
      ) => {
        h.sends.push({ queue, ...data });
        return "job";
      },
    }),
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
// Only the interruption is faked: with no hook set, the real door runs.
vi.mock("../evaluations/evaluate.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../evaluations/evaluate.js")>();
  return {
    ...actual,
    evaluateSession: (p: Parameters<typeof actual.evaluateSession>[0]) =>
      h.evaluate ? h.evaluate() : actual.evaluateSession(p),
  };
});
vi.mock("../../capabilities/execute-capability.js", () => ({
  executeCapability: async () => {
    h.capabilityRuns++;
    return { kind: "run", result: { passed: true } };
  },
}));
vi.mock("../../messaging/post-message.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postChannelMessage: async (p: Record<string, unknown>) => {
    h.roomPosts.push(p);
    return { messageId: "m-1", ackState: "acked" };
  },
}));
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: vi.fn(async () => ({
    endpoint: "http://is",
    serviceApiKey: "k",
  })),
}));

import { ENDED_RUN_GRADE_QUEUE } from "@synap/jobs/workers/ended-run-grade-worker.js";
import { BACKFILL_GRADE_EVIDENCE } from "@synap/jobs/utils/playbook-scorecard.js";
import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { recordSessionSpawn } from "@synap/database";
import { goalCriteriaFailedTwice } from "@synap-core/types/units";
import {
  AGENT_SAYS_HEADING,
  CANCELLED_HEADING,
} from "../evaluations/judge-material.js";
import { readThingRoles } from "../../status/status-roles.js";
import { completeFocusSession } from "../complete-session.js";
import { evaluateSession } from "../evaluations/evaluate.js";
import { closeEndedRunSessions } from "../session-lifecycle-sweep.js";
import { gradeEndedRun } from "../grade-ended-run.js";
import { gradeEndedRunReactionEffect } from "../../reactions/grade-ended-run-effect.js";
import { runSessionRule } from "../../../__tests__/session-rule.js";
import { planOldRunBatch, startOldRunBatch } from "../old-run-batch.js";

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

const judgeCriterion = (key: string) => ({
  key,
  statement: `Criterion ${key}`,
  check: { kind: "judge" },
});
/** Answers as the IS does: 400 past 12 criteria, else one verdict per key. */
const ANSWER = (keys: string[]) =>
  keys.length > 12
    ? Response.json({ error: "Validation error" }, { status: 400 })
    : Response.json({
        decider: "llm",
        model: "judge/model-b",
        verdicts: keys.map((key) => ({
          key,
          verdict: h.verdicts[key] ?? "fail",
          rationale: "read the plan",
        })),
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
  metadata: Record<string, unknown> = {},
  more: { criteria?: unknown[]; trackId?: string; channelId?: string } = {}
): Promise<string> {
  const id = randomUUID();
  const playbookId = randomUUID();
  const at = new Date().toISOString();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, playbook_id, expected_outputs, criteria, metadata, agent_ids, track_id, channel_id, started_at, created_at, updated_at)
     values ($1, $2, 'Plan Next Content', 'Plan it', 'active', 'playbook', $3,
             '[]'::jsonb, $4::jsonb, $5::jsonb, '{}', $6, $7, now(), now(), now())`,
    [
      id,
      USER,
      playbookId,
      JSON.stringify(more.criteria ?? CRITERIA),
      JSON.stringify(metadata),
      more.trackId ?? null,
      more.channelId ?? null,
    ]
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

/** Run the grading rule on every `closed` fact owed so far; the jobs it queued. */
async function deliverCloses(facts = h.facts): Promise<string[]> {
  h.sends.length = 0;
  for (const fact of facts) {
    if (fact.subjectType !== "focus_session" || fact.action !== "closed") {
      continue;
    }
    await runSessionRule(
      gradeEndedRunReactionEffect,
      fact.subjectId as string,
      USER,
      // The fact's own data: an agent's close says there what it promised.
      { data: (fact.data ?? {}) as Record<string, unknown> }
    );
  }
  return h.sends.map((s) => {
    expect(s.queue).toBe(ENDED_RUN_GRADE_QUEUE);
    return s.sessionId;
  });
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
/** A grade the run already had, given while it was worked. */
const priorGrade = (id: string, key: string, verdict: string) =>
  q(
    `insert into session_evaluations (session_id, user_id, criterion_key, attempt, verdict, evaluator_kind, evaluator_id, evidence)
     values ($1, $2, $3, 1, $4, 'judge', 'judge/model-a', '{}'::jsonb)`,
    [id, USER, key, verdict]
  );
/** What the row says about its automatic grading. */
const claimOf = async (id: string) =>
  (
    await q<{ g: Record<string, unknown> | null }>(
      `select metadata -> 'endedRunGrade' as g from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.g;
const count = async (table: string) =>
  (await q<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!
    .n;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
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
  h.judge = ANSWER;
  h.asked.length = 0;
  h.material = "";
  h.verdicts = {};
  h.capabilityRuns = 0;
  h.evaluate = null;
  h.roomPosts.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith("/api/judge-criteria") || !h.judge) {
        return new Response("not found", { status: 404 });
      }
      h.judgeCalls++;
      const body = JSON.parse(String(init?.body)) as {
        criteria: Array<{ key: string }>;
        material: string;
      };
      h.material = body.material;
      const keys = body.criteria.map((c) => c.key);
      h.asked.push(keys);
      return h.judge(keys);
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
    expect(await gradeEndedRun({ sessionId: id })).toMatchObject({
      status: "graded",
      recorded: 1,
      notJudged: [],
    });
    expect(await claimOf(id)).toMatchObject({ status: "graded", recorded: 1 });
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

/**
 * The trial run of 25 Dec 2026: an outside AI closed its sessions with a
 * reason, never asked for a grade, and said they were "judged afterwards".
 */
describe("a session an agent closes itself", () => {
  const GOAL = randomUUID();
  const AGENT: Holder = { kind: "agent", claimed: true };
  const judged = (key: string, more = {}) => ({
    ...judgeCriterion(key),
    ...more,
  });
  const agentClose = (sessionId: string) =>
    completeFocusSession({
      sessionId,
      userId: USER,
      agentUserId: randomUUID(),
      notDoneReason: "Qualified and next action set.",
    });
  /** Deliver the close, run the job it queued with its own data. */
  async function work(): Promise<string[]> {
    const asked = await deliverCloses(h.facts.splice(0));
    for (const { sessionId, agentClose } of [...h.sends]) {
      await gradeEndedRun({ sessionId, ...(agentClose ? { agentClose } : {}) });
    }
    return asked;
  }

  it("is graded once, and the agent is told so, with what a fail means", async () => {
    h.verdicts = { "pairs-only": "pass" };
    const id = await run("completed", AGENT);
    const out = await agentClose(id);
    expect(JSON.stringify(out)).toContain(
      "The pod grades these now, once: pairs-only."
    );
    // The person hears that a grade is on its way, and where it will be.
    expect(JSON.stringify(out)).toContain(
      "this check is being graded right now"
    );
    expect(JSON.stringify(out)).toContain(`/open/${id}`);
    expect(JSON.stringify(out)).toContain("never call it open or unmeasured");
    expect(await work()).toEqual([id]);
    expect(await grades(id)).toEqual([
      { criterion_key: "pairs-only", verdict: "pass" },
    ]);
    expect(h.judgeCalls).toBe(1);
    // Asked again: the claim holds, nothing is paid twice.
    await gradeEndedRun({ sessionId: id, agentClose: true });
    expect(h.judgeCalls).toBe(1);
  });

  it("only its required, judged, ungraded checks of stages it reached", async () => {
    const id = await run(
      "completed",
      AGENT,
      {},
      {
        criteria: [
          judged("now", { stageKey: "research" }),
          judged("later", { stageKey: "pursue" }),
          judged("extra", { required: false }),
          { ...judged("mine"), check: { kind: "human" } },
          {
            ...judged("count"),
            check: { kind: "capability", capability: "measure.check" },
          },
        ],
      }
    );
    await q(
      `update focus_sessions set current_stage = 'research', stages = $2::jsonb where id = $1`,
      [
        id,
        JSON.stringify([
          { key: "research", name: "R" },
          { key: "pursue", name: "P" },
        ]),
      ]
    );
    const said = JSON.stringify(await agentClose(id));
    expect(said).toContain("The pod grades these now, once: now.");
    expect(said).toMatch(/Not graded after the close: [^.]*later/);
    await work();
    expect(h.asked).toEqual([["now"]]);
    expect(h.capabilityRuns).toBe(0);
  });

  // The pod's own run, closed by its agent: said and done must be one list. An
  // optional check is graded as when the run ends by itself: a goal's is one.
  it.each([
    ["now and later", ["now", "later"], [["now", "extra", "goals"]]],
    ["later alone", ["later"], [["extra", "goals"]]],
  ])("on a run the pod works itself too: %s", async (_name, keys, asked) => {
    const stageOf = { now: "research", later: "pursue" } as const;
    const id = await run(
      "completed",
      POD,
      {},
      {
        criteria: [
          ...keys.map((k) =>
            judged(k, { stageKey: stageOf[k as keyof typeof stageOf] })
          ),
          judged("extra", { required: false }),
          judged("goals", { required: false, fromGoal: GOAL }),
        ],
        trackId: GOAL,
      }
    );
    await q(
      `update focus_sessions set current_stage = 'research', stages = $2::jsonb where id = $1`,
      [
        id,
        JSON.stringify([
          { key: "research", name: "R" },
          { key: "pursue", name: "P" },
        ]),
      ]
    );
    const said = JSON.stringify(await agentClose(id));
    expect(said).toMatch(/Not graded after the close: later\./);
    expect(said).toContain(
      `The pod grades these now, once: ${asked[0]!.join(", ")}.`
    );
    expect(await work()).toEqual([id]);
    expect(h.asked).toEqual(asked);
  });

  it.each([
    ["one that named a goal's check", GOAL, ["goals"], [["goals"]]],
    ["one that named none", GOAL, [], []],
    ["one whose check is of a goal it left", randomUUID(), ["goals"], []],
  ])("an outside agent's run: %s", async (_name, trackId, named, asked) => {
    const id = await run(
      "completed",
      AGENT,
      {},
      {
        criteria: [
          judged("extra", { required: false }),
          ...named.map((k) => judged(k, { required: false, fromGoal: GOAL })),
        ],
        trackId,
      }
    );
    // Nothing required is open, and the agent is still told what is graded.
    const said = JSON.stringify(
      await completeFocusSession({
        sessionId: id,
        userId: USER,
        agentUserId: randomUUID(),
      })
    );
    expect(said.includes("The pod grades these now, once: goals.")).toBe(
      asked.length > 0
    );
    await work();
    expect(h.asked).toEqual(asked);
  });

  it("never a session with no playbook and no goal, and the agent is told nobody will", async () => {
    const id = await run("completed", AGENT);
    await q(
      `update focus_sessions set playbook_id = null, origin = 'agent' where id = $1`,
      [id]
    );
    expect(JSON.stringify(await agentClose(id))).toContain(
      "Not graded after the close: pairs-only."
    );
    expect(await work()).toEqual([]);
    expect(h.judgeCalls).toBe(0);
  });

  it("nor one a person closes, nor one that was cancelled", async () => {
    const own = await run("completed", AGENT);
    await completeFocusSession({ sessionId: own, userId: USER });
    const cancelled = await run("completed", AGENT);
    await completeFocusSession({
      sessionId: cancelled,
      userId: USER,
      agentUserId: randomUUID(),
      terminalStatus: "cancelled",
    });
    expect(await work()).toEqual([]);
  });

  it("the AI refused for want of credits: kept, not failed, nothing spent twice", async () => {
    h.judge = QUOTA_429;
    const id = await run("completed", AGENT);
    await agentClose(id);
    await work();
    expect(await grades(id)).toEqual([]);
    const [row] = (
      await q<{ metadata: { heldGrade?: { keys: string[] } } }>(
        `select metadata from focus_sessions where id = $1`,
        [id]
      )
    ).rows;
    expect(row!.metadata.heldGrade?.keys).toEqual(["pairs-only"]);
  });
});

describe("a dropped lead: what the judge reads at an agent's close", () => {
  const LEAD = randomUUID();
  const PERSON = randomUUID();
  const SAYS =
    "Dropped: they sell to schools, the offer is for clinics. Nothing to pursue.";
  const lead = async (
    title: string,
    status: string,
    fields: Record<string, unknown>
  ) => {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, profile_id, type, title, properties, system_data)
       values ($1, $2, $3, 'person', $4, '{}'::jsonb, '{}'::jsonb)`,
      [id, USER, PERSON, title]
    );
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, status, properties, metadata)
       values ($1, $2, $3, $4, $5, $6::jsonb, '{}'::jsonb)`,
      [randomUUID(), id, LEAD, USER, status, JSON.stringify(fields)]
    );
    return id;
  };
  /** One lead qualified by an agent, closed with `SAYS`, graded by the job. */
  const qualified = async (leadId: string) => {
    const id = await run(
      "completed",
      { kind: "agent", claimed: true },
      {},
      {
        criteria: [
          { ...judgeCriterion("leads-match"), fromGoal: true, required: true },
        ],
      }
    );
    await q(`update focus_sessions set subject_entity_id = $2 where id = $1`, [
      id,
      leadId,
    ]);
    await completeFocusSession({
      sessionId: id,
      userId: USER,
      agentUserId: randomUUID(),
      notDoneReason: SAYS,
    });
    await gradeEndedRun({ sessionId: id, agentClose: true });
    return id;
  };
  /** The record as the judge is shown it: everything under its heading. */
  const recordShown = () =>
    h.material.split("### record this session worked on")[1] ?? "";

  beforeAll(async () => {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
       values ($1, 'person', 'Person', 'kind', 'system', 'pod', true, '{}'::jsonb, null),
              ($2, 'lead', 'Lead', 'role', 'system', 'pod', true, '{}'::jsonb, null)`,
      [PERSON, LEAD]
    );
  });
  beforeEach(() => {
    // Decides from the record alone, as the material tells the real one to.
    h.judge = (keys) => {
      const ok = /ROLE lead, status dropped:.*"dropReason":"\S/.test(
        recordShown()
      );
      for (const k of keys) h.verdicts[k] = ok ? "pass" : "fail";
      return ANSWER(keys);
    };
  });

  it("a claim the record contradicts does not pass, and is shown as a claim", async () => {
    const id = await qualified(await lead("Ana", "new", {}));
    const claim = h.material.indexOf(SAYS);
    expect(claim).toBeGreaterThan(h.material.indexOf(AGENT_SAYS_HEADING));
    // Said once, under its own heading: not in the report, not in the record.
    expect(h.material.split(SAYS)).toHaveLength(2);
    expect(recordShown()).toContain("ROLE lead, status new:");
    expect(await grades(id)).toEqual([
      { criterion_key: "leads-match", verdict: "fail" },
    ]);
  });

  it("two rightly dropped leads pass, so a goal that starts its own runs goes on", async () => {
    const runs = [];
    for (const name of ["Ben", "Cleo"]) {
      const id = await qualified(
        await lead(name, "dropped", { dropReason: "Sells to schools" })
      );
      const { rows } = await q<{ criterion_key: string; verdict: string }>(
        `select criterion_key, verdict from session_evaluations where session_id = $1`,
        [id]
      );
      runs.push({
        sessionId: id,
        criterionKeys: ["leads-match"],
        evaluations: rows.map((r) => ({
          criterionKey: r.criterion_key,
          verdict: r.verdict as "pass" | "fail",
          evaluatorKind: "judge" as const,
          createdAt: new Date(),
        })),
      });
    }
    expect(runs.map((r) => r.evaluations.map((e) => e.verdict))).toEqual([
      ["pass"],
      ["pass"],
    ]);
    expect(
      goalCriteriaFailedTwice([{ key: "leads-match", required: true }], runs)
    ).toEqual([]);
  });

  it("a cancelled step's reason is a claim too; another session's is not shown", async () => {
    const id = await run("completed");
    const step = async (
      parent: string,
      title: string,
      reason: string,
      by: string = randomUUID()
    ) => {
      const child = await run("completed", POD, {
        run: { cancel: { reason, by } },
      });
      await q(
        `update focus_sessions set status = 'cancelled', title = $2 where id = $1`,
        [child, title]
      );
      await recordSessionSpawn({
        childSessionId: child,
        parentSessionId: parent,
        userId: USER,
      });
    };
    await step(id, "Write to Ana", "She left the company.");
    await step(id, "Call Ben", "I called him myself.", USER);
    // Taken out of this session again: no step of it any more.
    await step(id, "Let go", "Moved to another session.");
    await q(
      `update links set state = 'released' where to_id = $1 and from_id = (select id::text from focus_sessions where title = 'Let go')`,
      [id]
    );
    await step(await run("completed"), "Elsewhere", "Not this session's.");
    await q(`update focus_sessions set status = 'closed' where id = $1`, [id]);
    await gradeEndedRun({ sessionId: id });
    expect(h.material).toContain(
      `${AGENT_SAYS_HEADING}\n- step "Write to Ana" was cancelled: She left the company.`
    );
    // The person's own reason is no claim of the agent's.
    expect(h.material).toContain(
      `${CANCELLED_HEADING}\n- step "Call Ben" was cancelled: I called him myself.`
    );
    expect(h.material).not.toContain("Not this session's.");
    expect(h.material).not.toContain("Let go");
  });

  it.each([
    ["a session of a space", true],
    ["a session of no space", false],
  ])("never a role of another space: %s", async (_name, inSpace) => {
    const [crm, finance] = [randomUUID(), randomUUID()];
    for (const ws of [crm, finance])
      await q(
        `insert into workspaces (id, name, owner_id) values ($1, 'Space', $2)`,
        [ws, USER]
      );
    const id = await lead("Ana", "new", { nextAction: "Call" });
    for (const [ws, fields] of [
      [crm, { seenIn: "crm" }],
      [finance, { amountOwed: 4000 }],
    ] as const)
      await q(
        `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, properties, metadata)
         values ($1, $2, $3, $4, $5, 'open', $6::jsonb, '{}'::jsonb)`,
        [randomUUID(), id, LEAD, USER, ws, JSON.stringify(fields)]
      );
    // The owner may see all three; the session's other readers may not.
    expect((await readThingRoles(USER, [id])).get(id)).toHaveLength(3);
    const s = await run("completed", POD);
    await q(
      `update focus_sessions set subject_entity_id = $2, workspace_id = $3, status = 'closed' where id = $1`,
      [s, id, inSpace ? crm : null]
    );
    await gradeEndedRun({ sessionId: s });
    expect(recordShown()).toContain('"nextAction":"Call"');
    expect(recordShown().includes("seenIn")).toBe(inSpace);
    expect(h.material).not.toContain("amountOwed");
  });

  it("nor the own fields of a record of another space, unless it has a role here", async () => {
    const [crm, finance] = [randomUUID(), randomUUID()];
    for (const ws of [crm, finance])
      await q(
        `insert into workspaces (id, name, owner_id) values ($1, 'Space', $2)`,
        [ws, USER]
      );
    const id = await lead("Ana", "new", { nextAction: "Call" });
    await q(
      `update entities set workspace_id = $2, properties = '{"iban":"FR76"}'::jsonb where id = $1`,
      [id, finance]
    );
    const graded = async (ws: string) => {
      const s = await run("completed", POD);
      await q(
        `update focus_sessions set subject_entity_id = $2, workspace_id = $3, status = 'closed' where id = $1`,
        [s, id, ws]
      );
      await gradeEndedRun({ sessionId: s });
      return h.material;
    };
    const elsewhere = await graded(crm);
    expect(elsewhere).not.toContain("FR76");
    expect(elsewhere).toContain("the record belongs to another space");
    expect(await graded(finance)).toContain("FR76");
    // A role in the CRM lets the CRM read the record, as everywhere in the pod.
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, metadata)
       values ($1, $2, $3, $4, $5, '{}'::jsonb, '{}'::jsonb)`,
      [randomUUID(), id, LEAD, USER, crm]
    );
    expect(await graded(crm)).toContain("FR76");
  });
});

describe("which criteria are graded", () => {
  it("never runs a capability check: it would run with the owner's rights", async () => {
    const id = await run(
      "completed",
      POD,
      {},
      {
        criteria: [
          ...CRITERIA,
          {
            key: "published",
            statement: "It is published",
            check: { kind: "capability", capability: "site.publish" },
          },
        ],
      }
    );
    await completeFocusSession({ sessionId: id, userId: USER });
    await gradeEndedRun({ sessionId: id });
    expect(h.capabilityRuns).toBe(0);
    expect((await grades(id)).map((g) => g.criterion_key)).toEqual([
      "pairs-only",
    ]);
  });

  it("a run with only capability checks queues no job", async () => {
    const id = await run(
      "completed",
      POD,
      {},
      {
        criteria: [
          {
            key: "published",
            statement: "It is published",
            check: { kind: "capability", capability: "site.publish" },
          },
        ],
      }
    );
    await completeFocusSession({ sessionId: id, userId: USER });
    expect(await deliverCloses()).toEqual([]);
  });

  it.each(["fail", "unmeasured", "pass"])(
    "a criterion already judged %s is not paid for again",
    async (verdict) => {
      const id = await run(
        "completed",
        POD,
        {},
        {
          criteria: [judgeCriterion("old"), judgeCriterion("new")],
        }
      );
      await priorGrade(id, "old", verdict);
      await completeFocusSession({ sessionId: id, userId: USER });
      expect(await gradeEndedRun({ sessionId: id })).toMatchObject({
        status: "graded",
        recorded: 1,
      });
      expect(h.asked).toEqual([["new"]]);
    }
  );

  it("a run whose every judge criterion was graded queues no job", async () => {
    const id = await run("completed");
    await priorGrade(id, "pairs-only", "fail");
    await completeFocusSession({ sessionId: id, userId: USER });
    expect(await deliverCloses()).toEqual([]);
    expect(await gradeEndedRun({ sessionId: id })).toEqual({
      status: "skipped",
    });
    expect(h.judgeCalls).toBe(0);
  });

  it("more than 12 criteria: asked in calls of 12, all graded", async () => {
    const keys = Array.from({ length: 24 }, (_, i) => `c-${i + 1}`);
    const id = await run(
      "completed",
      POD,
      {},
      {
        criteria: keys.map(judgeCriterion),
      }
    );
    await completeFocusSession({ sessionId: id, userId: USER });
    expect(await gradeEndedRun({ sessionId: id })).toMatchObject({
      status: "graded",
      recorded: 24,
    });
    expect(h.asked).toEqual([keys.slice(0, 12), keys.slice(12)]);
    expect(await grades(id)).toHaveLength(24);
  });
});

describe("a run in a goal, with a room", () => {
  it("its goal hears the pass; the closed room and the person's slots stay as they were", async () => {
    const projectId = randomUUID();
    const trackId = randomUUID();
    await q(
      `insert into projects (id, user_id, name, status, created_at, updated_at) values ($1, $2, 'P', 'active', now(), now())`,
      [projectId, USER]
    );
    await q(
      `insert into project_tracks (id, project_id, user_id, name, status, criteria, definition_snapshot, method_version, params, stage_history, metadata, created_at, updated_at)
       values ($1, $2, $3, 'Publish weekly', 'active', $4::jsonb, '{}'::jsonb, '1', '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
      [
        trackId,
        projectId,
        USER,
        JSON.stringify([judgeCriterion("new"), judgeCriterion("old")]),
      ]
    );
    const id = await run(
      "completed",
      POD,
      {},
      {
        criteria: [judgeCriterion("old"), judgeCriterion("new")],
        trackId,
        channelId: randomUUID(),
      }
    );
    await priorGrade(id, "old", "fail");
    h.verdicts = { new: "pass" };
    await completeFocusSession({ sessionId: id, userId: USER });
    h.roomPosts.length = 0;

    await gradeEndedRun({ sessionId: id });

    expect(h.asked).toEqual([["new"]]);
    expect(h.roomPosts).toEqual([]);
    const [row] = (
      await q<{ status: string; expected_outputs: unknown[] }>(
        `select status, expected_outputs from focus_sessions where id = $1`,
        [id]
      )
    ).rows;
    expect(row).toEqual({ status: "closed", expected_outputs: [] });
    // The goal's own claim item, the existing door's: one, for its judge.
    const told = (
      await q<{ type: string; source_id: string }>(
        `select type, source_id from notifications where source_id = $1`,
        [trackId]
      )
    ).rows;
    expect(told).toEqual([
      { type: "track.criterion_claimed", source_id: trackId },
    ]);
  });

  it("a second failed check posts its news in an open room, never in a closed one", async () => {
    const open = await run("running", POD, {}, { channelId: randomUUID() });
    const closed = await run("completed", POD, {}, { channelId: randomUUID() });
    await completeFocusSession({ sessionId: closed, userId: USER });
    for (const id of [open, closed]) await priorGrade(id, "pairs-only", "fail");
    h.roomPosts.length = 0;

    await evaluateSession({ sessionId: closed, userId: USER });
    expect(await grades(closed)).toHaveLength(2);
    expect(h.roomPosts).toEqual([]);

    // Non-vacuity: the same second failure is said in a live room.
    await evaluateSession({ sessionId: open, userId: USER });
    expect(h.roomPosts).toHaveLength(1);
  });
});

describe("an old run graded late (backfill)", () => {
  const evidenceOf = async (id: string) =>
    (
      await q<{ evidence: unknown }>(
        `select evidence from session_evaluations where session_id = $1`,
        [id]
      )
    ).rows.map((r) => r.evidence);

  it("marks its grades; a run graded as it ends carries no mark", async () => {
    const old = await run("completed");
    const fresh = await run("completed");
    for (const id of [old, fresh]) {
      await completeFocusSession({ sessionId: id, userId: USER });
    }
    await gradeEndedRun({ sessionId: old, backfill: true });
    await gradeEndedRun({ sessionId: fresh });
    expect(await evidenceOf(old)).toEqual([BACKFILL_GRADE_EVIDENCE]);
    expect(await evidenceOf(fresh)).toEqual([{}]);
  });

  it("refuses a run filed in a goal: a pass would ask its judge", async () => {
    const id = await run("completed", POD, {}, { trackId: randomUUID() });
    await completeFocusSession({ sessionId: id, userId: USER });
    expect(await gradeEndedRun({ sessionId: id, backfill: true })).toEqual({
      status: "skipped",
    });
    expect(h.judgeCalls).toBe(0);
    expect(await claimOf(id)).toBeNull();
  });
});

describe("an old run stays quiet", () => {
  it("joined a goal while the judge answered: no grade is written, the goal hears nothing", async () => {
    const id = await run("completed");
    await completeFocusSession({ sessionId: id, userId: USER });
    h.judge = async (keys) => {
      await q(`update focus_sessions set track_id = $2 where id = $1`, [
        id,
        randomUUID(),
      ]);
      return ANSWER(keys);
    };
    await gradeEndedRun({ sessionId: id, backfill: true });
    expect(h.judgeCalls).toBe(1);
    expect(await grades(id)).toEqual([]);
    const claim = await claimOf(id);
    expect(claim).toMatchObject({
      status: "not_graded",
      reason: expect.stringContaining("in a goal now"),
    });
    // Not an outage: it is not tried again.
    expect(claim).not.toHaveProperty("retryable");
  });

  it("continued while the judge answered: a late grade is refused, a fresh one is written as before", async () => {
    const gradesAfterContinue = async (backfill?: true) => {
      const id = await run("completed");
      await completeFocusSession({ sessionId: id, userId: USER });
      h.judge = async (keys) => {
        await q(`update focus_sessions set status = 'active' where id = $1`, [
          id,
        ]);
        return ANSWER(keys);
      };
      await gradeEndedRun({ sessionId: id, backfill });
      return grades(id);
    };
    expect(await gradesAfterContinue(true)).toEqual([]);
    expect(await gradesAfterContinue()).toHaveLength(1);
  });

  it("a late fail leaves both attempts; an ordinary fail uses one", async () => {
    const recordedAfter = async (backfill?: true) => {
      const id = await run("completed");
      await completeFocusSession({ sessionId: id, userId: USER });
      await gradeEndedRun({ sessionId: id, backfill });
      expect(await grades(id)).toHaveLength(1);
      for (let i = 0; i < 3; i++) {
        await evaluateSession({ sessionId: id, userId: USER });
      }
      return (await grades(id)).length - 1;
    };
    expect(await recordedAfter(true)).toBe(2);
    expect(await recordedAfter()).toBe(1);
  });
});

describe("a batch of old runs", () => {
  /** Runs closed two days ago, each with `n` judge criteria. */
  const oldRuns = async (count: number, n: number, closedDaysAgo = 2) => {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = await run(
        "completed",
        POD,
        {},
        {
          criteria: Array.from({ length: n }, (_, k) =>
            judgeCriterion(`c-${k}`)
          ),
        }
      );
      await q(
        `update focus_sessions set status = 'closed', closed_at = now() - ($2::int * interval '1 day') where id = $1`,
        [id, closedDaysAgo]
      );
      ids.push(id);
    }
    return ids;
  };
  const fakeQueue = (unfinished: number) => {
    const sent: string[] = [];
    return {
      sent,
      unfinished: async () => unfinished,
      send: async (ids: readonly string[]) => void sent.push(...ids),
    };
  };

  it("takes at most 25 runs and leaves the rest", async () => {
    await oldRuns(27, 1);
    const queue = fakeQueue(0);
    const res = await startOldRunBatch(queue);
    expect(res).toMatchObject({
      status: "started",
      plan: { total: { runs: 27, criteria: 27 } },
    });
    expect(new Set(queue.sent).size).toBe(25);
  });

  it("takes at most 100 criteria", async () => {
    await oldRuns(5, 24);
    const queue = fakeQueue(0);
    await startOldRunBatch(queue);
    // Four runs are 96 criteria; the fifth would pass 100.
    expect(queue.sent).toHaveLength(4);
  });

  it("queues nothing while the last batch is unfinished", async () => {
    await oldRuns(1, 1);
    const queue = fakeQueue(1);
    expect(await startOldRunBatch(queue)).toEqual({
      status: "busy",
      unfinished: 1,
    });
    expect(queue.sent).toEqual([]);
  });

  it("puts runs already asked behind the others, the longest unasked first", async () => {
    // Asked runs are the most recently closed: newest-first would lead with them.
    const [askedLast, askedFirst] = await oldRuns(2, 1, 2);
    const [older] = await oldRuns(1, 1, 9);
    const asked = (id: string, at: string) =>
      q(
        `update focus_sessions set metadata = jsonb_build_object('endedRunGrade', jsonb_build_object('at', $2::text, 'retryable', true)) where id = $1`,
        [id, at]
      );
    await asked(askedLast!, "2026-12-22T10:00:00.000Z");
    await asked(askedFirst!, "2026-12-20T10:00:00.000Z");
    expect((await planOldRunBatch()).batch.sessionIds).toEqual([
      older,
      askedFirst,
      askedLast,
    ]);
  });

  it("leaves out a run closed today, one in a goal and one already graded; takes one an outage missed", async () => {
    await oldRuns(1, 1, 0);
    const [inGoal, graded, missed] = await oldRuns(3, 1);
    await q(`update focus_sessions set track_id = $2 where id = $1`, [
      inGoal,
      randomUUID(),
    ]);
    await gradeEndedRun({ sessionId: graded!, backfill: true });
    h.judge = QUOTA_429;
    await gradeEndedRun({ sessionId: missed!, backfill: true });
    expect((await planOldRunBatch()).batch.sessionIds).toEqual([missed]);
  });
});

describe("a grading that could not be done says so on the session", () => {
  it("an error after the claim: the reason is kept, and a retry spends nothing", async () => {
    const id = await run("completed");
    await completeFocusSession({ sessionId: id, userId: USER });
    h.evaluate = async () => {
      throw new Error("connection lost");
    };
    await gradeEndedRun({ sessionId: id }).catch(() => undefined);
    expect(await claimOf(id)).toMatchObject({
      status: "not_graded",
      notJudged: ["pairs-only"],
      reason: "The grading stopped on an error: connection lost",
    });

    h.evaluate = null;
    expect(await gradeEndedRun({ sessionId: id })).toEqual({
      status: "skipped",
    });
    expect(h.judgeCalls).toBe(0);
  });

  it("a process that died after the claim: the claim itself says it did not finish", async () => {
    const id = await run("completed");
    await completeFocusSession({ sessionId: id, userId: USER });
    const reached = new Promise<void>((resolve) => {
      h.evaluate = () => {
        resolve();
        return new Promise<never>(() => {});
      };
    });
    void gradeEndedRun({ sessionId: id });
    await reached;
    expect(await claimOf(id)).toMatchObject({
      status: "not_graded",
      notJudged: ["pairs-only"],
      reason: "The grading started and did not finish.",
    });
  });

  it("the judge fails on one call of two: what was graded stands, the rest is named", async () => {
    const keys = Array.from({ length: 13 }, (_, i) => `c-${i + 1}`);
    const id = await run(
      "completed",
      POD,
      {},
      {
        criteria: keys.map(judgeCriterion),
      }
    );
    await completeFocusSession({ sessionId: id, userId: USER });
    h.judge = (asked) => (asked.includes("c-13") ? QUOTA_429() : ANSWER(asked));
    await gradeEndedRun({ sessionId: id });
    expect(await claimOf(id)).toMatchObject({
      status: "partly_graded",
      recorded: 12,
      notJudged: ["c-13"],
      reason: expect.stringContaining("The AI judge could not run"),
    });
  });
});

describe("a judge that cannot run", () => {
  it.each([
    ["a 5xx", () => new Response("bad gateway", { status: 502 })],
    [
      "a timeout",
      () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      },
    ],
  ])("%s does not use the run up", async (_name, fail) => {
    const id = await run("completed");
    await completeFocusSession({ sessionId: id, userId: USER });
    h.judge = fail;
    expect(await gradeEndedRun({ sessionId: id })).toMatchObject({
      status: "not_graded",
      retryable: true,
    });
    h.judge = ANSWER;
    expect(await gradeEndedRun({ sessionId: id })).toMatchObject({
      status: "graded",
    });
  });

  it("leaves the criterion not judged, never failed, and does not use the run up", async () => {
    h.judge = QUOTA_429;
    const id = await run("completed");
    await closeEndedRunSessions();
    await gradeEndedRun({ sessionId: id });
    expect(await claimOf(id)).toMatchObject({
      status: "not_graded",
      recorded: 0,
      notJudged: ["pairs-only"],
      reason: expect.stringContaining("out of AI credits"),
    });
    expect(await grades(id)).toEqual([]);
    expect(await statusOf(id)).toBe("closed");

    // Credits are back: the same run is graded, once.
    h.judge = ANSWER;
    expect(await gradeEndedRun({ sessionId: id })).toMatchObject({
      status: "graded",
    });
    const calls = h.judgeCalls;
    expect(await gradeEndedRun({ sessionId: id })).toEqual({
      status: "skipped",
    });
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
