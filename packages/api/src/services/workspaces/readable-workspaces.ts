/**
 * The spaces a person is shown in a LISTING: the ones they belong to, plus the
 * pod-visible ones (role "viewer"), archived left out unless asked. ONE read
 * for every door that names spaces (`workspaces.list`, the ⌘K space rows), so
 * a door can never name a space the list would not.
 *
 * The person's floor only: a caller's key grant or binding narrows on top.
 * Rows carry the raw `settings`, so a door that ships them projects first
 * (`projectWorkspaceSettings`). Throws on a failed read.
 */

import {
  db,
  inArray,
  membershipHolderIds,
  workspaceMembers,
} from "@synap/database";
import { podVisibleWorkspaceWhere } from "../../utils/user-visible-where.js";
import { isHiddenAsArchived } from "../../utils/workspace-archived.js";

export async function listReadableWorkspaces(
  userId: string,
  opts: { includeArchived?: boolean } = {}
) {
  const memberships = await db.query.workspaceMembers.findMany({
    // An agent holds no seat: it lists the spaces of the person it acts for.
    where: inArray(workspaceMembers.userId, membershipHolderIds(userId)),
    with: {
      workspace: true,
    },
  });

  type Listed = {
    workspace: NonNullable<(typeof memberships)[number]["workspace"]>;
    role: string;
    joinedAt: Date | undefined;
    accessKind: "member" | "pod_visible";
  };
  const byId = new Map<string, Listed>();

  for (const m of memberships) {
    const workspace = m.workspace;
    if (!workspace) continue;
    if (isHiddenAsArchived(workspace, opts)) continue;
    byId.set(workspace.id, {
      workspace,
      role: m.role,
      joinedAt: m.joinedAt,
      accessKind: "member",
    });
  }

  const podReadable = await db.query.workspaces.findMany({
    // The ONE pod-visible door: a guest (Sites W2) lists no pod-visible
    // workspace it is not a member of.
    where: podVisibleWorkspaceWhere(userId),
  });

  for (const workspace of podReadable) {
    if (byId.has(workspace.id)) continue;
    if (isHiddenAsArchived(workspace, opts)) continue;
    byId.set(workspace.id, {
      workspace,
      role: "viewer",
      joinedAt: undefined,
      accessKind: "pod_visible",
    });
  }

  return [...byId.values()];
}
