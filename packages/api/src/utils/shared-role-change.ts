/**
 * WHO CHANGES A SHARED ROLE. `lead`, `client`, `partner` and the like are kept
 * once for the whole pod: the row names no space, so no seat could decide, and
 * only whoever added one (or a pod admin) could move it. Founder, 25 Dec 2026:
 * whoever may edit in a space that uses the role may change it and move it.
 *
 * Only a CHANGE. Taking a role off changes what every one of those spaces
 * sees: it stays `canWriteFacet`'s (`facet-write-gate.ts`), whose answer always
 * holds here too. The role and the record must both be readable by the person
 * (and the calling key), so a seat never reaches a record they cannot open.
 */
import {
  and,
  db,
  eq,
  inArray,
  isNull,
  membershipHolderIds,
  or,
  podMemberWhere,
} from "@synap/database";
import {
  entities,
  entityFacets,
  profiles,
  spaceAccess,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { SPACE_WRITE_ROLES } from "@synap-core/types/workspaces";
import { AccessContext } from "../access/context.js";
import { scopedDb } from "../access/scoped-db.js";
import { canWriteFacet } from "./facet-write-gate.js";

/**
 * The space whose seat lets `userId` change this shared role, or null. The
 * governed gate judges the change THERE, never where the caller stands. Of
 * several, the first of `prefer` that is one, else the oldest.
 */
export async function sharedRoleChangeSpace(
  facetId: string,
  userId: string,
  prefer: ReadonlyArray<string | null | undefined> = []
): Promise<string | null> {
  const access = scopedDb(AccessContext.operator({ userId }));
  const [role] = await db
    .select({ profileId: entityFacets.profileId, home: profiles.workspaceId })
    .from(entityFacets)
    .innerJoin(profiles, eq(profiles.id, entityFacets.profileId))
    .innerJoin(entities, eq(entities.id, entityFacets.entityId))
    .where(
      and(
        eq(entityFacets.id, facetId),
        isNull(entityFacets.workspaceId),
        isNull(entityFacets.deletedAt),
        isNull(entities.deletedAt),
        access.predicate(entityFacets),
        access.predicate(entities)
      )
    )
    .limit(1);
  if (!role) return null;

  const uses = db
    .select({ id: spaceAccess.workspaceId })
    .from(spaceAccess)
    .where(
      and(
        eq(spaceAccess.objectType, "profile"),
        eq(spaceAccess.objectId, role.profileId)
      )
    );
  const edits = db
    .select({ id: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(
      and(
        inArray(workspaceMembers.userId, membershipHolderIds(userId)),
        inArray(workspaceMembers.role, [...SPACE_WRITE_ROLES])
      )
    );
  const spaces = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        isNull(workspaces.archivedAt),
        or(
          inArray(workspaces.id, uses),
          role.home ? eq(workspaces.id, role.home) : undefined
        ),
        inArray(workspaces.id, edits),
        podMemberWhere(userId)
      )
    )
    .orderBy(workspaces.createdAt, workspaces.id);
  const ids = spaces.map((s) => s.id);
  return prefer.find((id) => id && ids.includes(id)) ?? ids[0] ?? null;
}

/** May `userId` change this role's fields or status? */
export async function mayChangeFacet(
  facet: { id: string; userId: string; workspaceId: string | null },
  userId: string
): Promise<boolean> {
  if (await canWriteFacet(facet, userId)) return true;
  if (facet.workspaceId || facet.id) return false;
  return (await sharedRoleChangeSpace(facet.id, userId)) !== null;
}

/**
 * Where the gate judges a change to this role: its own space; for a shared
 * one changed on the strength of a seat, that seat's space; for whoever added
 * it and a pod admin, the caller's lens, as before.
 */
export async function roleChangeGateSpace(
  facet: { id: string; userId: string; workspaceId: string | null },
  userId: string,
  lens: string | null
): Promise<string | null> {
  if (facet.workspaceId) return facet.workspaceId;
  if (await canWriteFacet(facet, userId)) return lens;
  return sharedRoleChangeSpace(facet.id, userId, [lens]);
}
