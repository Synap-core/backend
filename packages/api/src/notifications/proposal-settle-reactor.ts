/**
 * What follows a proposal's decision (plan c6c94b76, B3), as a declared rule
 * on its move (`builtin:decided-proposal-settles`, W1 S2: it was a hand-wired
 * reactor). `proposal.transition.completed` is owed in the same statement as
 * the move (`transitionProposal`), and the reactions job is retried, so
 * neither follow-up can be silently missed:
 *
 *   a move to a decided state  → its bell rows are actioned;
 *   approved, rejected or withdrawn → the channel it came from is told
 *                                (`proposal-reviewed-notify`, one job per move).
 *
 * A failure throws, so the reactions job is retried. A second job changes
 * nothing: an actioned row is left as it is, and the message job's id is
 * derived from the move and this rule (pg-boss keeps one job per id).
 *
 * Queued, not inline: the move's delivery queues one reactions job, so the
 * bell ROW is actioned a job hop (seconds) after the decision. What the person
 * sees is not late: the bell panel removes the item on the review door's own
 * `proposal:reviewed` socket event (`emitProposalReviewed`), sent inline.
 */
import { createLogger } from "@synap-core/core";
import {
  db,
  eq,
  listUndeliveredTransitionsOf,
  proposals,
} from "@synap/database";
import { dispatchLifecycleTransition, factJobId, getBoss } from "@synap/events";
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { PROPOSAL_SETTLE_REACTION_ID } from "@synap/jobs/utils/reactions/built-ins/proposals.js";
import { PROPOSAL_REVIEWED_NOTIFY_QUEUE } from "@synap/jobs/workers/proposal-reviewed-notifier.js";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import { markProposalNotificationsActioned } from "./mark-proposal-notifications-actioned.js";

const logger = createLogger({ module: "proposal-settle-reactor" });

/** The decisions the room is told of (a withdrawal too: no agent waits on it). */
const TOLD_TO_THE_ROOM: ReadonlySet<string> = new Set([
  "approved",
  "rejected",
  "withdrawn",
]);

/**
 * The `settle_proposal` effect: an act on the proposal that moved. Its plan
 * reads the proposal NOW, not the move: a late delivery of a decision that
 * was reopened (or whose approval then failed) leaves its bell row.
 */
export const settleProposalEffect: ReactionEffect = {
  key: "settle_proposal",
  async plan(t) {
    if (t.subjectType !== "proposal" || isProposalUndecided(t.to)) return [];
    // A receipt born `auto_approved` stands for a move under its own id
    // (`bornReceiptTransition`): it is no move, and the reactor this rule
    // replaces never heard it.
    if (t.transitionId === t.subjectId) return [];
    const [row] = await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, t.subjectId))
      .limit(1);
    if (row && isProposalUndecided(row.status)) return [];
    return [
      {
        kind: "act",
        target: { subjectType: "proposal", subjectId: t.subjectId },
        to: "settle_proposal",
        toCategory: t.category,
        expectedFrom: null,
        ownerUserId: t.userId,
        detail: { decided: t.to, transitionId: t.transitionId },
        say: {
          name: "",
          applied: "The decided proposal left your bell.",
        },
      },
    ];
  },
  async apply(write) {
    const proposalId = write.target.subjectId;
    const decided = String(write.detail.decided);
    await markProposalNotificationsActioned([proposalId], { rethrow: true });
    // A reopen is undecided, so it never reaches here and its bell row stays.
    if (TOLD_TO_THE_ROOM.has(decided)) {
      await getBoss().send(
        PROPOSAL_REVIEWED_NOTIFY_QUEUE,
        { proposalId, status: decided },
        {
          id: factJobId(
            String(write.detail.transitionId),
            PROPOSAL_SETTLE_REACTION_ID,
            PROPOSAL_REVIEWED_NOTIFY_QUEUE,
            0
          ),
        }
      );
    }
    return { status: "applied", transitionIds: [] };
  },
};

/**
 * Deliver a proposal's owed move right after the door that made it, so its
 * reactors run now (its reactions job is queued now; the bell row clears a
 * job hop later) and not at the next sweep. Never throws: what fails stays
 * owed.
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
