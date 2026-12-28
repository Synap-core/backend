/**
 * Session evaluations — the ONE write door, the evaluation ladder, the retry
 * bound (no card after it), the check-gate resume, and what close does with both.
 *
 * Reachability, not shape: rows are read back from PGlite. `session_evaluations`
 * is created by the REAL migration file (0267), so the CHECK constraints and
 * defaults under test are the shipped ones.
 *
 * Real: `recordSessionEvaluation`, `evaluateSession`, `resumeCheckGateIfMet`,
 * `completeFocusSession`, the owed-slot doors (`updateExpectedOutputsLocked`,
 * `attestExpectedOutput`). Stubbed, and why: `checkPermissionOrPropose` (grants),
 * `executeCapability` + the IS judge (no sandbox / no IS in unit tests), the
 * close event's `emitSideEffects` / `logEvent` (captured, to assert the payload),
 * `expireSessionEphemerals` (own proposal sweep, not under test).
 */

import { pgliteWaitsDdl } from "../../../__tests__/pglite-ddl.js";
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  capability: null as unknown,
  capabilityArgs: [] as Array<Record<string, unknown>>,
  emitted: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, {
      schema: {
        focusSessions: actual.focusSessions as never,
        sessionEvaluations: actual.sessionEvaluations as never,
      },
    }),
  };
});

vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ granted: true }),
  };
});

vi.mock("../../capabilities/execute-capability.js", () => ({
  executeCapability: async (args: Record<string, unknown>) => {
    h.capabilityArgs.push(args);
    return h.capability;
  },
}));

vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // The session facts are OWED and delivered by the outbox (durable-events
  // E2, FULL): captured at the real door, in the shape their fan-out has.
  const { captureOwedFacts } = await import("../../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, (f) => {
      h.emitted.push(f);
    }),
    emitSideEffects: async (e: Record<string, unknown>) => {
      h.emitted.push(e);
    },
  };
});
// The tRPC mutation middleware's split-brain check reads a table this harness
// does not create; not under test.
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isPodReadOnly: async () => false };
});
// The list/get doors' lineage + participants projections open their own
// connection; stubbed so `focusSessions.list` / `.get` can be driven.
vi.mock("../parent-lineage.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    attachParentSessionIds: async (rows: Array<Record<string, unknown>>) =>
      rows.map((r) => ({ ...r, parentSessionId: null })),
    withParentSessionId: async (row: Record<string, unknown>) => ({
      ...row,
      parentSessionId: null,
    }),
  };
});
vi.mock("../participants.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    attachSessionParticipants: async (rows: Array<Record<string, unknown>>) =>
      rows.map((r) => ({ ...r, participants: [] })),
  };
});
vi.mock("../../../lib/event-helpers.js", () => ({
  logEvent: async () => undefined,
}));
vi.mock("../../proposals/expire-lapsed-proposals.js", () => ({
  expireSessionEphemerals: async () => 0,
}));
// The gated stage's subject-status write (its own suite covers the governed
// door): recorded, so a check gate's RESUME can be asserted to perform it.
const subjectWrites = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("../stage-subject-status.js", () => ({
  writeStageSubjectStatus: async (input: Record<string, unknown>) => {
    subjectWrites.push(input);
    return { status: "written", property: "post-status", value: "x" };
  },
  // A gate's pass (D2): the judged stage's `onApproved`, then the gated
  // stage's `subjectStatus` — recorded as the entered stage it writes.
  writeGatePassStatuses: async (input: Record<string, unknown>) => {
    subjectWrites.push({ ...input, toStage: input.gatedStage });
    return {
      entered: { status: "written", property: "post-status", value: "x" },
    };
  },
}));

// The session room's posts (the spent-criterion news): captured, so the news
// can be asserted without a messaging stack.
const roomPosts = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("../../messaging/post-message.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  postChannelMessage: async (p: Record<string, unknown>) => {
    roomPosts.push(p);
    return { messageId: "m-1", ackState: "acked" };
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  db as testDb,
  setSessionStatus,
  focusSessions,
  eventOutbox,
  lifecycleTransitionOutbox,
  playbooks,
  playbookRuns,
  proposals,
  channels,
  channelMembers,
  users,
  podMembers,
  projectMembers,
  workspaces,
  workspaceMembers,
  apiKeys,
  sessionRunners,
} from "@synap/database";
import {
  recordSessionEvaluation,
  attachSessionVerdicts,
  loadSessionEvaluation,
  declaredGradeWhy,
  isJudgeUnmeasured,
  CLIPPED_MATERIAL_EVIDENCE,
  MAX_CLIPPED_JUDGE_VERDICTS,
  MAX_NON_HUMAN_ATTEMPTS,
} from "../evaluations/record.js";
import {
  evaluateSession,
  gradeCriterionAsOwner,
} from "../evaluations/evaluate.js";
import { loadOpenRequiredWork } from "../close-not-done.js";
import { completeFocusSession } from "../complete-session.js";
import { FOCUS_SESSION_CLOSE_ACTION } from "../close-event.js";
import { updateFocusSession } from "../update-session.js";
import { focusSessionsRouter } from "../../../routers/focus-sessions.js";
import {
  signalFromOwedSlot,
  type OwedSlotSignalInput,
} from "../../signals/needs-you-union.js";
import { projectContinuationPacket } from "../continuation-packet.js";

