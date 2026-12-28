/**
 * Advancing INTO a gated stage pauses the session and files the gate.
 *
 * What is pinned here:
 *   • an UNGATED stage costs nothing and files nothing (the overwhelmingly
 *     common path — a regression here would file a proposal on every advance),
 *   • a gated stage pauses the session AND files exactly one proposal carrying
 *     the session, the run and the stage key,
 *   • the pause is guarded on `status = "active"`, and `paused` in the result
 *     reports what the UPDATE returned rather than that the code reached the
 *     end — a session already closed must not be reported as paused,
 *   • the RUN's frozen definition wins over the live playbook row. A playbook
 *     edited mid-run must not add or remove a gate under a run that never
 *     agreed to it.
 *
 * The api suite has no live Postgres, so `db` is stubbed and the service runs
 * for real against it — the UPDATE payload and the proposal input, the things
 * under test, are real.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

/** Every `db.update(...).set(...)` payload. */
const updates: Array<Record<string, unknown>> = [];
/** Rows the focus-session UPDATE's `.returning()` reports (empty = not active). */
let updateReturns: Array<Record<string, unknown>> = [];
/** The running `playbook_runs` row, if any. */
let runRow: Record<string, unknown> | undefined;
/** The live `playbooks` row's stages. */
let playbookStages: unknown[] = [];
/** Every `createEventBackedProposal` call. */
const proposalCalls: Array<Record<string, unknown>> = [];

vi.mock("@synap/database", async (importOriginal) => {
  // PARTIAL mock on purpose: a total replacement silently kills every other
  // export the module under test imports the moment a new one is added, with
  // typecheck still green.
  const actual = await importOriginal<typeof import("@synap/database")>();
  let selectingRuns = true;
  return {
    ...actual,
    // The one session status write: records the status it writes beside the
    // caller's other columns, and its compare-and-set (`from`).
    setSessionStatus: async (
      _db: unknown,
      input: { from: unknown; to: string; set?: Record<string, unknown> }
    ) => {
      updates.push({ ...input.set, status: input.to, from: input.from });
      return { rows: updateReturns, transitions: [] };
    },
    db: {
      select: (cols: Record<string, unknown>) => {
        selectingRuns = "definitionSnapshot" in cols;
        return {
          from: () => ({
            where: () => ({
              orderBy: () => ({
                limit: async () => (runRow ? [runRow] : []),
              }),
              limit: async () =>
                selectingRuns
                  ? runRow
                    ? [runRow]
                    : []
                  : [{ stages: playbookStages }],
            }),
          }),
        };
      },
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: () => ({
            returning: async () => {
              updates.push(values);
              return updateReturns;
            },
          }),
        }),
      }),
    },
  };
});

vi.mock("../../utils/event-backed-proposal.js", () => ({
  createEventBackedProposal: async (input: Record<string, unknown>) => {
    proposalCalls.push(input);
    return {
      proposal: { id: "prop-1", status: "pending" },
      requestedEvent: null,
    };
  },
}));

/** What the mocked `evaluateSession` returns, and every call it received. */
let evaluation: Record<string, unknown> = {};
const evaluateCalls: Array<Record<string, unknown>> = [];
// What a stage reopens is proven on PGlite (stage-on-approved.pglite.test.ts).
vi.mock("../focus-sessions/stage-subject-status.js", () => ({
  stageReopensSubject: async ({ stage }: { stage: string }) => ({
    from: "paid",
    to: stage,
    label: `Paid → ${stage}`,
  }),
}));
vi.mock("../focus-sessions/evaluations/evaluate.js", () => ({
  evaluateSession: async (input: Record<string, unknown>) => {
    evaluateCalls.push(input);
    return evaluation;
  },
}));

import {
  applyStageGateOnAdvance,
  checkGateFailing,
  checkGateHold,
  checkGatePause,
  findStage,
  CHECK_GATE_UNEVALUATED,
  JUDGE_RETRY_AFTER_MS,
} from "./stage-gate.js";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const PLAYBOOK_ID = "22222222-3333-4444-8555-666666666666";
const RUN_ID = "33333333-4444-4555-8666-777777777777";

