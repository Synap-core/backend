/**
 * A withdrawal reaches the room too: `emitProposalReviewed` hands it to the
 * decision-line worker (`proposal-reviewed-notify`); a reopen is no decision.
 */
import { describe, it, expect, vi } from "vitest";

const send = vi.hoisted(() => vi.fn(async () => "job"));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send }),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: vi.fn(),
}));

const { emitProposalReviewed } = await import("../apply-approval.js");

describe("emitProposalReviewed: the room's decision line", () => {
  it("is enqueued for a withdrawal, not for a reopen", async () => {
    emitProposalReviewed("p-reopened", null, "reopened", "user-1");
    emitProposalReviewed("p-withdrawn", null, "withdrawn", "user-1");
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls).toEqual([
      [
        "proposal-reviewed-notify",
        { proposalId: "p-withdrawn", status: "withdrawn" },
      ],
    ]);
  });
});
