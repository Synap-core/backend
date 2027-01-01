/**
 * "ACCEPT AN UNVERIFIED FACT": approving records the SAME fact again as a
 * verified one, for the person, and does nothing else (connected sources,
 * wave 1 slice 2). The executor runs for real against a stubbed proposal door;
 * the one writer (`recordObservation`) is the seam under test: the settling of
 * the hold, the slot and the criteria is that writer's reactors' own, covered
 * where they are (hold-resume, waits, merge-sweeper suites).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const recorded: Array<Record<string, unknown>> = [];
let writerResult: { id: string; duplicate?: true } = { id: "evt-keyed" };
const transitions: Array<Record<string, unknown>> = [];
// The status the stubbed door serves for the proposal being approved.
let storedStatus = "pending";
// What the row holds by the time the approval has its lock.
let storedNow: Record<string, unknown> = {};

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      $with: () => ({ as: () => ({}) }),
      with() {
        return this;
      },
      select: () => ({
        from: () => ({
          where: async () => [{ status: storedStatus, ...storedNow }],
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: () => {
            transitions.push(values);
            return {
              returning: async () =>
                storedStatus === "pending" ? [{ id: "p-1" }] : [],
              then: (resolve: (v: unknown) => unknown) => resolve(undefined),
            };
          },
        }),
      }),
    },
  };
});
vi.mock("../../../../services/observations/record-observation.js", () => ({
  recordObservation: async (input: Record<string, unknown>) => {
    recorded.push(input);
    return writerResult;
  },
}));

vi.mock(
  "../../../../services/proposals/item-pack.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    withProposalApplyLock: async (_id: string, fn: () => unknown) => fn(),
  })
);

/** Every space the executor asked for, and the one it is refused in. */
const asked: Array<string | null | undefined> = [];
let refusedIn: string | null = null;
vi.mock("../../written-space.js", () => ({
  assertMayWriteInSpace: async (
    _proposal: unknown,
    _userId: string,
    space: string | null | undefined
  ) => {
    asked.push(space);
    if (space && space === refusedIn) throw new Error("no seat there");
  },
}));

import { proposalExecRegistry } from "../../execution-registry.js";
import type { ProposalExecutorArgs } from "../../execution-registry.js";
import { registerObservationAcceptExecutors } from "../observation-accept.js";

const KEY = "dev.pr_merged:synap-core/backend#7@2026-12-21T10:00:00.000Z";
const OCCURRED = "2026-12-21T10:00:00.000Z";

function args(
  data: Record<string, unknown>,
  status = "pending"
): ProposalExecutorArgs {
  storedStatus = status;
  return {
    proposal: {
      id: "p-1",
      targetType: "observation",
      targetId: "evt-asserted",
      proposalType: "observation.accept",
      workspaceId: "ws-1",
      sessionId: null,
      projectId: null,
      agentUserId: null,
      sourceMessageId: null,
      subjectUserId: "owner-1",
      data,
    },
    payload: null,
    userId: "owner-1",
    input: { proposalId: "p-1" },
    ctx: {} as ProposalExecutorArgs["ctx"],
    deps: {
      db: null,
      emitProposalReviewed: () => {},
      reportProposalOutcome: () => {},
      stampProjectMembership: async () => {},
      resolveMessagingAccountForPlatform: async () => null,
    } as unknown as ProposalExecutorArgs["deps"],
  } as unknown as ProposalExecutorArgs;
}

const stored = (over: Record<string, unknown> = {}) => ({
  unverifiedFact: KEY,
  observation: {
    type: "dev.pr_merged",
    subjectRef: "Synap-core/backend#7",
    subjectType: "observation",
    data: { repo: "Synap-core/backend", number: 7, intoDefault: true },
    occurredAt: OCCURRED,
    workspaceId: "ws-1",
    ...over,
  },
});

const run = (a: ProposalExecutorArgs) =>
  proposalExecRegistry
    .resolveExact("observation/observation.accept")!
    .execute(a);

beforeEach(() => {
  recorded.length = 0;
  asked.length = 0;
  refusedIn = null;
  transitions.length = 0;
  writerResult = { id: "evt-keyed" };
  storedNow = {};
  proposalExecRegistry._reset();
  registerObservationAcceptExecutors();
});
afterEach(() => proposalExecRegistry._reset());