const GATED = {
  key: "review",
  name: "Review",
  category: "started",
  goal: "Get a human to sign off",
  gate: { kind: "human" },
};
const UNGATED = { key: "build", name: "Build", category: "started" };

function advance(toStage: string) {
  return applyStageGateOnAdvance({
    sessionId: SESSION_ID,
    userId: "human-1",
    agentUserId: "agent-1",
    workspaceId: "ws-1",
    projectId: null,
    channelId: null,
    playbookId: PLAYBOOK_ID,
    toStage,
    fromStage: "build",
  });
}

beforeEach(() => {
  evaluateCalls.length = 0;
  evaluation = {
    status: "evaluated",
    results: [],
    criteria: [],
    evaluations: [],
  };
  updates.length = 0;
  proposalCalls.length = 0;
  updateReturns = [{ id: SESSION_ID }];
  runRow = { id: RUN_ID, definitionSnapshot: { stages: [UNGATED, GATED] } };
  playbookStages = [UNGATED, GATED];
});

describe("findStage", () => {
  it("finds by key and tolerates a non-array bag", () => {
    expect(findStage([UNGATED, GATED], "review")).toEqual(GATED);
    expect(findStage([UNGATED], "review")).toBeUndefined();
    expect(findStage(null, "review")).toBeUndefined();
    expect(findStage("nonsense", "review")).toBeUndefined();
  });
});

describe("applyStageGateOnAdvance", () => {
  it("an ungated stage neither pauses nor files", async () => {
    expect(await advance("build")).toBeNull();
    expect(updates).toHaveLength(0);
    expect(proposalCalls).toHaveLength(0);
  });

  it("an unknown stage key neither pauses nor files", async () => {
    expect(await advance("does-not-exist")).toBeNull();
    expect(updates).toHaveLength(0);
    expect(proposalCalls).toHaveLength(0);
  });

  it("a gated stage pauses the session and files exactly one proposal", async () => {
    const result = await advance("review");

    expect(result).not.toBeNull();
    expect(result!.kind).toBe("human");
    if (result!.kind !== "human") return;
    expect(result!.paused).toBe(true);
    expect(result!.proposalId).toBe("prop-1");
    expect(result!.proposalType).toBe("playbook.stage_gate");
    expect(result!.stageKey).toBe("review");

    expect(updates).toHaveLength(1);
    expect(updates[0].status).toBe("paused");
    // Guarded: only an active session is paused.
    expect(updates[0].from).toBe("active");

    expect(proposalCalls).toHaveLength(1);
    const call = proposalCalls[0];
    expect(call.targetType).toBe("focus_session");
    expect(call.targetId).toBe(SESSION_ID);
    expect(call.proposalType).toBe("playbook.stage_gate");
    // The provenance the reviewer and the session lens both read.
    expect(call.sessionId).toBe(SESSION_ID);
    expect(call.agentUserId).toBe("agent-1");
    const data = call.data as Record<string, unknown>;
    expect(data.stageKey).toBe("review");
    expect(data.stageName).toBe("Review");
    expect(data.stageGoal).toBe("Get a human to sign off");
    expect(data.playbookRunId).toBe(RUN_ID);
    expect(data.fromStage).toBe("build");
    expect(String(call.summary)).toContain("Review");
  });

  it("the request stores what a yes and a no reopen, and its title says it", async () => {
    const file = async (subjectEntityId?: string) => {
      proposalCalls.length = 0;
      runRow = {
        id: RUN_ID,
        definitionSnapshot: {
          stages: [UNGATED, { ...GATED, onFail: { toStage: "build" } }],
        },
      };
      await applyStageGateOnAdvance({
        sessionId: SESSION_ID,
        userId: "human-1",
        playbookId: PLAYBOOK_ID,
        subjectEntityId,
        toStage: "review",
        fromStage: "build",
      });
      return proposalCalls[0]!.data as Record<string, unknown>;
    };
    const said = await file("entity-1");
    // Only the moves are stored; the words come from them, each time.
    expect(said).not.toHaveProperty("reasoning");
    expect(said.targetName).toBe("Review");
    expect(String(proposalCalls[0]!.summary)).toContain(
      "(also reopens it: Paid → review)"
    );
    expect(said).toMatchObject({
      reopens: { from: "paid", to: "review" },
      refusalReopens: { from: "paid", to: "build" },
    });

    const plain = await file();
    expect(plain).not.toHaveProperty("reopens");
    expect(plain).not.toHaveProperty("reasoning");
    expect(plain.targetName).toBe("Review");
  });

  it("reports paused:false when the session was not active — no invented pause", async () => {
    updateReturns = [];
    const result = await advance("review");
    expect(result!.paused).toBe(false);
    // The gate is still filed: the human still owes an answer even though the
    // session was already out of `active`.
    expect(proposalCalls).toHaveLength(1);
  });

  it("the RUN's frozen definition wins over a mid-run playbook edit", async () => {
    // The live playbook has since REMOVED the gate; the run started with it.
    runRow = { id: RUN_ID, definitionSnapshot: { stages: [UNGATED, GATED] } };
    playbookStages = [UNGATED, { ...GATED, gate: undefined }];
    expect((await advance("review"))!.paused).toBe(true);

    // And the reverse: a gate ADDED after the run started does not apply, because
    // the snapshot has the last word for a stage the snapshot knows.
    updates.length = 0;
    proposalCalls.length = 0;
    runRow = {
      id: RUN_ID,
      definitionSnapshot: { stages: [UNGATED, { ...GATED, gate: undefined }] },
    };
    playbookStages = [UNGATED, GATED];
    expect(await advance("review")).toBeNull();
    expect(proposalCalls).toHaveLength(0);
  });

  it("falls back to the playbook row when there is no run", async () => {
    runRow = undefined;
    const result = await advance("review");
    expect(result!.paused).toBe(true);
    expect(
      (proposalCalls[0].data as Record<string, unknown>).playbookRunId
    ).toBeUndefined();
  });
});

