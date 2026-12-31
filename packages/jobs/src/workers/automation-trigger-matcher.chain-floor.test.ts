/**
 * F2 safety floor — the automation chain depth guard holds ACROSS the agent
 * boundary.
 *
 * The hole: a cron→agent turn sends A2AI with no automationContext, so the
 * agent's Hub writes emit events the matcher treated as depth 0 → a
 * cron→agent→write→automation→agent→… chain was unbounded. The fix stamps the
 * spawning run's chain context onto the focus session, and the matcher
 * re-derives it (keyed by the event's sessionId) when no explicit context is
 * present. This drives the REAL `handleAutomationTriggerMatch` and proves:
 *   - depth increments across the agent boundary (session depth 2 → child run 3)
 *   - the chain STOPS at MAX_CHAIN_DEPTH (3): a session at depth 3 matches nothing
 *   - cycle detection holds (an automation already in the chain is skipped)
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const bossSend = vi.fn().mockResolvedValue(undefined);

// Session row returned to BOTH sessionChainCause and the playbook-scope
// lookup. `playbookId: null` keeps the playbook-scoped branch inert so the only
// automations considered are the workspace-active set below.
let sessionRow: {
  metadata: Record<string, unknown>;
  playbookId: string | null;
} | null = null;

let activeAutomationsResult: Array<{
  id: string;
  triggerConfig: Record<string, unknown>;
  workspaceId: string;
  createdBy?: string;
}> = [];

/** A drizzle-builder-shaped thenable: every chain method returns itself, and
 *  awaiting it (or calling .returning()) resolves to `result`. */
function makeThenable(result: unknown) {
  const p: Record<string, unknown> = {};
  const chain = () => p;
  p.from = chain;
  p.where = chain;
  p.for = chain;
  p.set = chain;
  p.values = chain;
  p.onConflictDoNothing = chain;
  p.returning = () => Promise.resolve(result);
  p.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) =>
    Promise.resolve(result).then(res, rej);
  return p;
}

/** What the rate guard's count reads (`{ n }` selects only). */
let rateCount = 0;
/** Every `.set(...)` an update was given (a skipped run's row). */
const runUpdates: Array<Record<string, unknown>> = [];

const selectSpy = vi.fn((...args: unknown[]) => {
  const shape = args[0] as Record<string, unknown> | undefined;
  return makeThenable(
    shape && "n" in shape ? [{ n: rateCount }] : activeAutomationsResult
  );
});

/** The `automation-execute` job the one starter sends (R2). */
type RunJob = {
  cause: { depth: number; seenAutomationIds: string[] } & Record<
    string,
    unknown
  >;
};

vi.mock("@synap/events", () => ({
  getBoss: () => ({ send: bossSend }),
}));

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// The person is alone in the space: nobody else to ask about the record (the
// rule itself: `creation-field-filters.pglite.test.ts`, @synap/api).
vi.mock("@synap/database/channel-visibility", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@synap/database/channel-visibility")
  >()),
  everybodyReadsWhere: async () => undefined,
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    // The pod-wide branch answers to the event's PERSON (decision 782c862e):
    // the event actor alone here, no person lookup consuming select results.
    actorsOfSamePerson: async (_db: unknown, id: string) => [id],
    personsOfOwners: async () => new Map(),
    podWideAutomationAnswersTo: () => ({}),
    db: {
      // The run door opens the run, its claim and its job in one transaction.
      transaction: async function (
        fn: (tx: unknown) => Promise<unknown>
      ): Promise<unknown> {
        return fn(this);
      },
      query: {
        focusSessions: { findFirst: () => Promise.resolve(sessionRow) },
        links: { findMany: () => Promise.resolve([]) },
      },
      select: (...args: unknown[]) => selectSpy(...args),
      insert: () => makeThenable([{ id: "run-child" }]),
      update: () => {
        const t = makeThenable(undefined);
        t.set = (values: Record<string, unknown>) => {
          runUpdates.push(values);
          return t;
        };
        return t;
      },
    },
    eq: () => ({}),
    and: () => ({}),
    or: () => ({}),
    isNull: () => ({}),
    inArray: () => ({}),
    drizzleSql: () => ({}),
    automations: { id: "id", workspaceId: "workspace_id", runCount: 0 },
    automationRuns: {},
    automationClaims: { id: "id" },
    playbookAutomations: {},
    workspaceMembers: {},
    workspaces: {},
  })
);

