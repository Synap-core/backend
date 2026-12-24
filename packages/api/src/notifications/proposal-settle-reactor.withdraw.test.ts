/**
 * A withdrawal reaches the room too: the settle reactor hands it to the
 * decision-line worker (`proposal-reviewed-notify`), as an approval or a
 * rejection is; a reopen moves back to pending, so it is no decision and its
 * bell row stays. (Moved here from apply-approval's inline path: B3.)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const status = vi.hoisted(() => ({ value: "withdrawn" as string }));
const marked = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [{ status: status.value }] }),
      }),
    }),
  },
}));
vi.mock("@synap/jobs/workers/proposal-reviewed-notifier.js", () => ({
  PROPOSAL_REVIEWED_NOTIFY_QUEUE: "proposal-reviewed-notify",
}));
vi.mock("./mark-proposal-notifications-actioned.js", () => ({
  markProposalNotificationsActioned: marked,
}));

const { proposalSettleReactor } = await import("./proposal-settle-reactor.js");

function move(to: string) {
  return {
    subjectType: "proposal",
    subjectId: `p-${to}`,
    action: "transition",
    data: { to, transitionId: `t-${to}` },
  } as unknown as Parameters<typeof proposalSettleReactor.handler>[0];
}

describe("proposal-settle reactor: the room's decision line", () => {
  beforeEach(() => marked.mockClear());

  it("is enqueued for a withdrawal, and its bell row is actioned", async () => {
    status.value = "withdrawn";
    const send = vi.fn(
      async (_queue: string, _data: unknown, _opts?: unknown) => "job"
    );
    await proposalSettleReactor.handler(move("withdrawn"), {
      boss: { send },
    } as never);
    expect(marked).toHaveBeenCalledWith(["p-withdrawn"], { rethrow: true });
    expect(send.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [
        "proposal-reviewed-notify",
        { proposalId: "p-withdrawn", status: "withdrawn" },
      ],
    ]);
  });

  it("does nothing for a reopen (back to pending)", async () => {
    status.value = "pending";
    const send = vi.fn(
      async (_queue: string, _data: unknown, _opts?: unknown) => "job"
    );
    await proposalSettleReactor.handler(move("pending"), {
      boss: { send },
    } as never);
    expect(marked).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
