/**
 * WHO IS OF A SPACE, for deciding one's own request there. A request in a
 * space is decided by people of that space: having asked for it counts only
 * with a seat (`who-may-approve.ts`, `seat.held`). A seat is any of:
 *
 *  - a member's row, an agent through its person's (`getWorkspaceMembership`,
 *    the read every executor that asks for a seat makes);
 *  - owning the space by name, with no row (`ownsSpace`);
 *  - for what is filed INTO a project ({@link FILED_INTO_A_PROJECT}), a
 *    writer's seat on that project, when it is the space's and not archived.
 *    Nothing that serves the whole space (a tool, an automation, a look).
 */

import {
  and,
  db,
  eq,
  getWorkspaceMembership,
  inArray,
  ownsSpaceWhere,
  ne,
  projectMembers,
  projects,
  workspaces,
} from "@synap/database";
import { DOCUMENT_PATCH_PROPOSAL_TYPES } from "@synap-core/types/proposals/intent";
import { PROJECT_WRITE_ROLES } from "../../utils/project-board.js";

export interface PlacedRequest {
  workspaceId: string | null;
  projectId?: string | null;
  targetType?: string | null;
  proposalType?: string | null;
}

/**
 * What is filed into a project, and a change to it: a document, a session, an
 * artifact. A record or a view is decided by whoever holds a member's row, as
 * its executor asks.
 */
export const FILED_INTO_A_PROJECT: ReadonlySet<string> = new Set([
  "document/create",
  ...DOCUMENT_PATCH_PROPOSAL_TYPES.map((type) => `document/${type}`),
  "focus_session/create",
  "focus_session/update",
  "artifact/create",
]);

const isFiledIntoItsProject = (
  row: PlacedRequest
): row is PlacedRequest & { projectId: string } =>
  !!row.projectId &&
  FILED_INTO_A_PROJECT.has(`${row.targetType}/${row.proposalType}`);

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
    ...new Set(rows.filter(isFiledIntoItsProject).map((r) => r.projectId)),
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
          ne(projects.status, "archived"),
          inArray(projectMembers.role, PROJECT_WRITE_ROLES)
        )
      );
    for (const p of seats) spaceOfProject.set(p.id, p.workspaceId);
  }
  return (row) =>
    !!row.workspaceId &&
    (owned.has(row.workspaceId) ||
      (isFiledIntoItsProject(row) &&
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
