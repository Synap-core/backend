/**
 * May this person delete this project? Its creator may, and so may an
 * owner/admin of its space (the same rule as `POST /workspaces/:id/purge`).
 * The person must see the project first: that read predicate admits every
 * member of its space, so it is never enough on its own. Whoever may, their
 * team role must allow it too.
 */

import { db, projects, eq, and } from "@synap/database";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
import { getWorkspaceRole } from "../../utils/workspace-role.js";
import { teamRoleWriteDenial } from "../../utils/team-role-write-check.js";
import { ownerPrivateVisibleWhere } from "../../utils/user-visible-where.js";

export async function mayDeleteProject(
  project: { id: string; userId: string; workspaceId: string | null },
  userId: string
): Promise<{ allowed: true } | { allowed: false; reason: string }> {
  // Same visibility predicate as GET /projects/:id: pod-wide projects →
  // owned by their creator; workspace-scoped → member.
  const visible = await db.query.projects.findFirst({
    where: and(
      eq(projects.id, project.id),
      ownerPrivateVisibleWhere(projects.workspaceId, projects.userId, userId)!
    ),
    columns: { id: true },
  });
  if (!visible) {
    return {
      allowed: false,
      reason: "Access denied: you do not own this project.",
    };
  }
  const role = project.workspaceId
    ? await getWorkspaceRole(userId, project.workspaceId)
    : undefined;
  if (project.userId !== userId && !isSpaceManageRole(role))
    return {
      allowed: false,
      reason:
        "Access denied: only the project's creator or a workspace owner/admin can purge it.",
    };
  const denied = await teamRoleWriteDenial(userId, {
    subjectType: "project",
    action: "delete",
    data: { id: project.id },
  });
  return denied ? { allowed: false, reason: denied } : { allowed: true };
}
