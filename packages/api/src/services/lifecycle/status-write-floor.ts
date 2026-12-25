/**
 * The WRITE floor of a status move (`moveStatus`): the floor the update doors
 * apply, in one place, so a door that accepts a subject on READ visibility
 * (a session's subject) can never move a status its caller could not write.
 */
import { db, and, eq, isNull } from "@synap/database";
import { entities, entityFacets } from "@synap/database/schema";
import {
  mayChangeFacet,
  roleChangeGateSpace,
} from "../../utils/shared-role-change.js";
import { mayWorkOnRecord } from "../../utils/record-write-rule.js";
import { entityWriteVisibleWhere } from "../../routers/entities/helpers.js";

/**
 * May `userId` write the thing this move targets? A ROLE's status is the
 * facet's (`mayChangeFacet` — the `entities.updateFacet` gate); a KIND's is the
 * entity's (`entityWriteVisibleWhere` — the `entities.update` gate), and in no
 * space its owner's or a project editor's (`mayWorkOnRecord`).
 */
export async function mayWriteStatusTarget(
  target: { entityId: string; facetId: string | null },
  userId: string
): Promise<boolean> {
  if (target.facetId) {
    const [facet] = await db
      .select({
        id: entityFacets.id,
        userId: entityFacets.userId,
        workspaceId: entityFacets.workspaceId,
      })
      .from(entityFacets)
      .where(eq(entityFacets.id, target.facetId))
      .limit(1);
    return Boolean(facet) && (await mayChangeFacet(facet!, userId));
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
  return row.workspaceId !== null || (await mayWorkOnRecord(row, userId));
}

/** Where the gate judges a move of a shared role's status. */
export async function statusGateSpace(
  facetId: string,
  userId: string,
  lens: string | null
): Promise<string | null> {
  const [facet] = await db
    .select({
      id: entityFacets.id,
      userId: entityFacets.userId,
      workspaceId: entityFacets.workspaceId,
    })
    .from(entityFacets)
    .where(eq(entityFacets.id, facetId))
    .limit(1);
  return facet ? roleChangeGateSpace(facet, userId, lens) : lens;
}
