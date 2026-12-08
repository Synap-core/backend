/**
 * THE record an `entity/update` or `entity/delete` acts on must still be
 * there. ONE function for the approval (`executors/entity.ts`, before it
 * replays the door) and the filing check (`can-apply.ts`), so a change to a
 * record that is gone is refused when it is FILED, not first when the person
 * presses Approve (P1, founder 7 Dec 2026; tripwire
 * `filing-and-approval-share-the-check`).
 *
 * NOT_FOUND, which the failure classifier reads as `target_missing` ("what it
 * points at no longer exists"). An id that is not a uuid is left to the door
 * (it says why), and so is a row this read cannot see: no row and a deleted
 * row are the only refusals.
 */

import { TRPCError } from "@trpc/server";
import { db, eq } from "@synap/database";
import { entities } from "@synap/database/schema";
import { isUuid } from "@synap-core/types/property-render";

export const ENTITY_TARGET_GONE_MESSAGE =
  "This record no longer exists (it was deleted), so this change can't apply. Read the record again before asking for a change.";

/** The record id the change names: its payload's `id`, else the row's target. */
export function entityTargetIdOf(
  payload: Record<string, unknown>,
  targetId: string | null | undefined
): string | null {
  const id = typeof payload.id === "string" && payload.id ? payload.id : null;
  return id ?? targetId ?? null;
}

export async function assertEntityTargetLive(args: {
  entityId: string | null;
  /** The reader: the pool, or the filing transaction. */
  database?: Pick<typeof db, "select">;
}): Promise<void> {
  if (!args.entityId || !isUuid(args.entityId)) return;
  const reader = args.database ?? db;
  const [row] = await reader
    .select({ id: entities.id, deletedAt: entities.deletedAt })
    .from(entities)
    .where(eq(entities.id, args.entityId))
    .limit(1);
  if (!row || row.deletedAt)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: ENTITY_TARGET_GONE_MESSAGE,
    });
}
