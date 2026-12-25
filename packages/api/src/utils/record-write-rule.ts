/**
 * WHO WRITES A RECORD THAT IS KEPT IN NO SPACE. A record in a space is judged
 * by the gate, on the caller's role there. One in no space has no role to ask,
 * so the doors ask here, on the loaded row, before the gate:
 *
 *   - what decides about the record itself (delete, restore, move, look):
 *     its owner ({@link isOthersUnplacedRecord});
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
} from "@synap/database";
import { TRPCError } from "@trpc/server";
import { PROJECT_WRITE_ROLES } from "./project-board.js";
import { BELONGS_TO_PROJECT } from "./project-scope.js";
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

export const OWNER_DECIDES_MESSAGE =
  "Only the person this record belongs to can make this change: it is not kept in a space you can write in. Nothing was changed.";

export const ownerDecidesError = () =>
  new TRPCError({ code: "FORBIDDEN", message: OWNER_DECIDES_MESSAGE });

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
