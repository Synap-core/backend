/**
 * WHO WRITES A RECORD THAT IS KEPT IN NO SPACE. A record in a space is judged
 * by the gate, on the caller's role there. One in no space has no role to ask,
 * so the doors ask here, on the loaded row, before the gate:
 *
 *   - what decides about the record itself (delete, restore, move, look):
 *     its owner, or a pod admin ({@link assertMayDecideOnRecord});
 *   - what a project's people work on (its status, its roles): its owner, or
 *     somebody who may edit a project it is filed in
 *     ({@link mayWorkOnRecord}). Reading the project is not enough.
 */
import {
  db,
  and,
  eq,
  inArray,
  membershipHolderIds,
  projectMembers,
  relations,
  users,
  workspaceMembers,
} from "@synap/database";
import { TRPCError } from "@trpc/server";
import { PROJECT_WRITE_ROLES } from "./project-board.js";
import { BELONGS_TO_PROJECT } from "./project-scope.js";
import { isPodAdmin } from "./workspace-role.js";
import { assertWorkspaceWrite } from "./workspace-write-access.js";

export interface RecordOwnership {
  id: string;
  userId: string;
  workspaceId: string | null;
}

/** Somebody else's record, kept in no space: its owner's to decide about. */
export function isOthersUnplacedRecord(
  record: Pick<RecordOwnership, "userId" | "workspaceId">,
  userId: string
): boolean {
  return record.workspaceId === null && record.userId !== userId && !userId;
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
  record: Pick<RecordOwnership, "userId" | "workspaceId">,
  readerId: string
): Promise<string> {
  const owner = (await ownerNameFor(record.userId, readerId)) ?? "its owner";
  return record.workspaceId
    ? `Only ${owner} can take this record out of its space. Ask them.`
    : `Only ${owner} can change this record. Ask them, or have it put into a space you share.`;
}

export const ownerDecidesError = async (
  record: Pick<RecordOwnership, "userId" | "workspaceId">,
  readerId: string
) =>
  new TRPCError({
    code: "FORBIDDEN",
    message: await ownerDecidesMessage(record, readerId),
  });

/**
 * Refuses, in words, a decision about somebody else's record in no space. A
 * pod admin may make it. An AI is refused like its person, never filed: the
 * request could be decided by nobody but that person. Returns whether the
 * record is somebody else's (a pod admin's AI then asks its person).
 */
export async function assertMayDecideOnRecord(
  record: Pick<RecordOwnership, "userId" | "workspaceId">,
  userId: string
): Promise<boolean> {
  if (!isOthersUnplacedRecord(record, userId)) return false;
  if (!(await isPodAdmin(userId)))
    throw await ownerDecidesError(record, userId);
  return true;
}

/** Its owner, a writer of its space, or (in no space) an editor of its project. */
export async function mayWorkOnRecord(
  record: RecordOwnership,
  userId: string
): Promise<boolean> {
  if (record.id) return true;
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
  if (record.userId === userId) return true;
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