describe("a stage that WAITS FOR a named proposal (dev approvals)", () => {
  const AWAITING = {
    key: "plan",
    name: "Plan",
    category: "planned",
    gate: { kind: "human", capability: "dev.plan_approval" },
  };

  it("entering it neither pauses the session nor files a stage-gate proposal", async () => {
    runRow = {
      id: RUN_ID,
      definitionSnapshot: { stages: [UNGATED, AWAITING] },
    };
    expect(await advance("plan")).toBeNull();
    expect(updates).toHaveLength(0);
    expect(proposalCalls).toHaveLength(0);
  });
});

describe("check gate", () => {
  const CHECKED = {
    key: "ship",
    name: "Ship",
    category: "started",
    gate: { kind: "check" },
  };
  const buildCriteria = [
    {
      key: "tests",
      statement: "Tests pass",
      check: { kind: "evidence", evidenceKey: "t" },
      stageKey: "build",
    },
    {
      key: "nice",
      statement: "Nice to have",
      required: false,
      check: { kind: "judge" },
      stageKey: "build",
    },
    {
      key: "later",
      statement: "Later stage",
      check: { kind: "judge" },
      stageKey: "ship",
    },
  ];

  beforeEach(() => {
    runRow = { id: RUN_ID, definitionSnapshot: { stages: [UNGATED, CHECKED] } };
  });

  it("evaluates the stage being LEFT, and passes without pausing or filing", async () => {
    evaluation = {
      status: "evaluated",
      results: [],
      criteria: buildCriteria,
      evaluations: [{ criterionKey: "tests", verdict: "pass" }],
    };
    const result = await advance("ship");
    expect(evaluateCalls).toHaveLength(1);
    // The stage LEFT ("build"), never the stage entered ("ship").
    expect(evaluateCalls[0].stageKey).toBe("build");
    expect(result).toMatchObject({
      kind: "check",
      passed: true,
      failing: [],
      paused: false,
    });
    expect(updates).toHaveLength(0);
    expect(proposalCalls).toHaveLength(0);
  });

  it("a failing required criterion pauses the session — and files NO proposal", async () => {
    evaluation = {
      status: "evaluated",
      results: [],
      criteria: buildCriteria,
      evaluations: [{ criterionKey: "tests", verdict: "fail" }],
    };
    const result = await advance("ship");
    expect(result).toMatchObject({
      kind: "check",
      passed: false,
      failing: ["tests"],
      paused: true,
    });
    // A verdict: the stage's `onFail` applies (advance-stage.ts).
    expect(result).not.toHaveProperty("notJudged");
    expect(updates).toHaveLength(1);
    expect(updates[0].status).toBe("paused");
    expect(proposalCalls).toHaveLength(0);
  });

  // The 20 Nov 2026 stall (findings 881e0b61, 0f4fd344): the judge got an
  // account-quota 429, its criteria were skipped, and the gate sent the run
  // back a stage as if the work had failed.
  const JUDGED = [
    {
      key: "audit",
      statement: "The audit cites file:line",
      check: { kind: "judge" },
      stageKey: "build",
    },
  ];
  const QUOTA =
    "The AI judge could not run: This account has used up its monthly AI quota.";
  const notJudged = (key: string) => ({
    key,
    status: "skipped",
    reason: QUOTA,
    failureClass: "account_quota",
  });

  it("a judge that could not run HOLDS the gate: why, and the owner's way out", async () => {
    evaluation = {
      status: "evaluated",
      results: [notJudged("audit")],
      criteria: JUDGED,
      evaluations: [],
    };
    const result = await advance("ship");
    expect(result).toMatchObject({
      kind: "check",
      passed: false,
      failing: ["audit"],
      paused: true,
      notJudged: true,
    });
    const reason = (result as { reason?: string }).reason ?? "";
    expect(reason).toContain(QUOTA);
    expect(reason).toContain('the owner can grade "audit" by hand');
    expect(updates[0].status).toBe("paused");
    expect(proposalCalls).toHaveLength(0);
  });

  it("a real fail beside a criterion the judge could not run is still a miss", async () => {
    evaluation = {
      status: "evaluated",
      results: [notJudged("audit")],
      criteria: [...JUDGED, ...buildCriteria],
      evaluations: [{ criterionKey: "tests", verdict: "fail" }],
    };
    const result = await advance("ship");
    expect(result).toMatchObject({ passed: false, paused: true });
    expect((result as { failing: string[] }).failing.sort()).toEqual([
      "audit",
      "tests",
    ]);
    expect(result).not.toHaveProperty("notJudged");
  });

  it("an evaluation that did not RUN holds the gate — it never reads as clean", async () => {
    // `evaluateSession` answers `not_found` when the session cannot be loaded
    // for this caller. Folding that into "nothing failing" would advance the
    // run ungated on the one path the gate exists to hold.
    evaluation = { status: "not_found" };
    const result = await advance("ship");
    expect(result).toMatchObject({
      kind: "check",
      passed: false,
      failing: [CHECK_GATE_UNEVALUATED],
      paused: true,
    });
    expect(updates[0].status).toBe("paused");
    expect(proposalCalls).toHaveLength(0);
  });
});

