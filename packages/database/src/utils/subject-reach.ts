/**
 * CAN A RUN IN A SPACE BE ABOUT THIS THING? A thing with no space, or of the
 * run's own space, can. One kept in ANOTHER space can too when that space
 * knows it by role: its kind is pod-wide (a person, a company), or it wears a
 * role the run's space uses. "Naming a space when saving a company" keeps it
 * there, and it is still the same company in every space.
 *
 * It opens nothing: such a thing is usable only when everybody of the run's
 * space already reads it, where it is kept or by a role stamped here. Kept in
 * a space some of them cannot read, it is `private`: said to a person who
 * reads it, never to another.
 *
 * Whether the thing is of the playbook's subject kind or role is judged after
 * this, by `assertRunSubjectMatchesPlaybook` (@synap/api).
 */
import { and, eq, isNull, ne } from "drizzle-orm";
import type { db as Db } from "../client-pg.js";
import { entityFacets } from "../schema/entity-facets.js";
import { profiles } from "../schema/profiles.js";
import { users } from "../schema/users.js";
import { workspaceMembers, workspaces } from "../schema/workspaces.js";
import { podSharedFacetForSpacesWhere } from "./facet-visibility.js";
import { usableInSpace } from "./usable-in-space.js";
import { userVisibleWhere } from "./user-visible-where.js";

export type SubjectReach =
  | "usable"
  /** The person reads it; somebody of the run's space does not. */
  | "private"
  /** Another space's own, or the person cannot read it. */
  | "elsewhere";

/** The people of a space: who holds a member row, and them with its owner. */
async function peopleOf(
  database: Pick<typeof Db, "select">,
  workspaceId: string
): Promise<{ members: Set<string>; all: Set<string> }> {
  const [members, owners] = await Promise.all([
    // An agent holds no seat: it acts through its person's.
    database
      .select({ id: workspaceMembers.userId })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          ne(users.userType, "agent")
        )
      ),
    database
      .select({ id: workspaces.ownerId })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId)),
  ]);
  const ids = (rows: Array<{ id: string | null }>) =>
    new Set(rows.flatMap((r) => (r.id ? [r.id] : [])));
  return { members: ids(members), all: ids([...members, ...owners]) };
}

export async function subjectReachInSpace(
  database: Pick<typeof Db, "select">,
  input: {
    entity: {
      id: string;
      type: string;
      profileId: string | null;
      workspaceId: string | null;
    };
    /** The run's space; null = a run in no space. */
    workspaceId: string | null;
    /** The person the run is for. */
    userId: string;
  }
): Promise<SubjectReach> {
  const { entity, workspaceId, userId } = input;
  if (usableInSpace({ ...entity, sharedWith: null }, workspaceId))
    return "usable";
  if (!workspaceId || !entity.workspaceId) return "elsewhere";

  const { members, all: here } = await peopleOf(database, workspaceId);

  const wears = (where: Parameters<typeof and>[0]) =>
    database
      .select({ id: entityFacets.id })
      .from(entityFacets)
      .where(
        and(
          eq(entityFacets.entityId, entity.id),
          isNull(entityFacets.deletedAt),
          where
        )
      )
      .limit(1);
  // A role stamped here: every member reads its wearer (`facetLensMemberWhere`:
  // by a member row, so an owner without one does not).
  if (
    members.has(userId) &&
    (await wears(eq(entityFacets.workspaceId, workspaceId))).length > 0
  )
    return "usable";

  const [kind] = await database
    .select({ entityScope: profiles.entityScope })
    .from(profiles)
    .where(
      entity.profileId
        ? eq(profiles.id, entity.profileId)
        : and(eq(profiles.slug, entity.type), isNull(profiles.workspaceId))
    )
    .limit(1);
  if (
    kind?.entityScope !== "pod" &&
    (await wears(podSharedFacetForSpacesWhere([workspaceId]))).length === 0
  )
    return "elsewhere";

  const readBy = async (people: readonly string[]) =>
    (
      await database
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(
          and(
            eq(workspaces.id, entity.workspaceId!),
            ...people.map((id) => userVisibleWhere(workspaces.id, id))
          )
        )
        .limit(1)
    ).length > 0;
  if (await readBy([...new Set([userId, ...here])])) return "usable";
  return (await readBy([userId])) ? "private" : "elsewhere";
}

/**
 * The other spaces everybody of this one reads: a thing of a pod-wide kind, or
 * wearing a role of this space, is usable here when it is kept in one of them
 * (the list form of {@link subjectReachInSpace}).
 */
export async function spacesReadByAllOf(
  database: Pick<typeof Db, "select">,
  workspaceId: string,
  userId: string
): Promise<string[]> {
  const { all } = await peopleOf(database, workspaceId);
  const people = new Set([userId, ...all]);
  const rows = await database
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        ne(workspaces.id, workspaceId),
        ...[...people].map((id) => userVisibleWhere(workspaces.id, id))
      )
    );
  return rows.map((r) => r.id);
}

/** Why a `private` thing cannot be used, for the person who reads it. */
export const subjectKeptPrivate = (title: string | null): string =>
  `${title?.trim() ? `"${title.trim()}"` : "This record"} is kept in a space that not everybody in this space can read, so it can’t be used here. Make it readable to them, or run this in a space where everybody reads it.`;
