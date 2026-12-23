/**
 * One in-place approval at a time per request (`proposals.approve`
 * `requireUndecided`, a proposal card's Approve). Its own module so the
 * approve door's per-item code (`approveOneOfMany`) keeps CONFLICT meaning
 * the revision guard alone (tripwire `batch-approve-is-diff-scoped`).
 */

import { TRPCError } from "@trpc/server";

/**
 * The requests an in-place approval (`requireUndecided`, a proposal card) is
 * applying right now, in this API process. The status check cannot see a
 * second press that read the request undecided while the first is still
 * applying it; this does. Not across processes: a pod runs one API.
 */
const inPlaceApprovals = new Set<string>();

/** Claim one request for an in-place approval, or refuse (CONFLICT). */
export function claimInPlaceApproval(proposalId: string): () => void {
  if (inPlaceApprovals.has(proposalId)) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "This proposal is being approved right now. Wait a moment and look again.",
    });
  }
  inPlaceApprovals.add(proposalId);
  return () => inPlaceApprovals.delete(proposalId);
}