const { handleAutomationTriggerMatch } =
  await import("./automation-trigger-matcher.js");
const { runSessionChainStamp } = await import("../utils/run-session-chain.js");
const { MAX_CAUSED_RUNS_PER_OBJECT } =
  await import("@synap-core/types/automations");

const AGENT_EVENT = {
  eventType: "entity.create.completed",
  subjectId: "entity-1",
  userId: "user-1",
  workspaceId: "ws-1",
  data: { profileSlug: "person" },
  // The agent's Hub write carries the focus session but NO automationContext.
  sessionId: "session-1",
} as const;

describe("F2: automation chain depth floor across the agent boundary", () => {
  beforeEach(() => {
    bossSend.mockClear();
    selectSpy.mockClear();
    activeAutomationsResult = [
      {
        id: "auto-2",
        triggerConfig: { eventPattern: "entity.create.completed" },
        workspaceId: "ws-1",
      },
    ];
  });

  it("re-derives session chain depth and increments it for the child run", async () => {
    // Spawning run was at depth 2; auto-1 already in the chain.
    sessionRow = {
      playbookId: null,
      metadata: {
        automationChainContext: {
          automationId: "auto-1",
          automationRunId: "run-0",
          chainDepth: 2,
          rootRunId: "run-0",
          chainAutomationIds: ["auto-1"],
        },
      },
    };

    await handleAutomationTriggerMatch({ data: { ...AGENT_EVENT } });

    // A run WAS created and dispatched — depth 2 is below the limit.
    expect(bossSend).toHaveBeenCalledTimes(1);
    const [queue, payload] = bossSend.mock.calls[0] as [string, RunJob];
    expect(queue).toBe("automation-execute");
    // Depth incremented across the agent boundary: 2 → 3.
    expect(payload.cause.depth).toBe(3);
    // The new automation joins the chain for downstream cycle detection.
    expect(payload.cause.seenAutomationIds).toEqual(["auto-1", "auto-2"]);
  });

  it("STOPS at MAX_CHAIN_DEPTH (3): a session already at depth 3 matches nothing", async () => {
    sessionRow = {
      playbookId: null,
      metadata: {
        automationChainContext: {
          automationId: "auto-1",
          automationRunId: "run-0",
          chainDepth: 3,
          rootRunId: "run-0",
          chainAutomationIds: ["auto-1"],
        },
      },
    };

    await handleAutomationTriggerMatch({ data: { ...AGENT_EVENT } });

    // Depth-limit guard returns BEFORE querying/dispatching any automation.
    expect(bossSend).not.toHaveBeenCalled();
    expect(selectSpy).not.toHaveBeenCalled();
  });

  it("skips an automation already in the chain (cycle prevention)", async () => {
    sessionRow = {
      playbookId: null,
      metadata: {
        automationChainContext: {
          automationId: "auto-1",
          automationRunId: "run-0",
          chainDepth: 1,
          rootRunId: "run-0",
          // auto-2 is the automation about to match — already in the chain.
          chainAutomationIds: ["auto-1", "auto-2"],
        },
      },
    };

    await handleAutomationTriggerMatch({ data: { ...AGENT_EVENT } });

    expect(bossSend).not.toHaveBeenCalled();
  });

  it("without a stamped session context, treats the event as depth 0 (unchanged)", async () => {
    sessionRow = { playbookId: null, metadata: {} };

    await handleAutomationTriggerMatch({ data: { ...AGENT_EVENT } });

    // depth 0 → still fires; child run is depth 1.
    expect(bossSend).toHaveBeenCalledTimes(1);
    const [, payload] = bossSend.mock.calls[0] as [string, RunJob];
    expect(payload.cause.depth).toBe(1);
  });
});

/**
 * ONE CHAIN ACROSS BOTH ENGINES (reactions plan R2): a reaction's move reaches
 * the matcher with its cause (`automationTriggerMatchReactor` forwards it),
 * and the matcher continues the SAME chain from it. Before R2 a reaction's
 * move reached here with no chain at all, at depth 0.
 */
