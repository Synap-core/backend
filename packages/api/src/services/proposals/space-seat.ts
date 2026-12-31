/**
 * WHO IS OF A SPACE, for deciding one's own request there. A request in a
 * space is decided by people of that space: having asked for it counts only
 * with a seat (`who-may-approve.ts`, `seat.held`). A seat is any of:
 *
 *  - a member's row, an agent through its person's (`getWorkspaceMembership`,
 *    the read every executor that asks for a seat makes);
 *  - owning the space by name, with no row (`ownsSpace`);
 *  - a writer's seat on the project the request is filed for, when that
 *    project is the space's.
 */

import {
  and,
  db,
  eq,
  getWorkspaceMembership,
  inArray,
  ownsSpaceWhere,
  projectMembers,
  projects,
  workspaces,
} from "@synap/database";
import { PROJECT_WRITE_ROLES } from "../../utils/project-board.js";

export interface PlacedRequest {
  workspaceId: string | null;
  projectId?: string | null;
}

/**
 * Of these requests, whose `userId` holds NO member's row in their space:
 * which spaces do they hold a seat in all the same? At most two reads,
 * whatever the number of rows; none for no row.
 */
export async function seatsWithoutRow(
  rows: readonly PlacedRequest[],
  userId: string
): Promise<(row: PlacedRequest) => boolean> {
  const spaceIds = [
    ...new Set(rows.flatMap((r) => (r.workspaceId ? [r.workspaceId] : []))),
  ];
  if (spaceIds.length === 0) return () => false;
  const owned = new Set(
    (
      await db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(and(inArray(workspaces.id, spaceIds), ownsSpaceWhere(userId)))
    ).map((w) => w.id)
  );
  const projectIds = [
    ...new Set(rows.flatMap((r) => (r.projectId ? [r.projectId] : []))),
  ];
  const spaceOfProject = new Map<string, string | null>();
  if (projectIds.length > 0) {
    const seats = await db
      .select({ id: projects.id, workspaceId: projects.workspaceId })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(
        and(
          inArray(projectMembers.projectId, projectIds),
          eq(projectMembers.userId, userId),
          inArray(projectMembers.role, PROJECT_WRITE_ROLES)
        )
      );
    for (const p of seats) spaceOfProject.set(p.id, p.workspaceId);
  }
  return (row) =>
    !!row.workspaceId &&
    (owned.has(row.workspaceId) ||
      (!!row.projectId &&
        spaceOfProject.get(row.projectId) === row.workspaceId));
}

/** Does `userId` hold a seat in this request's space? */
export async function holdsSeatFor(
  row: PlacedRequest,
  userId: string
): Promise<boolean> {
  if (!row.workspaceId) return false;
  if (await getWorkspaceMembership(db, row.workspaceId, userId)) return true;
  return (await seatsWithoutRow([row], userId))(row);
}
