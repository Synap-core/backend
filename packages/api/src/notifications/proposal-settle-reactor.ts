/**
 * What follows a proposal's decision, as reactions on its move (plan c6c94b76,
 * B3). `proposal.transition.completed` is owed in the same statement as the
 * move (`transitionProposal`), so neither follow-up can be silently missed:
 *
 *   a move to a decided state  → its bell rows are actioned;
 *   approved, rejected or withdrawn → the channel it came from is told
 *                                (`proposal-reviewed-notify`, one job per move).
 *
 * A failure throws, so the fan-out records this reactor as undelivered and the
 * sweeper retries it. A redelivery changes nothing: an actioned row is left as
 * it is, and the job's id is derived from the move.
 */
import { createLogger } from "@synap-core/core";
import {
  db,
  eq,
  listUndeliveredTransitionsOf,
  proposals,
} from "@synap/database";
import {
  dispatchLifecycleTransition,
  factJobId,
  registerReactor,
  type Reactor,
} from "@synap/events";
import { PROPOSAL_REVIEWED_NOTIFY_QUEUE } from "@synap/jobs/workers/proposal-reviewed-notifier.js";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import { markProposalNotificationsActioned } from "./mark-proposal-notifications-actioned.js";

const logger = createLogger({ module: "proposal-settle-reactor" });

export const proposalSettleReactor: Reactor = {
  id: "proposal-settle",
  match: (payload) =>
    payload.subjectType === "proposal" && payload.action === "transition",
  async handler(payload, { boss }) {
    const d: Record<string, unknown> = payload.data ?? {};
    const to = typeof d.to === "string" ? d.to : null;
    const transitionId =
      typeof d.transitionId === "string" ? d.transitionId : null;
    if (!to || !transitionId || isProposalUndecided(to)) return;
    const proposalId = payload.subjectId;
    // Read now, not from the move: a late delivery of a decision that was
    // reopened (or whose approval then failed) must leave its bell row.
    const [row] = await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, proposalId))
      .limit(1);
    if (row && isProposalUndecided(row.status)) return;
    await markProposalNotificationsActioned([proposalId], { rethrow: true });
    // A withdrawal is told to the room too (no agent waits on it); a reopen is
    // undecided, so it never reaches here and its bell row stays.
    if (to !== "approved" && to !== "rejected" && to !== "withdrawn") return;
    await boss.send(
      PROPOSAL_REVIEWED_NOTIFY_QUEUE,
      { proposalId, status: to },
      {
        id: factJobId(
          transitionId,
          proposalSettleReactor.id,
          PROPOSAL_REVIEWED_NOTIFY_QUEUE,
          0
        ),
      }
    );
  },
};

/**
 * Deliver a proposal's owed move right after the door that made it, so the bell
 * clears now and not at the next sweep. Never throws: what fails stays owed.
 */
export async function deliverOwedProposalMove(
  proposalId: string
): Promise<void> {
  try {
    for (const id of await listUndeliveredTransitionsOf(db, proposalId)) {
      await dispatchLifecycleTransition(id);
    }
  } catch (err) {
    logger.warn(
      { err, proposalId },
      "proposal move not delivered inline — left owed for the sweeper"
    );
  }
}

let registered = false;

/** Register the reactor, in every process role. Idempotent. */
export function registerProposalSettleReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(proposalSettleReactor);
}
