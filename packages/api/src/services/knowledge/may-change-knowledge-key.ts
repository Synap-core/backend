/**
 * May `userId` change (update or archive) a STORED knowledge key? The access
 * door's write floor on the row (`mayWriteStoredRow`): a key in a space, a
 * writer there; a pod-wide key, its author. A pod-wide key also takes a pod
 * admin, the pod's own writer. Reading a key is not enough to change it.
 *
 * Asked by the one write of a key (`write-knowledge-key.ts`) for every door:
 * Hub `PUT` / `DELETE /knowledge/{key}` and the MCP capture global lane.
 */

import {
  actingPerson,
  mayWriteStoredRow,
} from "../../utils/stored-row-write.js";
import { isPodAdmin } from "../../utils/workspace-role.js";

export async function mayChangeKnowledgeKey(
  userId: string,
  row: { author: string | null; workspaceId: string | null }
): Promise<boolean> {
  if (
    await mayWriteStoredRow(userId, {
      ownerId: row.author,
      workspaceId: row.workspaceId,
    })
  )
    return true;
  return !row.workspaceId && (await isPodAdmin(await actingPerson(userId)));
}
