/**
 * May `userId` change a row that has an owner and, maybe, a space?
 *
 *   - its owner, or the person an owning agent works for (`personOfOwner`,
 *     the same rule as `assertWorkspaceWrite` on a pod-wide row);
 *   - else a writer in the row's space (`canWrite`: an editor+ member, or the
 *     space's owner when it has no member row). Seeing the space is not enough;
 *   - a row in no space is its owner's only: the door decides any wider rule
 *     (a pod-wide knowledge key also takes a pod admin).
 *
 * The caller is judged as the person it stands for: an agent user holds no
 * space seat and acts through its person (`actingPerson`). Judged on the
 * STORED row, never on a workspace the request names. A failed read throws;
 * it never reads as "no".
 */

import { db, personOfOwner } from "@synap/database";
import { canWrite, userPrincipal } from "../access/door.js";

/** The person `userId` stands for: itself, or the person behind an agent user. */
export async function actingPerson(userId: string): Promise<string> {
  return (await personOfOwner(db, userId)) || userId;
}

export async function isOwnerOrSpaceWriter(
  userId: string,
  row: { ownerId: string | null | undefined; workspaceId: string | null }
): Promise<boolean> {
  const person = await actingPerson(userId);
  if (row.ownerId) {
    if (row.ownerId === userId || row.ownerId === person) return true;
    if ((await personOfOwner(db, row.ownerId)) === person) return true;
  }
  if (!row.workspaceId) return false;
  return canWrite(userPrincipal(person), { workspace: row.workspaceId });
}