const USER = "user-1";
const AGENT = "agent-1";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const CRITERIA = [
  {
    key: "typecheck",
    statement: "Typecheck passes",
    check: { kind: "evidence", evidenceKey: "tsc" },
  },
  {
    key: "lint",
    statement: "Lint is clean",
    required: false,
    check: { kind: "evidence", evidenceKey: "lint" },
  },
  {
    key: "smoke",
    statement: "Smoke check passes",
    check: { kind: "capability", capability: "smoke.run" },
  },
  { key: "signoff", statement: "Owner signs off", check: { kind: "human" } },
];

/** A card as the pod filed it on a spent criterion before decision 472bad3b. */
const OLD_CARD = {
  key: "check-typecheck",
  kind: "criterion",
  label: "Check: Typecheck passes",
  criterionKey: "typecheck",
  owner: "human",
  status: "pending",
  blockedReason: "decision",
  owedSince: "2026-12-23T00:00:00.000Z",
};
const setSlots = (id: string, slots: unknown[]) =>
  q(`update focus_sessions set expected_outputs = $2::jsonb where id = $1`, [
    id,
    JSON.stringify(slots),
  ]);

async function seed(
  opts: {
    criteria?: unknown[];
    status?: string;
    metadata?: Record<string, unknown>;
    report?: Record<string, unknown> | null;
    agentIds?: string[];
  } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, agent_ids, metadata, criteria, verification_report, created_at, updated_at, started_at)
     values ($1, $2, 'Ship the thing', $3, '[]'::jsonb, $4, $5::jsonb, $6::jsonb, $7::jsonb, now(), now(), now())`,
    [
      id,
      USER,
      opts.status ?? "active",
      opts.agentIds ?? [],
      JSON.stringify(opts.metadata ?? {}),
      JSON.stringify(opts.criteria ?? CRITERIA),
      opts.report === undefined ? null : JSON.stringify(opts.report),
    ]
  );
  return id;
}

/**
 * Pause `id` the way a check gate does: its hold is `check:<stageKey>` (W6:
 * the gate releases only a session its own hold still holds).
 */
async function holdOnCheckGate(id: string, stageKey: string): Promise<void> {
  await setSessionStatus(testDb as never, {
    sessionId: id,
    from: "active",
    to: "paused",
    actor: { kind: "system", userId: USER },
    hold: { on: "thing", ref: `check:${stageKey}`, reason: "held by check" },
  });
}

const rowsFor = (sessionId: string) =>
  q<{
    criterion_key: string;
    verdict: string;
    evaluator_kind: string;
    attempt: number;
  }>(
    `select criterion_key, verdict, evaluator_kind, attempt from session_evaluations where session_id = $1 order by created_at`,
    [sessionId]
  ).then((r) => r.rows);

const sessionRow = (id: string) =>
  q<{
    status: string;
    metadata: Record<string, unknown>;
    expected_outputs: Array<Record<string, unknown>>;
    verification_report: Record<string, unknown> | null;
  }>(
    `select status, metadata, expected_outputs, verification_report from focus_sessions where id = $1`,
    [id]
  ).then((r) => r.rows[0]!);

describe("session evaluations", () => {
  beforeAll(async () => {
    // channels … workspace_members: the session read predicate's roster branch
    // and its workspace floor (decision C).
    for (const t of [
      focusSessions,
      eventOutbox,
      lifecycleTransitionOutbox,
      // A session's end fences its worker runs (0510, `fenceSessionRuns`).
      sessionRunners,
      playbooks,
      playbookRuns,
      proposals,
      channels,
      channelMembers,
      users,
      podMembers,
      projectMembers,
      workspaces,
      workspaceMembers,
      apiKeys,
    ]) {
      await h.client!.exec(ddlFor(t as unknown as PgTable));
    }
    // A question's slot write binds its Wait (A6): `waits` and `events`.
    await h.client!.exec(pgliteWaitsDdl());
    await h.client!.exec(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../../../database/migrations/0267_session_criteria_and_evaluations.sql"
        ),
        "utf8"
      )
    );
    await h.client!.exec(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../../../database/migrations/0571_session_evaluations_criterion.sql"
        ),
        "utf8"
      )
    );
  }, 120_000);

  afterAll(async () => {
    await h.client?.close();
  });

  beforeEach(() => {
    h.capability = null;
    h.capabilityArgs.length = 0;
    h.emitted.length = 0;
  });

  it("evidence: a posted result records a row; an absent one records NOTHING", async () => {
    const id = await seed();
    const out = await evaluateSession({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      evidence: { tsc: { passed: true, detail: "0 errors" } },
      kinds: ["evidence"],
    });
    expect(out.status).toBe("evaluated");
    const rows = await rowsFor(id);
    expect(rows).toEqual([
      {
        criterion_key: "typecheck",
        verdict: "pass",
        evaluator_kind: "evidence",
        attempt: 1,
      },
    ]);
    if (out.status !== "evaluated") return;
    expect(out.results.find((r) => r.key === "lint")).toMatchObject({
      status: "skipped",
    });
  });

  it("capability: an execution ERROR is unmeasured, never fail", async () => {
    const id = await seed();
    h.capability = { kind: "error", message: "sandbox crashed" };
    await evaluateSession({
      sessionId: id,
      userId: USER,
      kinds: ["capability"],
    });
    const rows = await rowsFor(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      criterion_key: "smoke",
      verdict: "unmeasured",
    });
  });

  it("capability: a run's boolean `passed` is the verdict", async () => {
    const id = await seed();
    h.capability = {
      kind: "run",
      skillId: "s",
      result: { passed: false },
      ackState: "acked",
    };
    await evaluateSession({
      sessionId: id,
      userId: USER,
      kinds: ["capability"],
    });
    expect((await rowsFor(id))[0]).toMatchObject({ verdict: "fail" });
  });

  // P8 (pathways): a KPI the pod measures. The criterion's `check.params`
  // reach the verb, the evaluator's own keys win, and the measure's numbers
  // are the grade's evidence.
  it("capability: check.params reach the verb and a measure's detail is recorded as evidence", async () => {
    const measure = {
      op: "entities.list",
      params: { profileSlug: "meeting" },
      threshold: 10,
      comparator: "gte",
    };
    const id = await seed({
      criteria: [
        {
          key: "ten-meetings",
          statement: "Ten meetings are logged",
          check: {
            kind: "capability",
            capability: "measure.check",
            // A stored bag that tries to aim the verb at another session.
            params: { ...measure, sessionId: "not-this-one" },
          },
        },
      ],
    });
    h.capability = {
      kind: "run",
      skillId: "s",
      result: {
        passed: false,
        detail: {
          value: 7,
          threshold: 10,
          comparator: "gte",
          op: "entities.list",
        },
      },
      ackState: "acked",
    };
    await evaluateSession({
      sessionId: id,
      userId: USER,
      kinds: ["capability"],
    });
    expect(h.capabilityArgs).toHaveLength(1);
    expect(h.capabilityArgs[0]).toMatchObject({
      verbId: "measure.check",
      userId: USER,
      parameters: { ...measure, sessionId: id, criterionKey: "ten-meetings" },
    });
    const graded = await q<{
      verdict: string;
      rationale: string | null;
      evidence: Record<string, unknown>;
    }>(
      `select verdict, rationale, evidence from session_evaluations where session_id = $1`,
      [id]
    ).then((r) => r.rows);
    expect(graded).toEqual([
      {
        verdict: "fail",
        rationale: "entities.list counted 7; the bar is at least 10.",
        evidence: {
          detail: "entities.list counted 7; the bar is at least 10.",
          result: {
            value: 7,
            threshold: 10,
            comparator: "gte",
            op: "entities.list",
          },
        },
      },
    ]);
  });

  it("retry bound: a 3rd non-human attempt is refused; the 2nd failure of a REQUIRED criterion is spent", async () => {
    const id = await seed();
    for (let i = 0; i < MAX_NON_HUMAN_ATTEMPTS; i++) {
      const r = await recordSessionEvaluation({
        sessionId: id,
        userId: USER,
        agentUserId: AGENT,
        criterionKey: "typecheck",
        verdict: "fail",
        evaluatorKind: "evidence",
      });
      expect(r.status).toBe("recorded");
      if (r.status === "recorded")
        expect(r.exhausted).toBe(i === MAX_NON_HUMAN_ATTEMPTS - 1);
    }
    const third = await recordSessionEvaluation({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      criterionKey: "typecheck",
      verdict: "pass",
      evaluatorKind: "evidence",
    });
    expect(third.status).toBe("attempts_exhausted");
    expect(await rowsFor(id)).toHaveLength(2);
  });

  it("a grade slot carries its criterion KEY, out through the doors a UI calls", async () => {
    // WHY A KEY AND NOT THE LABEL: the slot's label is prose
    // (`Check: <statement>`, clipped at 120), so a surface that wanted to open
    // the scorecard on the right criterion could only match that string back —
    // forking this file's label format into every UI and breaking the moment a
    // statement is reworded. Read off the tRPC door: the value must ARRIVE.
    const id = await seed();
    // A grade addressed to the person names the output it checks.
    await setSlots(id, [
      { key: "code", kind: "code", label: "Code", status: "done" },
      { ...OLD_CARD, outputKey: "code" },
    ]);

    const caller = focusSessionsRouter.createCaller({
      authenticated: true,
      userId: USER,
    } as never);
    const owed = await caller.owed({ limit: 50 });
    const slot = owed.find((o) => o.sessionId === id);
    expect(slot).toBeDefined();
    expect(slot!.kind).toBe("criterion");
    expect(slot!.criterionKey).toBe("typecheck");

    // …and onward onto the needs-you signal, beside `slotKind` — the two
    // travel together: one says this row takes the GRADE verb, the other says
    // which criterion it grades.
    const signal = signalFromOwedSlot(slot as unknown as OwedSlotSignalInput);
    expect(signal.slotKind).toBe("criterion");
    expect(signal.criterionKey).toBe("typecheck");

    // …and through the continuation packet's owed slots, the third door.
    const packet = await projectContinuationPacket(
      {
        id,
        goal: "Ship the thing",
        status: "active",
        workspaceId: null,
        projectId: null,
        expectedOutputs: (await sessionRow(id)).expected_outputs,
      } as never,
      { userId: USER }
    );
    const packetSlot = packet.userMustDecide.owedSlots;
    expect(packetSlot.status).toBe("ok");
    if (packetSlot.status !== "ok") return;
    expect(packetSlot.items[0]!.criterionKey).toBe("typecheck");
  });

  it("an ORDINARY owed slot carries no criterion key — absence is not an error", async () => {
    // Back-compat is the same shape as "never applied": a slot filed before
    // this field existed, and every non-criterion slot, carries nothing. A
    // consumer must read that as "no criterion to highlight".
    const id = await seed();
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        id,
        JSON.stringify([
          {
            kind: "doc",
            label: "The dossier",
            owner: "human",
            status: "pending",
            owedSince: new Date().toISOString(),
          },
        ]),
      ]
    );
    const caller = focusSessionsRouter.createCaller({
      authenticated: true,
      userId: USER,
    } as never);
    const owed = await caller.owed({ limit: 50 });
    const slot = owed.find((o) => o.sessionId === id)!;
    expect(slot).toBeDefined();
    expect("criterionKey" in slot).toBe(false);
    expect("criterionKey" in signalFromOwedSlot(slot as never)).toBe(false);
  });

  it("a very long criterion statement is CLIPPED so the sentence still fits `why`", () => {
    const why = declaredGradeWhy({
      key: "long",
      statement: "x".repeat(900),
      check: { kind: "human" },
    });
    expect(why.length).toBeLessThanOrEqual(500);
    expect(why).toContain("…");
    // It is still the STATEMENT that was clipped, not the instruction.
    expect(why).toContain("pass or fail.");
  });

  it("472bad3b: a check failed twice stays the agent's through evaluate_session — news in the room, no person slot, no notification", async () => {
    // `evaluate_session` used to file a "Check: …" slot in the founder's Needs
    // you here: 40 of them stood open on 25 Dec 2026.
    const id = await seed();
    await q(`update focus_sessions set channel_id = $2 where id = $1`, [
      id,
      randomUUID(),
    ]);
    roomPosts.length = 0;
    h.capability = {
      kind: "run",
      skillId: "s",
      result: { passed: true },
      ackState: "acked",
    };
    // Exactly what the `evaluate_session` doors call: no stage, no kinds.
    const evaluate = () =>
      evaluateSession({
        sessionId: id,
        userId: USER,
        agentUserId: AGENT,
        evidence: { tsc: { passed: false } },
      });
    await evaluate();
    const last = await evaluate();
    expect(last.status).toBe("evaluated");
    if (last.status !== "evaluated") return;
    // The agent reads whose move it is in the reply.
    expect(last.results.find((r) => r.key === "typecheck")).toMatchObject({
      verdict: "fail",
      reason: expect.stringContaining("the person is not asked"),
    });
    expect(last.evaluations).toContainEqual(
      expect.objectContaining({ criterionKey: "typecheck", verdict: "fail" })
    );
    // What the owner's grade control reads.
    const read = () =>
      loadSessionEvaluation({
        id,
        userId: USER,
        criteria: CRITERIA as never,
      });
    expect((await read()).spent).toEqual(["typecheck"]);
    // Still the agent's work: nothing owed by the person.
    expect((await sessionRow(id)).expected_outputs).toHaveLength(0);
    // …and the room says so, as the pod, once (on the spending attempt).
    const news = roomPosts.filter((p) =>
      String(p.content).includes('"Typecheck passes" is still not passing')
    );
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({ role: "system", userId: USER });
    // Evaluating again, spent: still nothing for the person.
    await evaluate();
    expect((await sessionRow(id)).expected_outputs).toHaveLength(0);
  });

  it("472bad3b: a card filed before the change leaves the owed list with nothing written, and its criterion stays unmet", async () => {
    const id = await seed();
    for (let i = 0; i < MAX_NON_HUMAN_ATTEMPTS; i++) {
      await recordSessionEvaluation({
        sessionId: id,
        userId: USER,
        agentUserId: AGENT,
        criterionKey: "typecheck",
        verdict: "fail",
        evaluatorKind: "evidence",
      });
    }
    const caller = focusSessionsRouter.createCaller({
      authenticated: true,
      userId: USER,
    } as never);
    const owedHere = async () =>
      (await caller.owed({ limit: 50 })).filter((o) => o.sessionId === id);
    // Control: the same card, asked by an agent, IS listed.
    await setSlots(id, [{ ...OLD_CARD, askedBy: AGENT }]);
    expect(await owedHere()).toHaveLength(1);

    await setSlots(id, [OLD_CARD]);
    expect(await owedHere()).toEqual([]);
    expect((await sessionRow(id)).expected_outputs).toEqual([OLD_CARD]);
    const open = await loadOpenRequiredWork({
      id,
      userId: USER,
      criteria: CRITERIA as never,
      expectedOutputs: [OLD_CARD] as never,
    });
    expect(open.criteria).toContainEqual(
      expect.objectContaining({ key: "typecheck", checksSpent: true })
    );
    expect(open.owedByPerson).toEqual([]);
  });
  it("a human grade is final: it discharges the old card and later non-human rows are refused", async () => {
    const id = await seed();
    for (let i = 0; i < 2; i++) {
      await recordSessionEvaluation({
        sessionId: id,
        userId: USER,
        criterionKey: "typecheck",
        verdict: "fail",
        evaluatorKind: "evidence",
      });
    }
    await setSlots(id, [OLD_CARD]);
    const human = await recordSessionEvaluation({
      sessionId: id,
      userId: USER,
      criterionKey: "typecheck",
      verdict: "pass",
      evaluatorKind: "human",
    });
    expect(human.status).toBe("recorded");
    const slot = (await sessionRow(id)).expected_outputs[0]!;
    expect(slot).toMatchObject({ status: "done", attestedBy: USER });

    const judge = await recordSessionEvaluation({
      sessionId: id,
      userId: USER,
      criterionKey: "signoff",
      verdict: "pass",
      evaluatorKind: "human",
      agentUserId: AGENT,
    });
    expect(judge.status).toBe("refused");
  });

  describe("the owner grades AGAIN (founder, 28 Dec 2026)", () => {
    /** A spent check, its run held at the check gate that reads it. */
    async function heldOnSpent(): Promise<string> {
      const id = await seed({
        criteria: [{ ...CRITERIA[0], stageKey: "build" }],
        metadata: {
          checkGate: {
            stageKey: "ship",
            fromStage: "build",
            failing: ["typecheck"],
          },
        },
      });
      await q(
        `update focus_sessions set current_stage = 'ship' where id = $1`,
        [id]
      );
      await holdOnCheckGate(id, "ship");
      for (let i = 0; i < MAX_NON_HUMAN_ATTEMPTS; i++) {
        await recordSessionEvaluation({
          sessionId: id,
          userId: USER,
          criterionKey: "typecheck",
          verdict: "fail",
          evaluatorKind: "evidence",
        });
      }
      return id;
    }
    const byOwner = (id: string, verdict: "pass" | "fail") =>
      gradeCriterionAsOwner({
        sessionId: id,
        userId: USER,
        criterionKey: "typecheck",
        verdict,
      });
    /** The criterion as each session read says it now. */
    async function readEverywhere(id: string) {
      const session = {
        id,
        userId: USER,
        criteria: [{ ...CRITERIA[0], stageKey: "build" }] as never,
      };
      const { summary, spent } = await loadSessionEvaluation(session);
      const [listed] = await attachSessionVerdicts([session]);
      const open = await loadOpenRequiredWork({
        ...session,
        expectedOutputs: [] as never,
      });
      return {
        packet: summary.evaluations.map((e) => [e.evaluatorKind, e.verdict]),
        verdict: summary.verdict.state,
        list: listed!.verdict?.state,
        spent,
        heldByPerson: open.owedByPerson.length + open.criteria.length > 0,
      };
    }

    it("Fail to Pass: the new grade wins in every read, the old one is kept, and the check gate lets go", async () => {
      const id = await heldOnSpent();
      const first = await byOwner(id, "fail");
      expect(first).toMatchObject({
        out: { status: "recorded" },
        resumed: false,
      });
      expect((await sessionRow(id)).status).toBe("paused");
      expect(await readEverywhere(id)).toMatchObject({
        packet: [["human", "fail"]],
        verdict: "failing",
        list: "failing",
      });

      subjectWrites.length = 0;
      const second = await byOwner(id, "pass");
      expect(second).toMatchObject({
        out: { status: "recorded" },
        resumed: true,
      });
      const row = await sessionRow(id);
      expect(row.status).toBe("active");
      expect(row.metadata).not.toHaveProperty("checkGate");
      // What a first Pass owes: the gated stage's status is written.
      expect(subjectWrites).toEqual([
        expect.objectContaining({ toStage: "ship" }),
      ]);
      expect(await readEverywhere(id)).toEqual({
        packet: [["human", "pass"]],
        verdict: "passing",
        list: "passing",
        spent: [],
        heldByPerson: false,
      });
      // History: both of the person's grades, and the checks before them.
      expect(
        (await rowsFor(id)).map((r) => [r.evaluator_kind, r.verdict])
      ).toEqual([
        ["evidence", "fail"],
        ["evidence", "fail"],
        ["human", "fail"],
        ["human", "pass"],
      ]);
    });

    it("Pass to Fail: the verdict falls, and work that moved on stays where it is", async () => {
      const id = await heldOnSpent();
      await byOwner(id, "pass");
      expect((await sessionRow(id)).status).toBe("active");
      expect(await byOwner(id, "fail")).toMatchObject({ resumed: false });
      expect(await readEverywhere(id)).toMatchObject({
        packet: [["human", "fail"]],
        verdict: "failing",
        list: "failing",
      });
      const row = await sessionRow(id);
      expect(row.status).toBe("active");
      expect(row.metadata).not.toHaveProperty("checkGate");
      const { rows } = await q<{ current_stage: string }>(
        `select current_stage from focus_sessions where id = $1`,
        [id]
      );
      expect(rows[0]!.current_stage).toBe("ship");
    });

    it("nobody else changes it: another person, an agent as the person, or any machine check", async () => {
      const id = await heldOnSpent();
      await byOwner(id, "fail");
      const pass = {
        sessionId: id,
        userId: USER,
        criterionKey: "typecheck",
        verdict: "pass" as const,
      };
      const stranger = await gradeCriterionAsOwner({
        ...pass,
        userId: "user-2",
      });
      expect(stranger.out.status).toBe("not_found");
      expect(
        await recordSessionEvaluation({
          ...pass,
          evaluatorKind: "human",
          agentUserId: AGENT,
        })
      ).toMatchObject({ status: "refused" });
      for (const evaluatorKind of ["evidence", "capability", "judge"] as const)
        expect(
          await recordSessionEvaluation({
            ...pass,
            evaluatorKind,
            evaluatorId: "model-z",
          })
        ).toMatchObject({
          status: "refused",
          reason: expect.stringContaining("graded by a person"),
        });
      expect(await rowsFor(id)).toHaveLength(MAX_NON_HUMAN_ATTEMPTS + 1);
      expect((await sessionRow(id)).status).toBe("paused");
    });
  });

  it("a judge verdict from the agent that worked the session is refused", async () => {
    const judgeCriteria = [
      { key: "docs", statement: "Docs updated", check: { kind: "judge" } },
    ];
    const id = await seed({
      criteria: judgeCriteria,
      agentIds: ["worker-agent"],
      metadata: { modelId: "worker-model" },
    });
    for (const evaluatorId of ["worker-agent", "worker-model", AGENT]) {
      const r = await recordSessionEvaluation({
        sessionId: id,
        userId: USER,
        agentUserId: AGENT,
        criterionKey: "docs",
        verdict: "pass",
        evaluatorKind: "judge",
        evaluatorId,
      });
      expect(r.status).toBe("refused");
    }
    const ok = await recordSessionEvaluation({
      sessionId: id,
      userId: USER,
      agentUserId: AGENT,
      criterionKey: "docs",
      verdict: "pass",
      evaluatorKind: "judge",
      evaluatorId: "other-model",
    });
    expect(ok.status).toBe("recorded");
  });

  /**
   * Finding d294ec18 (A3): a judge `unmeasured` over CLIPPED material (the
   * judge saw only part of the work) spent one of the two attempts, so two of
   * them handed the criterion to the person with no real check made. It now
   * spends none: it has its own bound (MAX_CLIPPED_JUDGE_VERDICTS), so a
   * criterion whose work never fits is not re-judged forever.
   * The judge rung's marking is pinned in `judge-material.test.ts`.
   */
  describe("a judge unmeasured spends no attempt", () => {
    const DOCS = [
      { key: "docs", statement: "Docs updated", check: { kind: "judge" } },
    ];
    const judgeRow = (
      id: string,
      verdict: "fail" | "unmeasured",
      clipped: boolean
    ) =>
      recordSessionEvaluation({
        sessionId: id,
        userId: USER,
        agentUserId: AGENT,
        criterionKey: "docs",
        verdict,
        evaluatorKind: "judge",
        evaluatorId: "judge-model",
        ...(clipped ? { evidence: { ...CLIPPED_MATERIAL_EVIDENCE } } : {}),
      });
    const session = (id: string) =>
      q<{ criteria: unknown; expected_outputs: unknown[] }>(
        `select criteria, expected_outputs from focus_sessions where id = $1`,
        [id]
      ).then((r) => ({
        id,
        userId: USER,
        criteria: r.rows[0]!.criteria as never,
        expectedOutputs: r.rows[0]!.expected_outputs as never,
      }));

    it("a clipped unmeasured, then a real fail: NOT spent, still the agent's move (the close door says so too)", async () => {
      const id = await seed({ criteria: DOCS });
      const first = await judgeRow(id, "unmeasured", true);
      expect(first).toMatchObject({ status: "recorded", exhausted: false });
      const second = await judgeRow(id, "fail", false);
      // Before: two non-human rows = spent, and evaluate_session asked the person.
      expect(second).toMatchObject({ status: "recorded", exhausted: false });
      const open = await loadOpenRequiredWork(await session(id));
      expect(open.criteria.map((c) => c.key)).toEqual(["docs"]);
      expect(open.waiting.criteria).toEqual([]);
      // The next real check is the last one.
      const third = await judgeRow(id, "fail", false);
      expect(third).toMatchObject({
        status: "recorded",
        exhausted: true,
        exhaustedBy: "attempts",
      });
    });

    it("TWO clipped unmeasured verdicts spend it: never re-judged, and the agent's to close with a reason", async () => {
      expect(MAX_CLIPPED_JUDGE_VERDICTS).toBe(2);
      const id = await seed({ criteria: DOCS });
      expect(await judgeRow(id, "unmeasured", true)).toMatchObject({
        exhausted: false,
      });
      expect(await judgeRow(id, "unmeasured", true)).toMatchObject({
        status: "recorded",
        exhausted: true,
        exhaustedBy: "clipped",
      });
      // Bounded: a third judge row is refused, so it is never re-judged forever.
      expect(await judgeRow(id, "unmeasured", true)).toMatchObject({
        status: "attempts_exhausted",
        attempts: 2,
      });
      const open = await loadOpenRequiredWork(await session(id));
      expect(open.criteria).toEqual([
        expect.objectContaining({ key: "docs", checksSpent: true }),
      ]);
      expect(open.waiting.criteria).toEqual([]);
    });

    it("an unmeasured over WHOLE material spends no attempt either: the proof was not in it", async () => {
      const id = await seed({ criteria: DOCS });
      expect(await judgeRow(id, "unmeasured", false)).toMatchObject({
        exhausted: false,
      });
      // One real failure is still the first one: the agent keeps its last try.
      expect(await judgeRow(id, "fail", false)).toMatchObject({
        status: "recorded",
        exhausted: false,
      });
      // Bounded on its own count, and never told as a failed check.
      expect(await judgeRow(id, "unmeasured", false)).toMatchObject({
        exhausted: true,
        exhaustedBy: "clipped",
      });
    });

    it("only a JUDGE row can carry the exemption: posted evidence cannot claim it", () => {
      const marked = { evidence: { ...CLIPPED_MATERIAL_EVIDENCE } };
      expect(
        isJudgeUnmeasured({
          ...marked,
          evaluatorKind: "judge",
          verdict: "unmeasured",
        })
      ).toBe(true);
      expect(
        isJudgeUnmeasured({
          ...marked,
          evaluatorKind: "evidence",
          verdict: "unmeasured",
        })
      ).toBe(false);
      expect(
        isJudgeUnmeasured({
          ...marked,
          evaluatorKind: "judge",
          verdict: "fail",
        })
      ).toBe(false);
    });
  });

  it("check gate: a passing evaluation resumes a check-paused session and clears the record", async () => {
    const staged = [{ ...CRITERIA[0], stageKey: "build" }];
    const id = await seed({
      criteria: staged,
      metadata: {
        checkGate: {
          stageKey: "ship",
          fromStage: "build",
          failing: ["typecheck"],
        },
        keep: 1,
      },
    });
    await holdOnCheckGate(id, "ship");
    const out = await evaluateSession({
      sessionId: id,
      userId: USER,
      evidence: { tsc: { passed: true } },
    });
    expect(out.status === "evaluated" && out.resumed).toBe(true);
    const row = await sessionRow(id);
    expect(row.status).toBe("active");
    expect(row.metadata).toEqual({ keep: 1 });
  });

  it("check gate: the RESUME writes the gated stage's subject status (the gate passed) — only while the run stands on it", async () => {
    const staged = [{ ...CRITERIA[0], stageKey: "build" }];
    const gate = {
      stageKey: "ship",
      fromStage: "build",
      failing: ["typecheck"],
    };
    const onShip = await seed({
      criteria: staged,
      metadata: { checkGate: gate },
    });
    await holdOnCheckGate(onShip, "ship");
    await q(`update focus_sessions set current_stage = 'ship' where id = $1`, [
      onShip,
    ]);
    const movedOn = await seed({
      criteria: staged,
      metadata: { checkGate: gate },
    });
    await holdOnCheckGate(movedOn, "ship");
    await q(`update focus_sessions set current_stage = 'later' where id = $1`, [
      movedOn,
    ]);
    subjectWrites.length = 0;
    for (const sessionId of [onShip, movedOn]) {
      await evaluateSession({
        sessionId,
        userId: USER,
        evidence: { tsc: { passed: true } },
      });
    }
    expect(subjectWrites).toEqual([
      expect.objectContaining({ toStage: "ship", userId: USER }),
    ]);
    expect((subjectWrites[0]!.session as { id: string }).id).toBe(onShip);
  });

  it("a session paused WITHOUT a check-gate record is never resumed by an evaluation", async () => {
    const id = await seed({ criteria: [CRITERIA[0]], status: "paused" });
    await evaluateSession({
      sessionId: id,
      userId: USER,
      evidence: { tsc: { passed: true } },
    });
    expect((await sessionRow(id)).status).toBe("paused");
  });

  it("close MERGES the report (CLI codeQuality survives a summary close) and the event carries the verdict", async () => {
    const id = await seed({ report: { codeQuality: { lint: 0 } } });
    await recordSessionEvaluation({
      sessionId: id,
      userId: USER,
      criterionKey: "typecheck",
      verdict: "pass",
      evaluatorKind: "evidence",
    });
    const result = await completeFocusSession({
      sessionId: id,
      userId: USER,
      summary: "Done",
    });
    expect((await sessionRow(id)).verification_report).toEqual({
      codeQuality: { lint: 0 },
      summary: "Done",
    });
    // 3 required criteria (typecheck passed; smoke + signoff unmeasured).
    expect(result!.verdict).toMatchObject({
      total: 4,
      passed: 1,
      requiredUnmet: 2,
      state: "incomplete",
    });
    expect(
      result!.warnings.some((w) => w.includes("2 required criteria not met"))
    ).toBe(true);
    const closed = h.emitted.find(
      (e) => e.action === FOCUS_SESSION_CLOSE_ACTION
    );
    expect(closed).toBeDefined();
    expect((closed?.data as Record<string, unknown>).verdict).toEqual(
      result!.verdict
    );
  });

  it("close with an explicit null report still CLEARS it", async () => {
    const id = await seed({ report: { codeQuality: { lint: 0 } } });
    await completeFocusSession({
      sessionId: id,
      userId: USER,
      verificationReport: null,
    });
    expect((await sessionRow(id)).verification_report).toBeNull();
  });

  describe("title provenance (metadata.titleSource) — merged, never replacing metadata", () => {
    const trpc = () =>
      focusSessionsRouter.createCaller({
        authenticated: true,
        userId: USER,
      } as never);

    it('a human rename (tRPC) stamps "human" and keeps sibling metadata', async () => {
      const id = await seed({
        metadata: { keep: 1, titleSource: "generated" },
      });
      await trpc().update({ id, title: "My name for it" });
      expect((await sessionRow(id)).metadata).toEqual({
        keep: 1,
        titleSource: "human",
      });
    });

    it('clearing the title hands it back to the titler ("derived")', async () => {
      const id = await seed({ metadata: { titleSource: "human" } });
      await trpc().update({ id, title: null });
      expect((await sessionRow(id)).metadata).toEqual({
        titleSource: "derived",
      });
    });

    it('an agent rename (update-session) stamps "agent"', async () => {
      const id = await seed({ metadata: { keep: 2 } });
      const r = await updateFocusSession({
        sessionId: id,
        userId: USER,
        agentUserId: AGENT,
        title: "Agent name",
      });
      expect(r.status).toBe("updated");
      expect((await sessionRow(id)).metadata).toEqual({
        keep: 2,
        titleSource: "agent",
      });
    });
  });

  describe("list rows carry the verdict", () => {
    it("batched: verdict on rows WITH criteria, absent on rows without", async () => {
      const graded = await seed();
      const bare = await seed({ criteria: [] });
      await recordSessionEvaluation({
        sessionId: graded,
        userId: USER,
        criterionKey: "typecheck",
        verdict: "fail",
        evaluatorKind: "evidence",
      });
      const rows = await attachSessionVerdicts([
        { id: graded, userId: USER, criteria: CRITERIA },
        { id: bare, userId: USER, criteria: [] },
      ]);
      expect(rows[0]!.verdict).toMatchObject({
        total: 4,
        failed: 1,
        state: "failing",
      });
      expect("verdict" in rows[1]!).toBe(false);
    });

    it("focusSessions.list returns the verdict on the row (the door, not just the helper)", async () => {
      const id = await seed();
      await recordSessionEvaluation({
        sessionId: id,
        userId: USER,
        criterionKey: "typecheck",
        verdict: "pass",
        evaluatorKind: "evidence",
      });
      const caller = focusSessionsRouter.createCaller({
        authenticated: true,
        userId: USER,
      } as never);
      const out = (await caller.list({})) as unknown;
      const items = (
        Array.isArray(out)
          ? out
          : ((out as { items?: unknown[]; sessions?: unknown[] }).items ??
            (out as { sessions?: unknown[] }).sessions ??
            [])
      ) as Array<{ id: string; verdict?: { passed: number } }>;
      const row = items.find((r) => r.id === id);
      expect(row?.verdict?.passed).toBe(1);
    });

    it("focusSessions.get carries `recall` — the stored item ARRIVES, and a failure reads as failed", async () => {
      const item = {
        entityId: "e-1",
        title: "Strobe",
        kind: "track",
        score: 0.5,
        reason: "r",
        recalledAt: "2026-10-08T20:00:00.000Z",
      };
      const ok = await seed({
        metadata: { recalled: [item], recalledAt: "2026-10-08T20:00:00.000Z" },
      });
      const failed = await seed({
        metadata: {
          recalled: [],
          recalledAt: "2026-10-08T20:00:00.000Z",
          recallError: { message: "down" },
        },
      });
      const caller = focusSessionsRouter.createCaller({
        authenticated: true,
        userId: USER,
      } as never);
      const a = (await caller.get({ id: ok })) as unknown as {
        recall: unknown;
      };
      expect(a.recall).toEqual({
        status: "ok",
        recalled: [item],
        recalledAt: "2026-10-08T20:00:00.000Z",
      });
      const b = (await caller.get({ id: failed })) as unknown as {
        recall: { status: string };
      };
      expect(b.recall.status).toBe("failed");
    });

    it("focusSessions.close returns the verdict AND the warnings (the door, not just the service)", async () => {
      const id = await seed();
      await recordSessionEvaluation({
        sessionId: id,
        userId: USER,
        criterionKey: "typecheck",
        verdict: "fail",
        evaluatorKind: "evidence",
      });
      const caller = focusSessionsRouter.createCaller({
        authenticated: true,
        userId: USER,
      } as never);
      const out = (await caller.close({ id })) as unknown as {
        status: string;
        verdict?: { requiredUnmet: number; state: string };
        warnings?: string[];
      };
      expect(out.status).toBe("closed");
      // The close's own grade — the browser had to re-derive this from the
      // PRE-close scorecard because this door returned the bare row.
      expect(out.verdict).toMatchObject({ state: "failing" });
      expect(out.verdict!.requiredUnmet).toBeGreaterThan(0);
      expect(out.warnings?.some((w) => w.includes("not met"))).toBe(true);
    });
  });
});