describe("R2: the matcher continues the chain a reaction's move carries", () => {
  const REACTION_EVENT = {
    eventType: "entity.create.completed",
    subjectId: "entity-1",
    userId: "user-1",
    workspaceId: "ws-1",
    data: { profileSlug: "person" },
  } as const;
  const reactionCause = (depth: number) => ({
    reactionId: "builtin:stage-met-advances",
    transitionId: "t-reaction",
    chainId: "t-root",
    depth,
    seenAutomationIds: ["auto-1"],
  });

  beforeEach(() => {
    bossSend.mockClear();
    selectSpy.mockClear();
    sessionRow = null;
    rateCount = 0;
    activeAutomationsResult = [
      {
        id: "auto-2",
        triggerConfig: { eventPattern: "entity.create.completed" },
        workspaceId: "ws-1",
      },
    ];
  });

  it("a reaction's move at depth 2 starts the next run at depth 3, rooted at its own run", async () => {
    await handleAutomationTriggerMatch({
      data: { ...REACTION_EVENT, cause: reactionCause(2) },
    });
    expect(bossSend).toHaveBeenCalledTimes(1);
    const [queue, payload] = bossSend.mock.calls[0] as [string, RunJob];
    expect(queue).toBe("automation-execute");
    expect(payload.cause).toEqual({
      by: "automation",
      automationId: "auto-2",
      transitionId: "run-child",
      // A reaction's chain id names a transition; the run's correlation
      // root (`rootRunId`) is a run, its own.
      chainId: "run-child",
      depth: 3,
      seenAutomationIds: ["auto-1", "auto-2"],
    });
    // The executor reads the cause; the older wire form rides beside it for
    // one release (rollback to an executor from before R2), the same chain.
    expect(payload).toHaveProperty("automationContext", {
      automationRunId: "run-child",
      automationId: "auto-2",
      chainDepth: 3,
      rootRunId: "run-child",
      chainAutomationIds: ["auto-1", "auto-2"],
    });
  });

  it("a reaction's move at the cap starts nothing", async () => {
    await handleAutomationTriggerMatch({
      data: { ...REACTION_EVENT, cause: reactionCause(3) },
    });
    expect(bossSend).not.toHaveBeenCalled();
    expect(selectSpy).not.toHaveBeenCalled();
  });

  it("an automation the chain already ran never runs again through a reaction's move", async () => {
    await handleAutomationTriggerMatch({
      data: {
        ...REACTION_EVENT,
        cause: { ...reactionCause(1), seenAutomationIds: ["auto-2"] },
      },
    });
    expect(bossSend).not.toHaveBeenCalled();
  });

  it("a job queued before R2 (the older automationContext) still reads as its chain", async () => {
    await handleAutomationTriggerMatch({
      data: {
        ...REACTION_EVENT,
        automationContext: {
          automationRunId: "run-0",
          automationId: "auto-1",
          chainDepth: 3,
          rootRunId: "run-0",
          chainAutomationIds: ["auto-1"],
        },
      },
    });
    expect(bossSend).not.toHaveBeenCalled();
  });
});

/**
 * P5, the caused-runs rate guard: an event a chain caused runs one rule on
 * one object at most MAX_CAUSED_RUNS_PER_OBJECT times per window. A person's
 * own event is never limited by it.
 */
describe("R2 P5: caused runs per rule per object", () => {
  const SUBJECT = "11111111-1111-4111-8111-111111111111";
  const EVENT = {
    eventType: "entity.update.completed",
    subjectId: SUBJECT,
    userId: "user-1",
    workspaceId: "ws-1",
    data: { profileSlug: "person" },
  } as const;
  const caused = {
    by: "automation" as const,
    automationId: "auto-1",
    transitionId: "run-0",
    chainId: "run-0",
    depth: 1,
    seenAutomationIds: ["auto-1"],
  };

  beforeEach(() => {
    bossSend.mockClear();
    selectSpy.mockClear();
    sessionRow = null;
    activeAutomationsResult = [
      {
        id: "auto-2",
        createdBy: "user-1",
        triggerConfig: { eventPattern: "entity.update.completed" },
        workspaceId: "ws-1",
      },
    ];
  });

  it(`a caused event past ${MAX_CAUSED_RUNS_PER_OBJECT} runs on the object in the window starts nothing`, async () => {
    rateCount = MAX_CAUSED_RUNS_PER_OBJECT;
    await handleAutomationTriggerMatch({ data: { ...EVENT, cause: caused } });
    expect(bossSend).not.toHaveBeenCalled();
    expect(runUpdates).toContainEqual(
      expect.objectContaining({
        status: "skipped",
        errorMessage: "ran_too_often_on_this_record",
      })
    );
  });

  it("a caused event under the rate starts its run", async () => {
    rateCount = MAX_CAUSED_RUNS_PER_OBJECT - 1;
    await handleAutomationTriggerMatch({ data: { ...EVENT, cause: caused } });
    expect(bossSend).toHaveBeenCalledTimes(1);
  });

  it("a person's own event is never limited by it", async () => {
    rateCount = MAX_CAUSED_RUNS_PER_OBJECT + 5;
    await handleAutomationTriggerMatch({ data: { ...EVENT } });
    expect(bossSend).toHaveBeenCalledTimes(1);
  });
});

