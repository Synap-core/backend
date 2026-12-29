/**
 * The spaces a person is shown in a LISTING: the ones they belong to, plus the
 * pod-visible ones (role "viewer"), archived left out unless asked. Shared by
 * `workspaces.list` and the ⌘K space rows, so those two name the same spaces
 * (Hub REST `GET /workspaces` and `data.spaces` still list their own way).
 *
 * An agent holds no seat: it lists its person's spaces, at most as an editor
 * (`agentRoleCap`, as `getMembership` caps it).
 *
 * The person's floor only: a caller's key grant or binding narrows on top.
 * Rows carry the raw `settings`, so a door that ships them projects first
 * (`projectWorkspaceSettings`). Throws on a failed read.
 */

import {
  agentRoleCap,
  db,
  inArray,
  membershipHolderIds,
  type UserRole,
  workspaceMembers,
} from "@synap/database";
import { podVisibleWorkspaceWhere } from "../../utils/user-visible-where.js";
import { isHiddenAsArchived } from "../../utils/workspace-archived.js";

export async function listReadableWorkspaces(
  userId: string,
  opts: { includeArchived?: boolean } = {}
) {
  const memberships = await db.query.workspaceMembers.findMany({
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
      // A row found through another user's seat is an agent's: capped.
      role: m.userId === userId ? m.role : agentRoleCap(m.role as UserRole),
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
