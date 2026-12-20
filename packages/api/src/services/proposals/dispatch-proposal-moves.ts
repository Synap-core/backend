/**
 * DELIVER A PROPOSAL'S MOVE NOW, after its commit (live finding, wave 3).
 *
 * Every proposal status move owes its `proposal` transition in the same
 * statement as the write (`transitionProposal`, @synap/database), and the
 * sweeper delivers it: a withdrawal's fact reached the timeline about two
 * minutes later (proposal 94609d2e). A door that moved a proposal OUTSIDE any
 * transaction (the write is committed when its await returns) hands the
 * moves it just owed to the delivery here, as the status-move door does
 * (`dispatchLifecycleTransition`). The sweeper stays the floor: a delivery
 * that fails here is left owed, and never fails the caller.
 *
 * Read by the subject index (0374, `coalesce(subjectId, entityId)`), the
 * still-owed rows only, owed since `since` (bounded in time).
 */
import {
  and,
  db,
  drizzleSql,
  gte,
  inArray,
  isNull,
  lifecycleTransitionOutbox,
} from "@synap/database";
import { dispatchLifecycleTransition } from "@synap/events";

export async function dispatchProposalMoves(
  proposalIds: readonly string[],
  since: Date
): Promise<void> {
  if (proposalIds.length === 0) return;
  const t = lifecycleTransitionOutbox.transition;
  try {
    const owed = await db
      .select({ id: lifecycleTransitionOutbox.transitionId })
      .from(lifecycleTransitionOutbox)
      .where(
        and(
          inArray(
            drizzleSql<string>`coalesce(${t}->>'subjectId', ${t}->>'entityId')`,
            [...proposalIds]
          ),
          drizzleSql`${t}->>'subjectType' = 'proposal'`,
          isNull(lifecycleTransitionOutbox.emittedAt),
          gte(lifecycleTransitionOutbox.createdAt, since)
        )
      );
    for (const row of owed) await dispatchLifecycleTransition(row.id);
  } catch {
    // The sweeper delivers what this misses.
  }
}
