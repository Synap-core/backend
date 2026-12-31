/**
 * The ONE ordered `proposal.created` attention door.
 *
 * ── THE DEFECT THIS EXISTS TO CLOSE ────────────────────────────────────────
 * A pod-wide proposal is notified TWICE, by two arms that are both correct in
 * isolation:
 *
 *   1. the WRITER calls `notifyPodWideProposal` directly, and
 *   2. the `builtin:pod-wide-proposal-told` rule lands in the SAME helper off
 *      the writer's `proposal.created` fact (that rule exists so a writer
 *      in `@synap/jobs`, which cannot import this package, is notified at all).
 *
 * `notifyPodWideProposal` carries a durable idempotency guard keyed on
 * `(sourceType, sourceId, type, userId)`, and that guard is correct for any
 * ORDER — but not for SIMULTANEITY. When both arms are started un-awaited they
 * each run the guard's SELECT before either INSERT commits, both see nothing,
 * and both write. Observed live on 2026-09-12: two bell rows 5 ms apart, on a
 * `dev.plan_approval` and again on a peer's.
 *
 * The fix is sequencing, not a new guard: run the direct fan-out to COMPLETION
 * first, then deliver the owed fact, so the rule has a row to find. The
 * durable guard is still what makes it safe; this only stops the arms racing.
 *
 * The fact itself is OWED by `insertPendingProposal`, in the insert's
 * transaction: nothing here emits it, so no writer can lose it. Delivering it
 * here only keeps the order and the latency; the outbox listener delivers a
 * fact this misses (a fan-out slower than its age floor is the one window in
 * which the two arms can still meet).
 *
 * ── WHY A HELPER RATHER THAN THE SAME FIX FIVE TIMES ───────────────────────
 * Five writers file pod-wide proposals (`permission-check`'s
 * `notifyProposalCreated`, and the four governance recommenders/wardens). Each
 * had its own `void notifyPodWideProposal(...)` + emit pair, and an ordering rule copied five times is a rule that will be half-true
 * within a release. `notify-pod-wide-proposal-ordering.tripwire.test.ts` derives
 * the caller set by scanning source and fails if any file other than this one
 * calls `notifyPodWideProposal` directly.
 */

import { db, listUndeliveredOwedOf } from "@synap/database";
import { dispatchOwed } from "@synap/events";
import { createLogger } from "@synap-core/core";
import { notifyPodWideProposal } from "./notify-pod-wide-proposal.js";

const logger = createLogger({ module: "notify-proposal-created-ordered" });

/** The pod-wide fan-out's arguments — see `notifyPodWideProposal`. */
export interface PodWideProposalNotification {
  proposalId: string;
  /** Already-composed `${targetType}.${proposalType}` label. */
  proposalType: string;
  description?: string;
  agentUserId?: string;
  /** The session the proposal was filed in. */
  sessionId?: string | null;
  /** The one person a personal request is told to, instead of the admins. */
  onlyFor?: string | null;
}

export async function notifyProposalCreatedOrdered(opts: {
  /**
   * The pod-wide fan-out, or `null` when there is nothing to fan out: a
   * WORKSPACE-scoped proposal (its attention is `NotificationService.from
   * Proposal`, and the rule plans nothing for those), or a dedup hit whose
   * row already notified when it was first filed.
   */
  podWide: PodWideProposalNotification | null;
  /**
   * The proposal whose owed `proposal.created` to deliver AFTER the fan-out
   * (a dedup hit owed nothing: there is nothing left to deliver).
   */
  proposalId: string;
}): Promise<void> {
  // AWAITED, and first. That is the whole ordering rule. `notifyPodWideProposal`
  // never throws (it logs its own failures non-fatally), so this cannot fail the
  // caller's write.
  if (opts.podWide) await notifyPodWideProposal(opts.podWide);

  // Not awaited: the fact is durable already, only its latency rides on this.
  void deliverOwedCreated(opts.proposalId);
}

/** Deliver a proposal's owed `proposal.created` now. Never throws. */
export async function deliverOwedCreated(proposalId: string): Promise<void> {
  try {
    const ids = await listUndeliveredOwedOf(
      db,
      `proposal:${proposalId}`,
      "proposal.created.completed"
    );
    if (ids.length > 0) await dispatchOwed(ids);
  } catch (err) {
    logger.warn(
      { err, proposalId },
      "proposal.created not delivered inline — left owed for the outbox"
    );
  }
}
