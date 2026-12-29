/**
 * May `userId` change (update or archive) a STORED knowledge key? Its author,
 * or a writer in its space; a pod-wide key (no space) also takes a pod admin,
 * the pod's own writer. Reading a key is not enough to change it.
 *
 * The one rule for every door that rewrites a key by name: the Hub
 * `PUT` / `DELETE /knowledge/{key}` and the MCP capture global lane.
 */

import {
  actingPerson,
  isOwnerOrSpaceWriter,
} from "../../utils/owner-or-space-writer.js";
import { isPodAdmin } from "../../utils/workspace-role.js";

export async function mayChangeKnowledgeKey(
  userId: string,
  row: { author: string | null; workspaceId: string | null }
): Promise<boolean> {
  if (
    await isOwnerOrSpaceWriter(userId, {
      ownerId: row.author,
      workspaceId: row.workspaceId,
    })
  )
    return true;
  return !row.workspaceId && (await isPodAdmin(await actingPerson(userId)));
}
