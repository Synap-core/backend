/**
 * Delivering a proposal's owed move. What follows a decision (the bell rows
 * actioned, the room told) is the `settle_proposal` effect of
 * `builtin:decided-proposal-settles` (`services/reactions/settle-proposal-effect.ts`).
 */
import { createLogger } from "@synap-core/core";
import { db, listUndeliveredTransitionsOf } from "@synap/database";
import { dispatchLifecycleTransition } from "@synap/events";

const logger = createLogger({ module: "proposal-settle-reactor" });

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
