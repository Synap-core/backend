import { inArray, and, eq, ne } from "drizzle-orm";
import { db } from "@synap/database";
import { notifications } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "proposal-notifications" });

/**
 * An undecided request turned out to be one person's own: its rows leave the
 * bell of everybody else (`owner` null: of everybody). Its person's row stays.
 * Returns whose rows left.
 */
export async function clearRequestFromOtherBells(
  proposalId: string,
  owner: string | null
): Promise<string[]> {
  const left = await db
    .update(notifications)
    .set({ status: "actioned", readAt: new Date() })
    .where(
      and(
        eq(notifications.sourceType, "proposal"),
        eq(notifications.sourceId, proposalId),
        owner === null ? undefined : ne(notifications.userId, owner),
        ne(notifications.status, "actioned")
      )
    )
    .returning({ userId: notifications.userId });
  return [...new Set(left.map((row) => row.userId))];
}

/**
 * A proposal's notification rows leave the bell the moment the proposal stops
 * being decidable — approved, rejected, or expired. ONE door for all three:
 * the approve path had this and reject did not, so a rejected proposal's
 * "Approve / Reject" notification stayed unread forever and the bell count
 * drifted from the decisions count.
 *
 * After a status move, `settle-proposal-effect.ts` is what calls this (owed
 * with the move, retried). The other callers are a counted list that only
 * shrinks (tripwire `proposal-settle-one-caller`).
 *
 * Never rejects, so an un-awaited call cannot break a proposal flow; the
 * settle effect passes `rethrow` so a failed write is retried. A row already
 * actioned is left as it is.
 */
export function markProposalNotificationsActioned(
  proposalIds: readonly string[],
  opts: { rethrow?: boolean } = {}
): Promise<void> {
  if (proposalIds.length === 0) return Promise.resolve();
  return db
    .update(notifications)
    .set({ status: "actioned", readAt: new Date() })
    .where(
      and(
        eq(notifications.sourceType, "proposal"),
        inArray(notifications.sourceId, [...proposalIds]),
        ne(notifications.status, "actioned")
      )
    )
    .then(() => {
      logger.debug(
        { count: proposalIds.length },
        "Proposal notifications marked as actioned"
      );
    })
    .catch((err) => {
      logger.warn(
        { err, count: proposalIds.length },
        "Failed to mark proposal notifications as actioned"
      );
      if (opts.rethrow) throw err;
    });
}
