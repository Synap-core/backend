/**
 * What a person who may read something but not change it is told. "Not found"
 * is for somebody who cannot read it: said to a reader, it is untrue, and in a
 * playbook step it hid why the status stayed where it was. Read through the
 * access registry inside the calling key's grant, so nothing is confirmed to
 * anybody who could not open it.
 */
import { and, db, eq, isNull } from "@synap/database";
import { entities, entityFacets } from "@synap/database/schema";
import { AccessContext } from "../access/context.js";
import { scopedDb } from "../access/scoped-db.js";

type RoleAct = "change" | "take off";

/**
 * Why `userId` may not `act` on this role, or null when they cannot read it
 * (the caller then says "not found").
 */
export async function readOnlyRoleReason(
  facet: { id: string; workspaceId: string | null },
  userId: string,
  act: RoleAct = "change"
): Promise<string | null> {
  const [row] = await db
    .select({ id: entityFacets.id })
    .from(entityFacets)
    .where(
      and(
        eq(entityFacets.id, facet.id),
        isNull(entityFacets.deletedAt),
        scopedDb(AccessContext.operator({ userId })).predicate(entityFacets)
      )
    )
    .limit(1);
  if (!row) return null;
  // Who may: the write gates' own rules (`facet-write-gate.ts`, and for a
  // change of a shared role `shared-role-change.ts`).
  const who = facet.workspaceId
    ? "the person who added it, or somebody who can edit in its space"
    : act === "change"
      ? "the person who added it, or somebody who can edit in a space that uses it"
      : "the person who added it, or a pod admin";
  return act === "change"
    ? `You can read this role but not change it. Ask ${who}.`
    : `You can read this role but not take it off. Ask ${who}.`;
}

/** The same for a record's own status. */
export async function readOnlyStatusReason(
  target: { entityId: string; facetId: string | null },
  userId: string
): Promise<string | null> {
  if (target.facetId) {
    const [facet] = await db
      .select({ id: entityFacets.id, workspaceId: entityFacets.workspaceId })
      .from(entityFacets)
      .where(eq(entityFacets.id, target.facetId))
      .limit(1);
    return facet ? readOnlyRoleReason(facet, userId) : null;
  }
  const [row] = await db
    .select({ id: entities.id, workspaceId: entities.workspaceId })
    .from(entities)
    .where(
      and(
        eq(entities.id, target.entityId),
        isNull(entities.deletedAt),
        scopedDb(AccessContext.operator({ userId })).predicate(entities)
      )
    )
    .limit(1);
  if (!row) return null;
  return row.workspaceId
    ? "You can read this record but not change its status. Ask somebody who can edit in its space."
    : "You can read this record but not change its status. Ask the person it belongs to.";
}
