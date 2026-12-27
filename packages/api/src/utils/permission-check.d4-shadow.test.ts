/**
 * D4 SHADOW VERDICT (finding 960ff25a): a write decided with NO agent inside
 * an AI-service turn logs what the gate WOULD decide with the turn's `act.sub`
 * as the agent, and changes nothing.
 *
 * Drives the REAL gate with the REAL request scopes (`runWithDelegatedTurnAgent`,
 * `runWithActingAgent` share one AsyncLocalStorage with the gate: partial mock
 * of `@synap/database`). Asserts reachability: the log line exists only on the
 * lane it measures, with the verdicts the two ladders produce.
 *
 * Also pins what the lead and the review asked of it: the dry-run it runs
 * writes nothing (every write method and side-effect door is a spy); it is
 * bounded (one shadow per request, a process cap, each skipped write logged as
 * `dropped`); it skips a write made for another person than the turn's
 * operator; a hung preview times out and frees its slot; a failing preview or
 * a throwing logger never leaves an unhandled rejection.
 *
 * Seen red on the negative control (NEG_REF), which removes the hook from
 * `checkPermissionOrPropose`, both bounds, the operator check, the timeout,
 * the terminal catch, and the dry-run guard on the receipt-session resolve:
 * each test goes red on its own assertion, none by a timeout.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const {
  mockVerifyPermission,
  mockDbSelect,
  mockDbInsert,
  mockDbUpdate,
  mockDbDelete,
  mockDbTransaction,
  mockInsertPendingProposal,
  mockResolveSessionOnce,
  mockResolveOrCreateSession,
  mockEmitAiDecision,
  mockBroadcast,
  mockEmitSideEffects,
  mockFromProposal,
  mockLogger,
} = vi.hoisted(() => ({
  mockVerifyPermission: vi.fn().mockResolvedValue({ allowed: true }),
  mockDbSelect: vi.fn(),
  mockDbInsert: vi.fn(),
  mockDbUpdate: vi.fn(),
  mockDbDelete: vi.fn(),
  mockDbTransaction: vi.fn(),
  mockInsertPendingProposal: vi.fn(),
  mockResolveSessionOnce: vi.fn(),
  mockResolveOrCreateSession: vi.fn(),
  mockEmitAiDecision: vi.fn().mockResolvedValue(undefined),
  mockBroadcast: vi.fn().mockResolvedValue(undefined),
  mockEmitSideEffects: vi.fn().mockResolvedValue(undefined),
  mockFromProposal: vi.fn().mockResolvedValue(undefined),
  mockLogger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const { randomUUID } = await import("crypto");
  mockDbInsert.mockImplementation(() => ({
    values: () => ({
      returning: vi.fn().mockResolvedValue([{ id: randomUUID() }]),
    }),
  }));
  // Every write method of the handle is a spy, so "the dry-run wrote
  // nothing" is an assertion, not an absence of mocks.
  const chain = () => {
    const c: Record<string, unknown> = {
      set: vi.fn(() => c),
      where: vi.fn(() => c),
      returning: vi.fn().mockResolvedValue([]),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        Promise.resolve([]).then(res, rej),
    };
    return c;
  };
  mockDbUpdate.mockImplementation(chain);
  mockDbDelete.mockImplementation(chain);
  mockDbTransaction.mockImplementation(async (cb) =>
    cb({ insert: mockDbInsert, update: mockDbUpdate, delete: mockDbDelete })
  );
  return {
    ...actual,
    db: {
      insert: mockDbInsert,
      update: mockDbUpdate,
      delete: mockDbDelete,
      select: mockDbSelect,
      transaction: mockDbTransaction,
      query: {
        focusSessions: { findFirst: vi.fn().mockResolvedValue(undefined) },
      },
    },
    insertPendingProposal: mockInsertPendingProposal,
    findExistingPendingDuplicate: vi.fn().mockResolvedValue(null),
    resolveAgentProposalSessionOnce: mockResolveSessionOnce,
    deriveProposalProjectId: vi.fn().mockResolvedValue(null),
    resolveOrCreateAgentProposalSession: mockResolveOrCreateSession,
    deriveAgentProposalSessionGoal: vi.fn(() => "Agent update · track"),
    proposals: {},
    entities: {},
    users: { id: "id", userType: "userType", agentMetadata: "agentMetadata" },
    workspaces: { id: "id", settings: "settings" },
    eq: vi.fn((a, b) => ({ field: a, value: b })),
    and: vi.fn((...conds) => ({ and: conds })),
    inArray: vi.fn((col, arr) => ({ inArray: [col, arr] })),
    gte: vi.fn((a, b) => ({ gte: [a, b] })),
    desc: vi.fn((a) => ({ desc: a })),
    isNotNull: vi.fn((a) => ({ isNotNull: a })),
    drizzleSql: Object.assign(
      vi.fn(() => ({})),
      { raw: vi.fn(() => ({})) } // session-kind.ts builds a module-level drizzleSql.raw
    ),
    verifyPermission: mockVerifyPermission,
    ProposalStatus: { PENDING: "pending", AUTO_APPROVED: "auto_approved" },
    ProfileResolutionService: class {
      resolveProfile = vi.fn().mockResolvedValue({ id: "p1", slug: "task" });
    },
  };
});

vi.mock("./ai-feedback-events.js", () => ({
  emitAiDecision: mockEmitAiDecision,
}));
vi.mock("@synap/jobs", () => ({
  broadcastNotification: mockBroadcast,
}));
vi.mock("@synap/events", () => ({
  recordLogOnly: async () => ({ id: "event-1", at: new Date() }),

  emitSideEffects: mockEmitSideEffects,
}));
vi.mock("../notifications/NotificationService.js", () => ({
  NotificationService: { fromProposal: mockFromProposal },
}));
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: vi.fn(() => mockLogger),
}));
vi.mock("@synap-core/types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/types")>()),
  isLikelyUUID: vi.fn(() => false),
}));

import { runWithActingAgent, runWithDelegatedTurnAgent } from "@synap/database";
import { inspect } from "node:util";
import {
  checkPermissionOrPropose as strict,
  previewPermissionDecision,
} from "./permission-check.js";
import type { PermissionCheckOpts } from "./permission-check.js";
import {
  MAX_SHADOWS_IN_FLIGHT,
  SHADOW_TIMEOUT_MS,
  settleD4ShadowVerdicts,
  shadowD4Verdict,
} from "./d4-shadow-verdict.js";

const gate = (opts: Record<string, unknown>) =>
  strict(opts as unknown as PermissionCheckOpts);

const OPERATOR = "user-abc";
const TURN_AGENT = "agent-turn-synap-ai";

/** A goal write as the track doors send it from a D4 turn: no persona. */
const TRACK_WRITE = {
  userId: OPERATOR,
  workspaceId: "ws-123",
  subjectType: "track",
  action: "update",
  source: "hub-rest",
  data: { id: "track-1", name: "Launch" },
} as const;

