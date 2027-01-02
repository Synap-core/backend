/**
 * Where a request stands, as its review draws it. Its own small module: the
 * short confirm window reads it without loading the whole review card.
 */

import { isProposalUndecided } from "@synap-core/types/proposals/attention";
import { proposalExpiresAt, proposalLapsed } from "../../_lib/proposal-expiry";

/**
 * Can a reviewer still decide it? The one predicate (`isProposalUndecided`:
 * pending, or an approval that failed); everything else is terminal.
 */
export function isActionable(status: string): boolean {
  return isProposalUndecided(status);
}

/**
 * The status the review draws: a pending proposal whose moment passed is
 * Expired — history, with no Approve — even before the pod's expiry sweep
 * writes it (`proposal-expiry.ts`).
 */
export function reviewStatus(
  p: { status?: unknown; createdAt?: unknown; lifetimeHours?: unknown },
  now: number = Date.now()
): string {
  const status = String(p.status ?? "pending");
  if (status !== "pending") return status;
  const at =
    typeof p.createdAt === "string" || p.createdAt instanceof Date
      ? p.createdAt
      : null;
  const lifetime = typeof p.lifetimeHours === "number" ? p.lifetimeHours : null;
  return proposalLapsed(proposalExpiresAt(at, lifetime), now)
    ? "expired"
    : status;
}
