/**
 * WHERE a channel lives (`chat.getChannel` with `includePlace`, frame contract
 * 37, the channel wave): its space and its project, each named only when the
 * viewer may read it, so the room's header trail needs no `projects.get` /
 * `workspaces.get` (two more reads a renderer frame cannot carry).
 *
 *   space    readable by its members, its owner, and every pod reader when
 *            it is pod-visible (`userVisibleWhere`, the rule `workspaces.get`
 *            reads);
 *   project  through the `projects` visibility rule (`scopedDb`), the floor
 *            `projects.get` reads, on the viewer's whole floor (no lens).
 *
 * A part the channel has not, or the viewer may not read, is `null` (the
 * trail leaves it out). Both reads are by id and run together; a failed read
 * fails the whole answer (never folded into `null`).
 */

import { db, and, eq, userVisibleWhere } from "@synap/database";
import { projects, workspaces } from "@synap/database/schema";
import type { ChatChannelPlace } from "@synap-core/types/cell-bridge";
import { AccessContext, scopedDb } from "../../access/index.js";

export async function resolveChannelPlace(
  channel: { workspaceId: string | null; projectId: string | null },
  ctx: { userId: string; agentUserId?: string | null; isHubProtocol?: boolean }
): Promise<ChatChannelPlace> {
  const [workspace, project] = await Promise.all([
    channel.workspaceId
      ? db.query.workspaces.findFirst({
          where: and(
            eq(workspaces.id, channel.workspaceId),
            userVisibleWhere(workspaces.id, ctx.userId)
          ),
          columns: { id: true, name: true },
        })
      : undefined,
    channel.projectId
      ? scopedDb(AccessContext.from(ctx)).findFirst<{
          id: string;
          name: string;
        }>(projects, {
          where: eq(projects.id, channel.projectId),
          columns: { id: true, name: true },
        })
      : undefined,
  ]);
  return {
    workspace: workspace ? { id: workspace.id, name: workspace.name } : null,
    project: project ? { id: project.id, name: project.name } : null,
  };
}