describe("observation/observation.accept", () => {
  it("is registered under its door key", () => {
    expect(
      proposalExecRegistry.resolveExact("observation/observation.accept")
    ).toBeDefined();
  });

  it("asks for the space the fact names, before it records it", async () => {
    refusedIn = "ws-2";
    await expect(run(args(stored({ workspaceId: "ws-2" })))).rejects.toThrow(
      "no seat there"
    );
    expect(recorded).toEqual([]);
    expect(transitions).toEqual([]);

    await run(args(stored()));
    expect(asked).toEqual(["ws-2", "ws-1"]);
    expect(recorded).toHaveLength(1);
  });

  it("re-records the same fact as the owner at trust keyed, on the same key", async () => {
    const result = await run(args(stored()));
    expect(result).toMatchObject({
      success: true,
      effect: { applied: "verified", rows: 1, ids: ["evt-keyed"] },
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      type: "dev.pr_merged",
      subjectRef: "Synap-core/backend#7",
      userId: "owner-1",
      workspaceId: "ws-1",
      trust: "keyed",
      acceptedProposalId: "p-1",
      data: { repo: "Synap-core/backend", number: 7 },
    });
    // The time is kept because the claim's key carried it.
    expect((recorded[0]!.occurredAt as Date).toISOString()).toBe(OCCURRED);
    expect(transitions[0]).toMatchObject({ reviewedBy: "owner-1" });
  });

  it("a co-member's approval is refused, recording nothing", async () => {
    const a = args(stored());
    await expect(run({ ...a, userId: "co-member" })).rejects.toThrow(
      /Only the person/
    );
    expect(recorded).toHaveLength(0);
    expect(transitions).toHaveLength(0);
  });

  it("records with an explicit null grant, never the approver's", async () => {
    await run(args(stored()));
    expect(recorded[0]).toHaveProperty("grant", null);
  });

  it("records WITHOUT a time when the claim's key had none (an untimed post)", async () => {
    await run(
      args({
        ...stored(),
        unverifiedFact: "dev.pr_merged:synap-core/backend#7",
      })
    );
    expect(recorded[0]).not.toHaveProperty("occurredAt");
  });

  it("a copy the pod already held verified records nothing and says so", async () => {
    writerResult = { id: "evt-prior", duplicate: true };
    expect(await run(args(stored()))).toMatchObject({
      success: true,
      effect: { applied: "none" },
    });
  });

  it("an already approved request moves nothing a second time and says so", async () => {
    const result = await run(args(stored(), "approved"));
    expect(result).toMatchObject({ success: true, alreadyApproved: true });
    expect(transitions).toHaveLength(1);
  });

  it("a request that names no fact is refused, recording nothing", async () => {
    await expect(run(args({ unverifiedFact: KEY }))).rejects.toThrow(/no fact/);
    expect(recorded).toHaveLength(0);
  });
});

describe("a list of facts", () => {
  const item = (number: number) => ({
    ref: `dev.pr_merged:synap-core/backend#${number}`,
    key: `dev.pr_merged:synap-core/backend#${number}@${OCCURRED}`,
    name: `Synap-core/backend#${number} merged`,
    observation: stored({
      data: { repo: "Synap-core/backend", number, intoDefault: true },
    }).observation,
  });
  const list = (over: Record<string, unknown> = {}) => ({
    items: [item(7), item(8)],
    ...over,
  });

  it("records each as the owner at trust keyed, except the ones left out", async () => {
    const data = list({
      dispositions: { [item(7).ref]: { status: "reject" } },
    });
    storedNow = { data };
    expect(await run(args(data))).toMatchObject({
      success: true,
      effect: { applied: "verified", rows: 1 },
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      userId: "owner-1",
      trust: "keyed",
      grant: null,
      acceptedProposalId: "p-1",
      data: { number: 8 },
    });
  });

  it("one that joined since the person looked: a conflict, and nothing is recorded", async () => {
    const data = list();
    storedNow = {
      data: { items: [...data.items, item(9)] },
      revisionHistory: [{ at: OCCURRED, by: null }],
    };
    await expect(run(args(data))).rejects.toThrow(/joined this list/);
    expect(recorded).toHaveLength(0);
  });

  it("a co-member's approval is refused, recording nothing", async () => {
    const data = list();
    storedNow = { data };
    await expect(run({ ...args(data), userId: "co-member" })).rejects.toThrow(
      /Only the person/
    );
    expect(recorded).toHaveLength(0);
  });
});
