/**
 * WHO WRITES A RECORD THAT IS KEPT IN NO SPACE. A record in a space is judged
 * by the gate, on the caller's role there. One in no space has no role to ask,
 * so the doors ask here, on the loaded row, before the gate:
 *
 *   - what decides about the record itself (delete, restore, move, look):
 *     its owner, or a pod admin ({@link mayDecideOnRecord});
 *   - what a project's people work on (its status, its roles): its owner, or
 *     somebody who may edit a project it is filed in
 *     ({@link mayWorkOnRecord}). Reading the project is not enough;
 *   - "do not contact": whoever may edit where they reach the person
 *     ({@link maySetOptOut}). It only stops messages.
 *
 * An AI is asked for more: a pod admin's asks its person, and anybody else's
 * asks the record's owner, where the owner can really decide it
 * ({@link ownerAsk}); where nobody could, it is refused in words.
 */
import {
  db,
  and,
  entities,
  eq,
  getWorkspaceMembership,
  inArray,
  livePodMemberWhere,
  membershipHolderIds,
  or,
  personOfOwner,
  podMembers,
  projectMembers,
  relations,
  users,
  workspaceMembers,
} from "@synap/database";
import { TRPCError } from "@trpc/server";
import {
  isSpaceManageRole,
  isSpaceWriteRole,
  SPACE_WRITE_ROLES,
} from "@synap-core/types/workspaces";
import { AccessContext } from "../access/context.js";
import { scopedDb } from "../access/scoped-db.js";
import { entityWriteVisibleWhere } from "../routers/entities/helpers.js";
import { PROJECT_WRITE_ROLES } from "./project-board.js";
import { BELONGS_TO_PROJECT, roleInSpacesWhere } from "./project-scope.js";
import { isPodAdmin } from "./workspace-role.js";
import { assertWorkspaceWrite } from "./workspace-write-access.js";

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
        eq(projectMembers.userId, ownerId),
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
            eq(workspaceMembers.userId, ownerId),
            inArray(workspaceMembers.workspaceId, spaces)
          )
        )
        .limit(1);
  if (!inSpace) return null;
  const [owner] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, ownerId))
    .limit(1);
  return owner?.name?.trim() || null;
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

/** What an AI wants to do with somebody else's record. */
export interface WantedChange {
  /** The six kinds a record's owner decides, or one that has no such right. */
  kind: "change" | "delete" | "move" | "restore" | "look";
  /** The space it is asked from: the request is filed there. */
  from: string | null;
  /** The other spaces it writes into (a home, a destination). */
  into?: ReadonlyArray<string | null | undefined>;
}
export interface OwnerAsk {
  spaceId: string;
  /** Who is asked, for the AI to say. */
  message: string;
}

/**
 * Can the record's owner decide this request once it is filed? As the review
 * ladder will judge it: they manage the space it is asked from, or the record
 * is kept and filed elsewhere and the owner's right covers this kind
 * (`recordOwnerDecidesWhere`). Null: nobody could, so nothing is filed.
 */
export async function ownerAsk(
  record: Owned & { homeWorkspaceId: string | null },
  askerId: string,
  wanted: WantedChange
): Promise<OwnerAsk | null> {
  const { from, kind } = wanted;
  const ownerId = record.userId;
  if (!from) return null;
  const [person] = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(podMembers, eq(podMembers.userId, users.id))
    .where(and(eq(users.userType, "human"), livePodMemberWhere(ownerId)))
    .limit(1);
  if (!person) return null;
  for (const space of wanted.into ?? []) {
    if (!space) continue;
    const seat = await getWorkspaceMembership(db, space, ownerId);
    if (!isSpaceWriteRole(seat?.role)) return null;
  }
  const seat = await getWorkspaceMembership(db, from, ownerId);
  const elsewhere =
    record.workspaceId === null && record.homeWorkspaceId !== from;
  const byOwnersRight =
    elsewhere && (kind === "change" || kind === "delete" || kind === "move");
  if (!byOwnersRight && !isSpaceManageRole(seat?.role)) return null;
  const owner = (await ownerNameFor(ownerId, askerId)) ?? "its owner";
  return {
    spaceId: from,
    message: `Only ${owner} can change this record, so they are asked. Nothing changes until they say yes.`,
  };
}

