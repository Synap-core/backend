/**
 * What a person who may read something but not change it is told. "Not found"
 * is for somebody who cannot read it: said to a reader, it is untrue, and in a
 * playbook step it hid why the status stayed where it was. Read through the
 * access registry inside the calling key's grant, so nothing is confirmed to
 * anybody who could not open it.
 */
import { and, db, eq, isNull } from "@synap/database";
import { entities, entityFacets, profiles } from "@synap/database/schema";
import { AccessContext } from "../access/context.js";
import { scopedDb } from "../access/scoped-db.js";
import { isWorkedOnRole, ownerDecidesMessage } from "./record-write-rule.js";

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
    .select({ role: profiles.slug })
    .from(entityFacets)
    .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
    .where(
      and(
        eq(entityFacets.id, facet.id),
        isNull(entityFacets.deletedAt),
        scopedDb(AccessContext.operator({ userId })).predicate(entityFacets)
      )
    )
    .limit(1);
  if (!row) return null;
  // Who may: the write gate's own rule (`facet-write-gate.ts`), and for a lead
  // or a client the spaces that use it (`record-write-rule.ts`).
  const who = facet.workspaceId
    ? "the person who added it, or somebody who can edit in its space"
    : act === "change" && isWorkedOnRole(row.role)
      ? "the person who added it, somebody who can edit in a space that uses it, or a pod admin"
      : "the person who added it, or a pod admin";
  return act === "change"
    ? `You can read this role but not change it. Ask ${who}.`
    : `You can read this role but not take it off. Ask ${who}.`;
}

/** The same for the record itself: its name, description and fields. */
export async function readOnlyRecordReason(
  recordId: string,
  userId: string
): Promise<string | null> {
  const [row] = await db
    .select({ userId: entities.userId, workspaceId: entities.workspaceId })
    .from(entities)
    .where(
      and(
        eq(entities.id, recordId),
        isNull(entities.deletedAt),
        scopedDb(AccessContext.operator({ userId })).predicate(entities)
      )
    )
    .limit(1);
  if (!row) return null;
  return row.workspaceId === null
    ? ownerDecidesMessage(row, userId)
    : "You can read this record but not change it. Ask somebody who can edit in its space.";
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
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        eq(entities.id, target.entityId),
        isNull(entities.deletedAt),
        scopedDb(AccessContext.operator({ userId })).predicate(entities)
      )
    )
    .limit(1);
  return row ? "You can read this record but not change its status." : null;
}