describe("checkGateFailing", () => {
  const evidence = { kind: "evidence" as const, evidenceKey: "e" };
  const criteria = [
    { key: "a", statement: "A", check: evidence, stageKey: "build" },
    {
      key: "b",
      statement: "B",
      check: evidence,
      stageKey: "build",
      required: false,
    },
    { key: "c", statement: "C", check: evidence, stageKey: "ship" },
  ];
  const pass = (criterionKey: string) => ({
    criterionKey,
    verdict: "pass" as const,
    evaluatorKind: "evidence" as const,
    createdAt: "2026-11-19T10:00:00.000Z",
  });
  const none = { stages: [], expectedOutputs: [] };

  it("counts only the left stage's REQUIRED criteria that are not passing", () => {
    expect(
      checkGateFailing({ ...none, criteria, evaluations: [] }, "build")
    ).toEqual(["a"]);
    expect(
      checkGateFailing(
        {
          ...none,
          criteria,
          evaluations: [{ ...pass("a"), verdict: "unmeasured" as const }],
        },
        "build"
      )
    ).toEqual(["a"]);
    expect(
      checkGateFailing({ ...none, criteria, evaluations: [pass("a")] }, "build")
    ).toEqual([]);
  });

  // W6: the session gate reads the stage's OUTCOMES, as the goal gate does —
  // an output the stage declares holds it until it is delivered.
  const stages = [
    {
      key: "build",
      name: "Build",
      expectedOutputs: [{ kind: "code", label: "Pull request" }],
    },
    { key: "ship", name: "Ship", gate: { kind: "check" } },
  ];
  const slot = (extra: Record<string, unknown> = {}) => ({
    key: "pull-request",
    kind: "code",
    label: "Pull request",
    ...extra,
  });

  it("an output the left stage declares holds it until delivered", () => {
    expect(
      checkGateFailing(
        { stages, expectedOutputs: [slot()], criteria: [], evaluations: [] },
        "build"
      )
    ).toEqual(["pull-request"]);
    expect(
      checkGateFailing(
        {
          stages,
          expectedOutputs: [slot({ status: "done" })],
          criteria: [],
          evaluations: [],
        },
        "build"
      )
    ).toEqual([]);
  });

  it("a delivered output a failing required criterion checks still holds it (D4 a)", () => {
    const checked = [
      {
        key: "pr-green",
        statement: "Checks green",
        check: evidence,
        stageKey: "build",
        outputKey: "pull-request",
      },
    ];
    const input = {
      stages,
      expectedOutputs: [slot({ status: "done" })],
      criteria: checked,
    };
    expect(
      checkGateFailing(
        {
          ...input,
          evaluations: [{ ...pass("pr-green"), verdict: "fail" as const }],
        },
        "build"
      )
    ).toEqual(["pull-request"]);
    expect(
      checkGateFailing({ ...input, evaluations: [pass("pr-green")] }, "build")
    ).toEqual([]);
  });

  // A criterion of a LATER step (the merge check on the PR output) decides
  // the output at its own step: it never holds the step that declares it.
  it("a later step's criterion on the output does not hold the step that declares it", () => {
    const merge = {
      key: "pr-merged",
      statement: "Merged",
      check: evidence,
      stageKey: "ship",
      outputKey: "pull-request",
    };
    expect(
      checkGateFailing(
        {
          stages,
          expectedOutputs: [slot({ status: "done" })],
          criteria: [merge],
          evaluations: [],
        },
        "build"
      )
    ).toEqual([]);
    // Undelivered and decided later: the hold says a claim cannot meet it here.
    const held = checkGateHold(
      { stages, expectedOutputs: [slot()], criteria: [merge], evaluations: [] },
      "build"
    );
    expect(held.failing).toEqual(["pull-request"]);
    expect(held.reason).toContain(
      'Output "pull-request" is owed here, but "pr-merged" decides it later, so completing it does not meet it now: name it by outputKey "pull-request" in a criterion of this step.'
    );
  });
});

