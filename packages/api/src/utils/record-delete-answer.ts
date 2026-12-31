/**
 * What a person's TEAM ROLE answers for deleting a record (0597), read at the
 * record's NEAREST place: a seat on one of the record's projects
 * (`belongs_to_project`; several: the strictest), else the seat in its space
 * (its home space when it sits in none),
 * else the pod seat (`roleAnswerOf`). The role's own answer, else its base's
 * default; an owner goes ahead. Null when they hold no seat there: then the
 * role check decides as before. The gate asks it for `entity/delete` and
 * `entity/purge`.
 *
 * A role means the same everywhere: the answer lives ON the role, keyed by the
 * role's id through the seat's pointer, never by the seat's member role. So an
 * answer given to a custom role reaches only the people who hold it.
 *
 * The person is asked, never the AI acting for them: an AI does no more than
 * its person. A failed read throws; the gate then refuses.
 *
 * The door wiring (the gate, `assertRoleMayRemove` and the doors that call it,
 * the tripwire `removing-doors-ask-the-delete-answer.test.ts`) comes from the
 * role settings of PR #2968, whose per-place answers this replaces.
 */
import {
  and,
  db,
  answeringSpaceOfRecord,
  eq,
  inArray,
  isNull,
  ownedByPersonSql,
  projectIdsOfRecord,
  roleAnswerOf,
  type TeamRoleAnswer,
} from "@synap/database";
import { entities, liveRelationWhere, relations } from "@synap/database/schema";
import { TRPCError } from "@trpc/server";

/** A record a door is about to remove: its space, and its id when known. */
export interface RemovedRecord {
  workspaceId: string | null;
  entityId?: string | null;
}

/** Of these records, the ones that sit in no space and are the person's own. */
async function ownInNoSpace(
  personId: string,
  ids: readonly string[]
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        inArray(entities.id, [...ids]),
        isNull(entities.workspaceId),
        ownedByPersonSql(entities.userId, personId)
      )
    );
  return new Set(rows.map((r) => r.id));
}

export async function recordDeleteAnswer(
  personId: string,
  record: { workspaceId: string | null; entityId?: string | null }
): Promise<TeamRoleAnswer | null> {
  // One's own record that sits in no space is one's own to delete, wherever it
  // is homed.
  if (record.entityId && (await ownInNoSpace(personId, [record.entityId])).size)
    return null;
  // Where the stored record sits, whatever space the door names.
  const sits = record.entityId
    ? await answeringSpaceOfRecord(db, record.entityId)
    : undefined;
  const workspaceId = sits === undefined ? record.workspaceId : sits;
  // A record in no space and homed nowhere has no role in a space to ask.
  if (!workspaceId) return null;
  const projectIds = record.entityId
    ? await projectIdsOfRecord(db, record.entityId)
    : [];
  return roleAnswerOf(db, "record.delete", personId, {
    workspaceId,
    projectIds,
  });
}

/** What somebody whose role answers "never" for a write here is told. */
export const ROLE_NEVER_DOES =
  "Your role may not do this here. The pod's owners and admins can change what your role may do in Permissions.";

/** What somebody whose role may never delete here is told. */
export const ROLE_NEVER_DELETES =
  "Your role may not delete records here. The pod's owners and admins can change what your role may do in Permissions.";

/**
 * Every other door that removes a record (merging two, undoing a creation, a
 * purge, a pod admin's batch delete) asks this: where the person's role may
 * never delete, it may not remove a record either. "Asks first" and "goes
 * ahead" are the deletion door's alone: those doors keep their own way of
 * asking. A record in no space, and homed in none, has no role in a space to
 * ask.
 *
 * Each record is asked at its own nearest place; records that share a space
 * and the same projects are asked once (one read of every record's projects).
 */
export async function assertRoleMayRemove(
  personId: string,
  records: readonly RemovedRecord[]
): Promise<void> {
  // One in no space is its home space's to answer, read from the row.
  const homeless = records.flatMap((r) =>
    !r.workspaceId && r.entityId ? [r.entityId] : []
  );
  const own = await ownInNoSpace(personId, homeless);
  const homes = new Map(
    homeless.length === 0
      ? []
      : (
          await db
            .select({ id: entities.id, home: entities.homeWorkspaceId })
            .from(entities)
            .where(
              and(inArray(entities.id, homeless), isNull(entities.workspaceId))
            )
        ).map((r) => [r.id, r.home] as const)
  );
  const inSpace = records.flatMap((r) => {
    const workspaceId =
      r.workspaceId ??
      (r.entityId && !own.has(r.entityId) ? homes.get(r.entityId) : null);
    return workspaceId ? [{ ...r, workspaceId }] : [];
  });
  if (inSpace.length === 0) return;
  const ids = [
    ...new Set(inSpace.flatMap((r) => (r.entityId ? [r.entityId] : []))),
  ];
  const projectsOf = new Map<string, string[]>();
  if (ids.length > 0) {
    const edges = await db
      .select({
        entityId: relations.sourceEntityId,
        projectId: relations.targetEntityId,
      })
      .from(relations)
      .where(
        and(
          eq(relations.type, "belongs_to_project"),
          inArray(relations.sourceEntityId, ids),
          liveRelationWhere()
        )
      );
    for (const { entityId, projectId } of edges)
      if (entityId && projectId)
        projectsOf.set(entityId, [
          ...(projectsOf.get(entityId) ?? []),
          projectId,
        ]);
  }
  const places = new Map<
    string,
    { workspaceId: string; projectIds: string[] }
  >();
  for (const r of inSpace) {
    const projectIds = [
      ...new Set(r.entityId ? (projectsOf.get(r.entityId) ?? []) : []),
    ].sort();
    places.set(`${r.workspaceId}|${projectIds.join(",")}`, {
      workspaceId: r.workspaceId,
      projectIds,
    });
  }
  for (const place of places.values()) {
    const said = await roleAnswerOf(db, "record.delete", personId, place);
    if (said?.answer === "never")
      throw new TRPCError({ code: "FORBIDDEN", message: ROLE_NEVER_DELETES });
  }
}