/**
 * R2 P5 through a run's own session: a capability step's write carries the
 * run's session id and no cause. The executor stamps the run's link on that
 * session (`runSessionChainStamp`, the stamp it writes with the row); the
 * matcher re-derives it, so the write's event is one link deeper in the
 * run's chain and the caused-runs rate guard applies to it.
 */
describe("R2: a write in an automation run's own session continues the run's chain", () => {
  const SUBJECT = "22222222-2222-4222-8222-222222222222";
  const RUN_SESSION_WRITE = {
    eventType: "entity.update.completed",
    subjectId: SUBJECT,
    userId: "user-1",
    workspaceId: "ws-1",
    data: { profileSlug: "person" },
    // Only the run's session: no cause, no automationContext.
    sessionId: "run-session-1",
  } as const;
  const stampOfRunAt = (chainDepth: number) =>
    runSessionChainStamp({
      automationRunId: "run-7",
      automationId: "auto-1",
      chainDepth,
      rootRunId: "run-root",
      chainAutomationIds: ["auto-0", "auto-1"],
      // What rides along with a run never reaches the stamp.
      focusSessionId: "run-session-1",
      triggerEventId: "ev-1",
    });

  beforeEach(() => {
    bossSend.mockClear();
    selectSpy.mockClear();
    runUpdates.length = 0;
    rateCount = 0;
    activeAutomationsResult = [
      {
        id: "auto-2",
        createdBy: "user-1",
        triggerConfig: { eventPattern: "entity.update.completed" },
        workspaceId: "ws-1",
      },
    ];
  });

  it("the stamp is the run's link and nothing that rides along", () => {
    expect(stampOfRunAt(1)).toEqual({
      automationRunId: "run-7",
      automationId: "auto-1",
      chainDepth: 1,
      rootRunId: "run-root",
      chainAutomationIds: ["auto-0", "auto-1"],
    });
  });

  it("starts the next run one link deeper, in the run's chain", async () => {
    sessionRow = {
      playbookId: null,
      metadata: { automationChainContext: stampOfRunAt(1) },
    };
    await handleAutomationTriggerMatch({ data: { ...RUN_SESSION_WRITE } });
    expect(bossSend).toHaveBeenCalledTimes(1);
    const [, payload] = bossSend.mock.calls[0] as [string, RunJob];
    expect(payload.cause).toEqual({
      by: "automation",
      automationId: "auto-2",
      transitionId: "run-child",
      chainId: "run-root",
      depth: 2,
      seenAutomationIds: ["auto-0", "auto-1", "auto-2"],
    });
  });

  it("the caused-runs rate guard applies to it", async () => {
    sessionRow = {
      playbookId: null,
      metadata: { automationChainContext: stampOfRunAt(1) },
    };
    rateCount = MAX_CAUSED_RUNS_PER_OBJECT;
    await handleAutomationTriggerMatch({ data: { ...RUN_SESSION_WRITE } });
    expect(bossSend).not.toHaveBeenCalled();
    expect(runUpdates).toContainEqual(
      expect.objectContaining({
        status: "skipped",
        errorMessage: "ran_too_often_on_this_record",
      })
    );
  });

  it("CONTROL: the same write in a session with no stamp is a person's own, never limited", async () => {
    sessionRow = { playbookId: null, metadata: {} };
    rateCount = MAX_CAUSED_RUNS_PER_OBJECT + 5;
    await handleAutomationTriggerMatch({ data: { ...RUN_SESSION_WRITE } });
    expect(bossSend).toHaveBeenCalledTimes(1);
    const [, payload] = bossSend.mock.calls[0] as [string, RunJob];
    expect(payload.cause.depth).toBe(1);
  });

  it("a run at the cap: its session's writes start nothing", async () => {
    sessionRow = {
      playbookId: null,
      metadata: { automationChainContext: stampOfRunAt(3) },
    };
    await handleAutomationTriggerMatch({ data: { ...RUN_SESSION_WRITE } });
    expect(bossSend).not.toHaveBeenCalled();
  });
});