describe("checkGatePause: when a held check gate is graded again", () => {
  const NOW = new Date("2026-11-21T10:00:00.000Z");
  const retry = new Date(NOW.getTime() + JUDGE_RETRY_AFTER_MS).toISOString();
  const pause = (measure: Parameters<typeof checkGatePause>[2]) =>
    checkGatePause("review", "work", measure, NOW).hold;

  it("a payer's AI state waits on AI coming back", () => {
    expect(
      pause({ failing: ["audit"], notJudged: true, judgeOut: "payer" })
    ).toMatchObject({ on: "external", until: { moves: "ai:available" } });
  });

  it("the AI service's own state retries on a date: the pull cannot see it end", () => {
    expect(
      pause({ failing: ["audit"], notJudged: true, judgeOut: "service" })
    ).toMatchObject({ on: "external", until: { date: retry } });
  });

  it("another judge fault retries on a date too, the owner's grade still open (decision 8)", () => {
    expect(pause({ failing: ["audit"], notJudged: true })).toMatchObject({
      on: "thing",
      ref: "check:review",
      until: { date: retry },
    });
  });

  it("a real fail has no until: its next move is onFail or the owner's", () => {
    const hold = pause({ failing: ["audit"] });
    expect(hold).toMatchObject({ on: "thing", ref: "check:review" });
    expect(hold).not.toHaveProperty("until");
  });
});
