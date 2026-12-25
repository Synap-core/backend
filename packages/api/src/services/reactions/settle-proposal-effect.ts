/**
 * The `settle_proposal` effect of `builtin:decided-proposal-settles` (plan
 * c6c94b76, B3): what follows a proposal's decision.
 * `proposal.transition.completed` is owed in the same statement as the move
 * (`transitionProposal`) and the reactions job is retried, so neither
 * follow-up can be silently missed:
 *
 *   a move to a decided state       -> its bell rows are actioned;
 *   approved, rejected or withdrawn -> the channel it came from is told
 *                                      (`proposal-reviewed-notify`, one job per move).
 *
 * A failure throws, so the job retries. A second run changes nothing: an
 * actioned row is left as it is, and the message job's id is derived from the
 * move and this rule (pg-boss keeps one job per id). The bell ROW clears a job
 * hop after the decision; the panel itself drops the item at once, on the
 * review door's `proposal:reviewed` socket event.
 */
import { db, eq, proposals } from "@synap/database";
import { factJobId, getBoss } from "@synap/events";
import {
  targetedReactionEffect,
  type TargetedEffect,
} from "@synap/jobs/utils/reaction-effects.js";
import { isReactionFact } from "@synap/jobs/utils/reactions.js";
import { PROPOSAL_SETTLE_REACTION_ID } from "@synap/jobs/utils/reactions/built-ins/proposals.js";
import { PROPOSAL_REVIEWED_NOTIFY_QUEUE } from "@synap/jobs/workers/proposal-reviewed-notifier.js";
import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";

/** The decisions the room is told of (a withdrawal too: no agent waits on it). */
const TOLD_TO_THE_ROOM: ReadonlySet<string> = new Set([
  "approved",
  "rejected",
  "withdrawn",
]);

/**
 * An act on the proposal that moved. Its plan reads the proposal NOW, not the
 * move: a late delivery of a decision that was reopened (or whose approval
 * then failed) leaves its bell row.
 */
export const settleProposalEffect: TargetedEffect<"settle_proposal"> = {
  key: "settle_proposal",
  async planFor(target, _params, { transition: t }) {
    if (isReactionFact(t) || t.subjectType !== "proposal") return null;
    if (isProposalUndecided(t.to)) return null;
    // A receipt born `auto_approved` stands for a move under its own id
    // (`bornReceiptTransition`): it is no move.
    if (t.transitionId === t.subjectId) return null;
    const [row] = await db
      .select({ status: proposals.status })
      .from(proposals)
      .where(eq(proposals.id, t.subjectId))
      .limit(1);
    if (row && isProposalUndecided(row.status)) return null;
    return {
      kind: "act",
      target,
      to: "settle_proposal",
      toCategory: "active",
      expectedFrom: null,
      ownerUserId: t.userId,
      detail: { decided: t.to, transitionId: t.transitionId },
      say: {
        // A proposal has no name of its own (`readEffectTarget` has no case for it).
        name: "",
        applied: "The decided proposal left your bell.",
      },
    };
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

export const settleProposalReactionEffect =
  targetedReactionEffect(settleProposalEffect);
