/**
 * An agent's `retireReason` (why it withdraws a session step) is prose, never
 * the change: two withdrawals of the SAME step hash equal whatever they say,
 * so the 153-style pile of one withdrawal filed again still collapses. A
 * different step still hashes apart.
 */
import { describe, it, expect } from "vitest";
import { computeProposalDedupHash } from "./insert-pending-proposal.js";

const BASE = {
  workspaceId: null,
  targetType: "focus_session",
  targetId: "s1",
  proposalType: "update",
};

describe("computeProposalDedupHash and the withdrawal reason", () => {
  it("ignores the reason: the same withdrawal with other words is the same proposal", () => {
    const bare = computeProposalDedupHash({
      ...BASE,
      data: { id: "s1", retireOutput: "pick-name" },
    });
    const worded = computeProposalDedupHash({
      ...BASE,
      data: {
        id: "s1",
        retireOutput: "pick-name",
        retireReason: "Done in chat",
      },
    });
    const reworded = computeProposalDedupHash({
      ...BASE,
      data: { id: "s1", retireOutput: "pick-name", retireReason: "Not needed" },
    });
    expect(worded).toBe(bare);
    expect(reworded).toBe(bare);
  });

  it("CONTROL: a different step is a different proposal", () => {
    const other = computeProposalDedupHash({
      ...BASE,
      data: {
        id: "s1",
        retireOutput: "other-step",
        retireReason: "Done in chat",
      },
    });
    const bare = computeProposalDedupHash({
      ...BASE,
      data: { id: "s1", retireOutput: "pick-name" },
    });
    expect(other).not.toBe(bare);
  });
});