/** The agent's policy for the next test: every write proposes (rung 5). */
let agentMetadata: Record<string, unknown> = { writesRequireProposal: true };

/**
 * An agent row answers only a `users` read (its projection names
 * `agentMetadata`) whose condition names an agent; any other `.limit()` read is
 * a workspace with default settings, any other read is empty. The condition is
 * read with `inspect`: the governance ladder in `@synap/database` builds it
 * with the REAL drizzle `eq`, a circular object `JSON.stringify` throws on (the
 * gate then answers "Permission check error").
 */
function setupSelects() {
  mockDbSelect.mockImplementation((projection?: Record<string, unknown>) => {
    let cond = "";
    const readsAgent = !!projection && "agentMetadata" in projection;
    const b: Record<string, unknown> = {
      from: vi.fn(() => b),
      where: vi.fn((c: unknown) => {
        cond = inspect(c, { depth: 6, breakLength: Infinity });
        return b;
      }),
      orderBy: vi.fn(() => b),
      innerJoin: vi.fn(() => b),
      leftJoin: vi.fn(() => b),
      limit: vi.fn(async () =>
        readsAgent && cond.includes("agent-")
          ? [{ userType: "agent", agentMetadata, hostUserId: null }]
          : [{ settings: {} }]
      ),
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
        Promise.resolve([]).then(res, rej),
    };
    return b;
  });
}

function shadowLines() {
  return mockLogger.info.mock.calls.filter(
    (call) => call[1] === "d4-shadow-verdict"
  );
}

const inTurn = <T>(fn: () => T) =>
  runWithDelegatedTurnAgent(
    { operatorUserId: OPERATOR, agentUserId: TURN_AGENT },
    fn
  );

beforeEach(() => {
  vi.clearAllMocks();
  agentMetadata = { writesRequireProposal: true };
  mockVerifyPermission.mockResolvedValue({ allowed: true });
  mockInsertPendingProposal.mockResolvedValue({
    proposal: { id: "prop-1", status: "pending" },
    deduped: false,
  });
  setupSelects();
});

