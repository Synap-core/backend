/**
 * The WRITE floor of a status move (`moveStatus`): the floor the update doors
 * apply, in one place, so a door that accepts a subject on READ visibility
 * (a session's subject) can never move a status its caller could not write.
 */
import { db, and, eq, isNull } from "@synap/database";
import { entities, entityFacets } from "@synap/database/schema";
import { canWriteFacet } from "../../utils/facet-write-gate.js";
import {
  mayWorkOnRecord,
  spaceToWorkFrom,
} from "../../utils/record-write-rule.js";
import { entityWriteVisibleWhere } from "../../routers/entities/helpers.js";

/** They may, and `space` decides (null: where it always has, the door's lens). */
export type StatusWrite = { space: string | null };

/**
 * May `userId` write the thing this move targets? A lead's or a client's is
 * also whoever may edit in a space that uses it: the move is decided there
 * (`spaceToWorkFrom`). Null: they may not.
 */
export async function statusWriteFrom(
  target: { entityId: string; facetId: string | null },
  userId: string,
  lookedFrom: string | null
): Promise<StatusWrite | null> {
  if (await mayWriteStatusTarget(target, userId)) return { space: null };
  const space = target.facetId
    ? await spaceToWorkFrom(
        target.entityId,
        userId,
        "role.change",
        lookedFrom,
        target.facetId
      )
    : await spaceToWorkFrom(
        target.entityId,
        userId,
        "record.status",
        lookedFrom
      );
  return space ? { space } : null;
}

/**
 * The floor without that: a ROLE's status is the facet's
 * (`canWriteFacet` — the `entities.updateFacet` gate); a KIND's is the
 * entity's (`entityWriteVisibleWhere` — the `entities.update` gate), and in no
 * space its owner's or a project editor's (`mayWorkOnRecord`).
 */
async function mayWriteStatusTarget(
  target: { entityId: string; facetId: string | null },
  userId: string
): Promise<boolean> {
  if (target.facetId) {
    const [facet] = await db
      .select({
        userId: entityFacets.userId,
        workspaceId: entityFacets.workspaceId,
      })
      .from(entityFacets)
      .where(eq(entityFacets.id, target.facetId))
      .limit(1);
    return (
      Boolean(facet) && (await canWriteFacet(facet!, userId, "role.change"))
    );
  }
  const [row] = await db
    .select({
      id: entities.id,
      userId: entities.userId,
      workspaceId: entities.workspaceId,
    })
    .from(entities)
    .where(
      and(
        eq(entities.id, target.entityId),
        isNull(entities.deletedAt),
        entityWriteVisibleWhere(userId)
      )
    )
    .limit(1);
  if (!row) return false;
  // In a space the gate asks the role; in no space nothing else would.
  return (
    row.workspaceId !== null ||
    (await mayWorkOnRecord(row, userId, "record.status"))
  );
}
