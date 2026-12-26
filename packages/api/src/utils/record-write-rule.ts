/**
 * WHO WRITES A RECORD THAT IS KEPT IN NO SPACE. A record in a space is judged
 * by the gate, on the caller's role there. One in no space has no role to ask,
 * so the doors ask here, on the loaded row, before the gate:
 *
 *   - what decides about the record itself (delete, restore, move, look):
 *     its owner, or a role of the pod ({@link mayDecideOnRecord});
 *   - what a project's people work on (its status, its roles): its owner, or
 *     a role in a project it is filed in ({@link mayWorkOnRecord});
 *   - "do not contact": a role in any space or project they reach the person
 *     through ({@link maySetOptOut}). It only stops messages.
 *
 * This file answers how they REACH the record. Which roles may do what then
 * is `record-actions.ts`, by the name of the action.
 *
 * An AI does no more than its person, and a pod admin's asks them first.
 */
import {
  db,
  and,
  entities,
  eq,
  getWorkspaceMembership,
  inArray,
  membershipHolderIds,
  or,
  personOfOwner,
  projectMembers,
  relations,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database";
import { TRPCError } from "@trpc/server";
import { AccessContext } from "../access/context.js";
import { scopedDb } from "../access/scoped-db.js";
import { BELONGS_TO_PROJECT, roleInSpacesWhere } from "./project-scope.js";
import { roleMay, rolesThatMay, type RecordAction } from "./record-actions.js";
import { getPodAdminRole } from "./workspace-role.js";

export interface RecordOwnership {
  id: string;
  userId: string;
  workspaceId: string | null;
}
type Owned = Pick<RecordOwnership, "userId" | "workspaceId">;

/** Is it `userId`'s: their own, or made by an AI that works for them? */
export async function isOwnRecord(
  record: Pick<RecordOwnership, "userId">,
  userId: string
): Promise<boolean> {
  return (
    record.userId === userId ||
    (await personOfOwner(db, record.userId)) === userId
  );
}

/** Somebody else's record, kept in no space: its owner's to decide about. */
export async function isOthersUnplacedRecord(
  record: Owned,
  userId: string
): Promise<boolean> {
  return record.workspaceId === null && !(await isOwnRecord(record, userId));
}

/** The owner's name, for a reader who works with them; else null. */
async function ownerNameFor(
  ownerId: string,
  readerId: string
): Promise<string | null> {
  const reader = membershipHolderIds(readerId);
  // A record an AI made is its person's: they are the one to name.
  const person = (await personOfOwner(db, ownerId)) ?? ownerId;
  const owner = membershipHolderIds(person);
  const projects = db
    .select({ id: projectMembers.projectId })
    .from(projectMembers)
    .where(inArray(projectMembers.userId, reader));
  const spaces = db
    .select({ id: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(inArray(workspaceMembers.userId, reader));
  const [inProject] = await db
    .select({ id: projectMembers.projectId })
    .from(projectMembers)
    .where(
      and(
        inArray(projectMembers.userId, owner),
        inArray(projectMembers.projectId, projects)
      )
    )
    .limit(1);
  const [inSpace] = inProject
    ? [inProject]
    : await db
        .select({ id: workspaceMembers.workspaceId })
        .from(workspaceMembers)
        .where(
          and(
            inArray(workspaceMembers.userId, owner),
            inArray(workspaceMembers.workspaceId, spaces)
          )
        )
        .limit(1);
  if (!inSpace) return null;
  const [named] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, person))
    .limit(1);
  return named?.name?.trim() || null;
}

/** What somebody who may not decide about a record is told, person or AI. */
export async function ownerDecidesMessage(
  record: Owned,
  readerId: string
): Promise<string> {
  const owner = (await ownerNameFor(record.userId, readerId)) ?? "its owner";
  return record.workspaceId
    ? `Only ${owner} can take this record out of its space. Ask them.`
    : `Only ${owner} can change this record. Ask them, or have it put into a space you share.`;
}

export const ownerDecidesError = async (record: Owned, readerId: string) =>
  new TRPCError({
    code: "FORBIDDEN",
    message: await ownerDecidesMessage(record, readerId),
  });

/** May `userId` do this with anybody's record, by their role in the pod? */
export async function podRoleMay(
  userId: string,
  action: RecordAction
): Promise<boolean> {
  // Nobody in the pod may: no read is needed.
  if (rolesThatMay(action, "pod").length === 0) return false;
  return roleMay(await getPodAdminRole(userId), action, "pod");
}

/**
 * Refuses, in words, a decision about somebody else's record in no space,
 * unless a pod admin makes it. True: it is an AI's (`byAi`), so the pod admin
 * it acts for is asked first. Anybody else's AI is refused as they are: a
 * request would wait for nobody who can say yes to it.
 */
export async function mayDecideOnRecord(
  record: Owned,
  userId: string,
  action: RecordAction,
  byAi = false
): Promise<boolean> {
  if (!(await isOthersUnplacedRecord(record, userId))) return false;
  if (await podRoleMay(userId, action)) return byAi;
  throw await ownerDecidesError(record, userId);
}

/** The spaces where `userId` may do this. */
const spacesWhere = (userId: string, action: RecordAction) =>
  db
    .select({ id: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(
      and(
        inArray(workspaceMembers.userId, membershipHolderIds(userId)),
        inArray(workspaceMembers.role, [...rolesThatMay(action, "space")])
      )
    );

/** Records `userId` reads, used by a space where they may note an opt-out. */
export function reachedForOptOut(userId: string) {
  const spaces = spacesWhere(userId, "record.opt_out");
  return and(
    scopedDb(AccessContext.operator({ userId })).predicate(entities),
    or(
      inArray(entities.workspaceId, spaces),
      inArray(entities.homeWorkspaceId, spaces),
      roleInSpacesWhere(entities.workspaceId, entities.id, spaces)
    )
  );
}

/** May `userId` note that this person does not want to be contacted? */
export async function maySetOptOut(
  record: RecordOwnership,
  userId: string
): Promise<boolean> {
  if (await mayWorkOnRecord(record, userId, "record.opt_out")) return true;
  const [reached] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, record.id), reachedForOptOut(userId)))
    .limit(1);
  return Boolean(reached);
}

