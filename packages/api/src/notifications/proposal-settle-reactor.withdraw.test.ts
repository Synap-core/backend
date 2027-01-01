/**
 * A withdrawal reaches the room too: the settle rule hands it to the
 * decision-line worker (`proposal-reviewed-notify`), as an approval or a
 * rejection is; a reopen moves back to pending, so it is no decision and its
 * bell row stays. (Moved here from apply-approval's inline path: B3.)
 *
 * The settle is the rule `builtin:decided-proposal-settles`; a
 * move reaches it as the reactions job hands it over (its plan, then its
 * apply), no longer as a fan-out payload. Same assertions.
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
vi.mock(
  "./mark-proposal-notifications-actioned.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    markProposalNotificationsActioned: marked,
  })
);

const { settleProposalReactionEffect } =
  await import("../services/reactions/settle-proposal-effect.js");
const { BUILT_IN_REACTIONS, reactionMatches } =
  await import("@synap/jobs/utils/reactions.js");
const { PROPOSAL_SETTLE_REACTION_ID } =
  await import("@synap/jobs/utils/reactions/built-ins/proposals.js");
const { proposalStatusCategory } = await import("@synap-core/types/units");

const RULE = BUILT_IN_REACTIONS.find(
  (r) => r.id === PROPOSAL_SETTLE_REACTION_ID
)!;

function move(to: string) {
  return {
    subjectType: "proposal",
    subjectId: `p-${to}`,
    transitionId: `t-${to}`,
    to,
    category: proposalStatusCategory(to),
    userId: "u1",
  } as unknown as Parameters<typeof settleProposalReactionEffect.plan>[0];
}

/** The move as the reactions job hands it to the rule: plan, then apply. */
async function deliver(
  to: string,
  boss: { send: (...a: never[]) => Promise<unknown> }
): Promise<void> {
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = boss;
  const t = move(to);
  if (!reactionMatches(RULE, t)) return;
  for (const w of await settleProposalReactionEffect.plan(t, RULE)) {
    await settleProposalReactionEffect.apply(w, {
      transition: t,
      reaction: RULE,
      cause: {
        transitionId: t.transitionId,
        chainId: t.transitionId,
        depth: 1,
      },
    });
  }
}

describe("the proposal settle rule: the room's decision line", () => {
  beforeEach(() => marked.mockClear());

  it("is enqueued for a withdrawal, and its bell row is actioned", async () => {
    status.value = "withdrawn";
    const send = vi.fn(
      async (_queue: string, _data: unknown, _opts?: unknown) => "job"
    );
    await deliver("withdrawn", { send } as never);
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
    await deliver("pending", { send } as never);
    expect(marked).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