// A timeout test that fails must not leave fake timers to the next one.
afterEach(() => {
  vi.useRealTimers();
});

describe("D4 shadow verdict", () => {
  it("a goal write in a D4 turn with no agent logs actual=execute, shadow=propose, and still executes", async () => {
    const result = await inTurn(() => gate(TRACK_WRITE));
    await settleD4ShadowVerdicts();

    // The actual decision is the person's ladder, unchanged.
    expect(result).toMatchObject({ granted: true });
    expect(mockInsertPendingProposal).not.toHaveBeenCalled();

    const lines = shadowLines();
    expect(lines).toHaveLength(1);
    expect(lines[0][0]).toMatchObject({
      eventKey: "track/update",
      source: "hub-rest",
      actual: "execute",
      shadow: "propose",
      shadowReason: null,
      differs: true,
      agentUserId: TURN_AGENT,
      count: expect.any(Number),
    });
  });

  it("a body-persona write (G1) in a D4 turn logs nothing", async () => {
    await inTurn(() => gate({ ...TRACK_WRITE, agentUserId: "agent-body" }));
    await settleD4ShadowVerdicts();
    expect(shadowLines()).toHaveLength(0);
  });

  it("a key-path agent write logs nothing, even beside a turn agent", async () => {
    await runWithActingAgent("agent-key", () => gate(TRACK_WRITE));
    await runWithActingAgent("agent-key", () =>
      inTurn(() => gate(TRACK_WRITE))
    );
    await settleD4ShadowVerdicts();
    expect(shadowLines()).toHaveLength(0);
  });

  it("CONTROL: a person's write outside any AI-service turn logs nothing", async () => {
    await gate(TRACK_WRITE);
    await settleD4ShadowVerdicts();
    expect(shadowLines()).toHaveLength(0);
  });
  it("the dry-run the shadow runs writes nothing, on a propose and on an execute", async () => {
    const writeSpies = {
      insert: mockDbInsert,
      update: mockDbUpdate,
      delete: mockDbDelete,
      transaction: mockDbTransaction,
      insertPendingProposal: mockInsertPendingProposal,
      resolveAgentProposalSessionOnce: mockResolveSessionOnce,
      resolveOrCreateAgentProposalSession: mockResolveOrCreateSession,
      emitAiDecision: mockEmitAiDecision,
      broadcastNotification: mockBroadcast,
      emitSideEffects: mockEmitSideEffects,
      notification: mockFromProposal,
    };
    const asAgent = (opts: Record<string, unknown>) =>
      inTurn(() =>
        previewPermissionDecision({
          ...opts,
          agentUserId: TURN_AGENT,
        } as unknown as PermissionCheckOpts)
      );

    // rung 5: the agent proposes every write.
    await expect(asAgent(TRACK_WRITE)).resolves.toEqual({
      decision: "propose",
    });
    // No policy of its own: `entity.create` is auto-approved (a receipt on
    // the real path, none in a dry-run).
    agentMetadata = {};
    await expect(
      asAgent({
        ...TRACK_WRITE,
        subjectType: "entity",
        action: "create",
        data: { id: "ent-1", title: "Note" },
      })
    ).resolves.toEqual({ decision: "execute" });

    expect(mockDbSelect).toHaveBeenCalled();
    for (const [name, spy] of Object.entries(writeSpies)) {
      expect(spy, name).not.toHaveBeenCalled();
    }
  });

  // Every test that holds a preview releases it and settles in a `finally`:
  // a failed assertion must not leave a shadow pending for the next test (on
  // the negative control that turned three reds into timeouts).

  it("is bounded: one shadow in flight per request, each skipped write logged as dropped", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const slowPreview = vi.fn(async () => {
      await held;
      return { decision: "propose" as const };
    });

    try {
      // ONE request (one turn scope) throughout.
      await inTurn(async () => {
        shadowD4Verdict(TRACK_WRITE, "execute", slowPreview);
        shadowD4Verdict(TRACK_WRITE, "execute", slowPreview);
        expect(slowPreview).toHaveBeenCalledTimes(1);
        expect(shadowLines()).toHaveLength(1);
        expect(shadowLines()[0][0]).toMatchObject({
          eventKey: "track/update",
          actual: "execute",
          shadow: "dropped",
          droppedBy: "request",
          differs: null,
        });

        release();
        await settleD4ShadowVerdicts();
        // Settled: the same request may shadow its next write.
        shadowD4Verdict(TRACK_WRITE, "execute", slowPreview);
        await settleD4ShadowVerdicts();
      });
      expect(slowPreview).toHaveBeenCalledTimes(2);
      expect(shadowLines().map((l) => l[0].shadow)).toEqual([
        "dropped",
        "propose",
        "propose",
      ]);
    } finally {
      release();
      await settleD4ShadowVerdicts();
    }
  });

  it(`is bounded: at most ${MAX_SHADOWS_IN_FLIGHT} shadows in flight in the process, the rest dropped`, async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const slowPreview = vi.fn(async () => {
      await held;
      return { decision: "deny" as const, reason: "a rung refused" };
    });

    try {
      // Each `inTurn` is its own request.
      for (let i = 0; i < MAX_SHADOWS_IN_FLIGHT + 2; i++) {
        inTurn(() => shadowD4Verdict(TRACK_WRITE, "execute", slowPreview));
      }
      expect(slowPreview).toHaveBeenCalledTimes(MAX_SHADOWS_IN_FLIGHT);
      const dropped = shadowLines().filter((l) => l[0].shadow === "dropped");
      expect(dropped).toHaveLength(2);
      expect(dropped[0][0]).toMatchObject({ droppedBy: "process" });

      release();
      await settleD4ShadowVerdicts();
      const denies = shadowLines().filter((l) => l[0].shadow === "deny");
      expect(denies).toHaveLength(MAX_SHADOWS_IN_FLIGHT);
      expect(denies[0][0]).toMatchObject({
        shadowReason: "a rung refused",
        differs: true,
      });
    } finally {
      release();
      await settleD4ShadowVerdicts();
    }
  });

  it("skips a write the turn makes for another person than its operator", async () => {
    const preview = vi.fn(async () => ({ decision: "propose" as const }));
    inTurn(() =>
      shadowD4Verdict(
        { ...TRACK_WRITE, userId: "user-other" },
        "execute",
        preview
      )
    );
    await settleD4ShadowVerdicts();
    expect(preview).not.toHaveBeenCalled();
    expect(shadowLines()).toHaveLength(0);
  });

  it("a rejecting preview or a throwing logger leaves no unhandled rejection", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const rejecting = vi.fn(async () => {
        throw new Error("preview broke");
      });
      const throwing = vi.fn(() => {
        throw new Error("preview threw synchronously");
      });
      inTurn(() => shadowD4Verdict(TRACK_WRITE, "execute", rejecting));
      await settleD4ShadowVerdicts();
      inTurn(() => shadowD4Verdict(TRACK_WRITE, "execute", throwing));
      await settleD4ShadowVerdicts();
      expect(shadowLines().map((l) => l[0].shadow)).toEqual(["error", "error"]);

      mockLogger.info.mockImplementationOnce(() => {
        throw new Error("logger broke");
      });
      const ok = vi.fn(async () => ({ decision: "propose" as const }));
      inTurn(() => shadowD4Verdict(TRACK_WRITE, "execute", ok));
      // Not `settleD4ShadowVerdicts`: awaiting the chain would handle a
      // rejection it leaves. Wait in real time and let Node report it.
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).not.toHaveBeenCalled();

      // And the slot came back after the logger threw.
      inTurn(() => shadowD4Verdict(TRACK_WRITE, "execute", ok));
      await settleD4ShadowVerdicts();
      expect(ok).toHaveBeenCalledTimes(2);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  // Last: a hung preview that never times out stays pending for good.
  it("a hung preview times out, frees its slot and logs timeout", async () => {
    vi.useFakeTimers();
    const hung = vi.fn(() => new Promise<never>(() => {}));
    for (let i = 0; i < MAX_SHADOWS_IN_FLIGHT; i++) {
      inTurn(() => shadowD4Verdict(TRACK_WRITE, "execute", hung));
    }
    await vi.advanceTimersByTimeAsync(SHADOW_TIMEOUT_MS);
    // Not `settleD4ShadowVerdicts`: without a timeout it would never return.
    // Flush the race and the log line that follow the timer.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(shadowLines().map((l) => l[0].shadow)).toEqual(
      Array(MAX_SHADOWS_IN_FLIGHT).fill("timeout")
    );

    // Every slot is free again: the next write is previewed, not dropped.
    const fast = vi.fn(async () => ({ decision: "execute" as const }));
    inTurn(() => shadowD4Verdict(TRACK_WRITE, "execute", fast));
    await settleD4ShadowVerdicts();
    expect(fast).toHaveBeenCalledTimes(1);
    expect(shadowLines().at(-1)?.[0]).toMatchObject({
      shadow: "execute",
      differs: false,
    });
  });
});
