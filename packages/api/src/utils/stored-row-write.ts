/**
 * May `userId` change a STORED row? The access door's write floor
 * (`canWrite` → `assertWorkspaceWrite`), judged for the PERSON the caller
 * stands for: an agent user holds no space seat and acts through its person
 * (`actingPerson`; the Hub's legacy AI-service path names the agent itself).
 *
 *   - a row in a space: a writer there (an editor+ member, or the space's
 *     owner with no member row). Seeing the space is not enough, and owning
 *     the row does not replace the seat;
 *   - a row in no space: its owner, or the person behind an owning agent.
 *     A door that admits more (a pod-wide knowledge key also takes a pod
 *     admin) says so itself.
 *
 * Judged on the stored row, never on a workspace the request names. A
 * refusal is false; a failed read throws, never "no".
 */

import { db, personOfOwner } from "@synap/database";
import { canWrite, userPrincipal } from "../access/door.js";

/** The person `userId` stands for: itself, or the person behind an agent user. */
export async function actingPerson(userId: string): Promise<string> {
  return (await personOfOwner(db, userId)) || userId;
}

export async function mayWriteStoredRow(
  userId: string,
  row: { workspaceId: string | null; ownerId?: string | null }
): Promise<boolean> {
  return canWrite(userPrincipal(await actingPerson(userId)), {
    row: { workspaceId: row.workspaceId, ownerId: row.ownerId ?? null },
  });
}
