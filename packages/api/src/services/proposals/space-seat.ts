/**
 * WHO IS OF A SPACE, for deciding one's own request there. A request in a
 * space is decided by people of that space: having asked for it counts only
 * with a seat that may write (`who-may-approve.ts`, `seat.held`). It is any of:
 *
 *  - a member's row that writes, an agent through its person's (`getWorkspaceMembership`,
 *    the read every executor that asks for a seat makes);
 *  - owning the space by name, with no row (`ownsSpace`);
 *  - for what is filed INTO a project ({@link FILED_INTO_A_PROJECT}), a
 *    writer's seat on that project, when it is the space's and not archived.
 *    Nothing that serves the whole space (a tool, an automation, a look);
 *  - for a change to a session ({@link CHANGES_A_SESSION}), being the session's
 *    own person: they change it wherever it is kept.
 */

import {
  and,
  db,
  eq,
  focusSessions,
  getWorkspaceMembership,
  inArray,
  membershipHolderIds,
  ne,
  or,
  ownsSpaceWhere,
  projectMembers,
  projects,
  workspaces,
} from "@synap/database";
import { DOCUMENT_PATCH_PROPOSAL_TYPES } from "@synap-core/types/proposals/intent";
import { isLikelyUUID } from "@synap-core/types/proposals";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import { ownAgentsOf } from "../../access/session-visibility.js";
import { PROJECT_WRITE_ROLES } from "../../utils/project-board.js";

export interface PlacedRequest {
  workspaceId: string | null;
  projectId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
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

/** What changes the session it targets. */
export const CHANGES_A_SESSION: ReadonlySet<string> = new Set([
  "focus_session/update",
  "focus_session/assign_agent",
  "focus_session/remove_agent",
  "focus_session/dev.plan_approval",
  "focus_session/dev.deploy_approval",
  "focus_session/playbook.stage_gate",
]);

const changesASession = (
  row: PlacedRequest
): row is PlacedRequest & { targetId: string } =>
  !!row.targetId &&
  isLikelyUUID(row.targetId) &&
  CHANGES_A_SESSION.has(`${row.targetType}/${row.proposalType}`);

/** Of these requests, the sessions they change that are `userId`'s own. */
async function ownSessionsAmong(
  rows: readonly PlacedRequest[],
  userId: string
): Promise<ReadonlySet<string>> {
  const ids = [...new Set(rows.filter(changesASession).map((r) => r.targetId))];
  if (ids.length === 0) return new Set();
  const own = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        inArray(focusSessions.id, ids),
        or(
          eq(focusSessions.userId, userId),
          inArray(focusSessions.userId, ownAgentsOf(userId))
        )
      )
    );
  return new Set(own.map((s) => s.id));
}

/**
 * Of these requests, whose `userId` holds no member's row that WRITES in their
 * space: which spaces do they hold a seat in all the same? At most three reads,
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
          inArray(projectMembers.userId, membershipHolderIds(userId)),
          ne(projects.status, "archived"),
          inArray(projectMembers.role, PROJECT_WRITE_ROLES)
        )
      );
    for (const p of seats) spaceOfProject.set(p.id, p.workspaceId);
  }
  const ownSessions = await ownSessionsAmong(rows, userId);
  return (row) =>
    !!row.workspaceId &&
    (owned.has(row.workspaceId) ||
      (changesASession(row) && ownSessions.has(row.targetId)) ||
      (isFiledIntoItsProject(row) &&
        spaceOfProject.get(row.projectId) === row.workspaceId));
}

/** Does `userId` hold a seat in this request's space? */
export async function holdsSeatFor(
  row: PlacedRequest,
  userId: string
): Promise<boolean> {
  if (!row.workspaceId) return false;
  const seat = await getWorkspaceMembership(db, row.workspaceId, userId);
  if (isSpaceWriteRole(seat?.role)) return true;
  return (await seatsWithoutRow([row], userId))(row);
}
