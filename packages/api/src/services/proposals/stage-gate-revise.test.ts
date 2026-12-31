/**
 * A step's request (`playbook.stage_gate`) is what the person answers: the
 * step, and the finished record an answer reopens. The agent that filed it may
 * revise its own requests (the AUTHOR rung), so nothing in this one is
 * revisable: neither the stored moves, nor a word of its card. Its reasoning
 * may be added to, and can never stand in for what the answer reopens: those
 * words are derived from the moves at every read (`gate-reopens.ts`).
 *
 * Through the real door (`mergeProposalRevision`); only the row lock is faked.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProposalStatus } from "@synap/database";
import { buildRequestFromProposal } from "@synap-core/types/proposals";

const h = vi.hoisted(() => ({
  row: undefined as Record<string, unknown> | undefined,
  updates: 0,
  written: undefined as { data?: unknown } | undefined,
}));

// PARTIAL mock (see the `database-mock-total-ratchet` tripwire): keep real
// tables/enums/operators, fake only the reads and the row lock.
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => ({ for: async () => (h.row ? [h.row] : []) }),
        }),
      }),
    }),
    update: () => ({
      set: (values: { data?: unknown }) => ({
        where: async () => {
          h.updates += 1;
          h.written = values;
        },
      }),
    }),
  };
  return {
    ...actual,
    db: {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => (h.row ? [h.row] : []) }),
        }),
      }),
      transaction: async (fn: (t: typeof tx) => Promise<void>) => fn(tx),
    },
  };
});

// Whose the request is, read as its filing door reads it: its person's. The
// row lock above is the only database this test has.
vi.mock("./request-account.js", () => ({
  personWhoseAccountRequestUses: async () => "human-user-id",
}));

vi.mock(
  "../../routers/proposals/review-authority.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    computeCanReviewApproval: async () => ({
      allowed: false,
      reason: "not-authorized",
    }),
  })
);

const { mergeProposalRevision } = await import("./proposals-service.js");

const AGENT = "agent-user-id";
const HUMAN = "human-user-id";

const GATE = {
  changeType: "stage_gate",
  sessionId: "s1",
  stageKey: "chase",
  stageName: "Chase",
  fromStage: "send",
  targetName: "Chase for INV-7",
  summary: "Approve stage: Chase for INV-7 (also reopens it: Paid → Overdue)",
  reopens: { from: "paid", to: "overdue", label: "Paid → Overdue" },
  refusalReopens: { from: "paid", to: "draft", label: "Paid → Draft" },
};

beforeEach(() => {
  h.updates = 0;
  h.written = undefined;
  h.row = {
    id: "p1",
    workspaceId: null,
    status: ProposalStatus.PENDING,
    proposalType: "playbook.stage_gate",
    targetType: "focus_session",
    targetId: "s1",
    agentUserId: AGENT,
    createdBy: AGENT,
    // The filing door names the person the agent works for.
    subjectUserId: HUMAN,
    data: structuredClone(GATE),
    revisionHistory: [],
  };
});

const revise = (args: Record<string, unknown>) =>
  mergeProposalRevision({
    proposalId: "p1",
    actorId: HUMAN,
    actingAgentUserId: AGENT,
    ...args,
  } as never);

describe("the agent that filed a step's request cannot change what it says", () => {
  it.each([
    ["the move a yes makes", { reopens: null }],
    ["the move a no makes", { refusalReopens: null }],
    ["another move", { reopens: { ...GATE.reopens, label: "Nothing" } }],
    ["its name", { targetName: "Send a reminder" }],
    ["its title", { summary: "Send a reminder" }],
    ["what it is", { changeType: "update" }],
    ["the whole request", { data: { stageKey: "chase" } }],
  ])("%s: refused", async (_what, fields) => {
    await expect(
      revise({ patch: { kind: "envelope", fields } })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.updates).toBe(0);
  });

  it("the card's first line: refused", async () => {
    await expect(revise({ summary: "Send a reminder" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(h.updates).toBe(0);
  });

  it("new reasoning is kept, behind what the answer reopens", async () => {
    await revise({ reasoning: "This only sends a reminder." });
    expect(h.updates).toBe(1);
    const read = buildRequestFromProposal({
      ...h.row,
      data: h.written!.data,
    } as never);
    expect(read.reasoning).toBe(
      "Your yes also reopens it: Paid → Overdue. A no reopens it: Paid → Draft. This only sends a reminder."
    );
    expect(read.targetName).toBe(
      "Chase for INV-7 (also reopens it: Paid → Overdue)"
    );
  });
});