/** How the gate is asked about a decision on a record in no space. */
export interface RecordDecision {
  /** The person behind this call is asked first: always filed, never applied. */
  asks: boolean;
  /** The owner is asked, in this space. */
  ask: OwnerAsk | null;
}

/**
 * Refuses, in words, a decision about somebody else's record in no space,
 * unless a pod admin makes it. An AI (`wanted`) never decides one: a pod
 * admin's asks its person, anybody else's asks the owner where that leads to
 * an answer.
 */
export async function mayDecideOnRecord(
  record: Owned & { homeWorkspaceId?: string | null },
  userId: string,
  wanted?: WantedChange | null
): Promise<RecordDecision> {
  if (!(await isOthersUnplacedRecord(record, userId)))
    return { asks: false, ask: null };
  if (await isPodAdmin(userId)) return { asks: Boolean(wanted), ask: null };
  const ask = wanted
    ? await ownerAsk(
        { ...record, homeWorkspaceId: record.homeWorkspaceId ?? null },
        userId,
        wanted
      )
    : null;
  if (!ask) throw await ownerDecidesError(record, userId);
  return { asks: true, ask };
}

/** A gate that applied what was to be asked first: nothing is written. */
export async function assertAsked(
  decision: RecordDecision,
  record: Owned,
  userId: string
): Promise<void> {
  if (decision.ask) throw await ownerDecidesError(record, userId);
}

/** The spaces `userId` edits in. */
const editedSpaces = (userId: string) =>
  db
    .select({ id: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(
      and(
        inArray(workspaceMembers.userId, membershipHolderIds(userId)),
        inArray(workspaceMembers.role, [...SPACE_WRITE_ROLES])
      )
    );

/** Records `userId` reads because a space they edit in uses them. */
function reachedWhereTheyEdit(userId: string) {
  return and(
    scopedDb(AccessContext.operator({ userId })).predicate(entities),
    or(
      inArray(entities.workspaceId, editedSpaces(userId)),
      inArray(entities.homeWorkspaceId, editedSpaces(userId)),
      roleInSpacesWhere(entities.workspaceId, entities.id, editedSpaces(userId))
    )
  );
}

/**
 * What a door that answers in words loads by: what `userId` may target for a
 * write, and what they read. The rules then say why a reader may not, instead
 * of "not found" about a record they have open.
 */
export function recordAtDoorWhere(userId: string) {
  return or(
    entityWriteVisibleWhere(userId),
    scopedDb(AccessContext.operator({ userId })).predicate(entities)
  );
}

/** May `userId` note that this person does not want to be contacted? */
export async function maySetOptOut(
  record: RecordOwnership,
  userId: string
): Promise<boolean> {
  if (await mayWorkOnRecord(record, userId)) return true;
  const [reached] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, record.id), reachedWhereTheyEdit(userId)))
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

/** Its owner, a writer of its space, or (in no space) an editor of its project. */
export async function mayWorkOnRecord(
  record: RecordOwnership,
  userId: string
): Promise<boolean> {
  if (record.workspaceId) {
    try {
      await assertWorkspaceWrite(db, userId, {
        workspaceId: record.workspaceId,
      });
      return true;
    } catch (err) {
      if (err instanceof TRPCError && err.code === "FORBIDDEN") return false;
      throw err;
    }
  }
  if (await isOwnRecord(record, userId)) return true;
  const [editor] = await db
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
        inArray(projectMembers.role, PROJECT_WRITE_ROLES)
      )
    )
    .limit(1);
  return Boolean(editor);
}