/** The person's name, for a line their colleague reads. */
export async function personNameOf(userId: string): Promise<string> {
  const [row] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.name?.trim() || "a colleague";
}

/**
 * May `userId` do this, reaching the record through the space that keeps it,
 * or (in no space) as its owner or through a project it is filed in?
 */
export async function mayWorkOnRecord(
  record: RecordOwnership,
  userId: string,
  action: RecordAction
): Promise<boolean> {
  if (record.workspaceId) {
    const seat = await getWorkspaceMembership(db, record.workspaceId, userId);
    if (seat) return roleMay(seat.role, action, "space");
    // Whoever owns the space may hold no seat row in it.
    const [owned] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(
        and(
          eq(workspaces.id, record.workspaceId),
          eq(workspaces.ownerId, userId)
        )
      )
      .limit(1);
    return Boolean(owned) && roleMay("owner", action, "space");
  }
  if (await isOwnRecord(record, userId)) return true;
  const [member] = await db
    .select({ projectId: projectMembers.projectId })
    .from(relations)
    .innerJoin(
      projectMembers,
      eq(projectMembers.projectId, relations.targetEntityId)
    )
    .where(
      and(
        eq(relations.sourceEntityId, record.id),
        eq(relations.type, BELONGS_TO_PROJECT),
        inArray(projectMembers.userId, membershipHolderIds(userId)),
        inArray(projectMembers.role, [...rolesThatMay(action, "project")])
      )
    )
    .limit(1);
  return Boolean(member);
}
