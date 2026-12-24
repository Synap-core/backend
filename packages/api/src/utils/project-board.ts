/**
 * A project's OWN board, and who may draw on it (founder, 24 Dec 2026,
 * decision 8e10d5f2: "Project board: members edit, only the owner deletes").
 *
 * The board is the project's scoped whiteboard
 * (`services/whiteboards/scoped-board.ts`): pod-wide, filed in the project,
 * exposed to it. Exposure alone stays READ-only; this is the one widening,
 * and it reaches the board's CONTENT only (its live room, its content writes,
 * the place door). Rename, re-scope, metadata and delete keep the view's own
 * write floor (its owner).
 *
 * "Members" are the roles that write (`owner`, `admin`, `editor`), as for a
 * project's documents: a `viewer` or `guest` reads.
 *
 * Only `@synap/database` here: the realtime server bundles the document floor
 * that imports this.
 */

import {
  db,
  and,
  eq,
  inArray,
  projectMembers,
  membershipHolderIds,
} from "@synap/database";

/** Project roles that may change a project's content (documents, its board). */
export const PROJECT_WRITE_ROLES = ["owner", "admin", "editor"];

/** The view columns that decide whether a row is a project's own board. */
export interface ProjectBoardFacts {
  type: string;
  workspaceId: string | null;
  projectId?: string | null;
  exposedAt?: Date | null;
  metadata?: unknown;
}

/** Is this view a project's own board (not any other exposed object)? */
export function isProjectBoard(
  view: ProjectBoardFacts
): view is ProjectBoardFacts & { projectId: string } {
  const meta = view.metadata as Record<string, unknown> | null | undefined;
  return (
    view.type === "whiteboard" &&
    view.workspaceId === null &&
    !!view.projectId &&
    !!view.exposedAt &&
    meta?.scopedSurface === true &&
    // A desktop session's surface is scoped too, and is not the project's.
    !meta.sessionId
  );
}

/** May `userId` draw on this view because it is their project's board? */
export async function isProjectBoardEditor(
  userId: string,
  view: ProjectBoardFacts
): Promise<boolean> {
  if (!isProjectBoard(view)) return false;
  const [row] = await db
    .select({ projectId: projectMembers.projectId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, view.projectId),
        inArray(projectMembers.userId, membershipHolderIds(userId)),
        inArray(projectMembers.role, PROJECT_WRITE_ROLES)
      )
    )
    .limit(1);
  return Boolean(row);
}
