/**
 * May `userId` change a stored row directly? The identity match's verdicts
 * (`match-verdicts.ts`) ask it, in the database package so the jobs reach it.
 * It answers what the api's write floor (`assertWorkspaceWrite`) answers; the
 * matrix test `row-write-access.matrix.pglite` pins the two equal, so a change
 * to the floor turns it red:
 *  - a row in a space: an owner, admin or editor member
 *    (`isSpaceWriteRole`); with NO member row at all, its owner (`ownsSpace`);
 *  - a row in no space: its owner, or the person behind an owning agent;
 *  - a row with neither (system-managed): nobody.
 * A refusal is false; a failed read throws, never "no".
 */
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import { getWorkspaceMembership } from "./permissions.js";
import { ownsSpace } from "./space-owner.js";
import { personOfOwner } from "./owner-person.js";

export interface WritableRow {
  workspaceId: string | null | undefined;
  /** The row's owner; `undefined` = a system-managed row. */
  ownerId?: string | null;
}

/** Why a row is not writable, for a door's message. */
export type RowWriteRefusal = "not_space_writer" | "not_owner" | "system";

/** null = writable; else the refusal. */
export async function rowWriteRefusal(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  db: any,
  userId: string,
  row: WritableRow
): Promise<RowWriteRefusal | null> {
  if (row.workspaceId) {
    const membership = await getWorkspaceMembership(
      db,
      row.workspaceId,
      userId
    );
    const allowed = membership
      ? isSpaceWriteRole(membership.role)
      : await ownsSpace(db, row.workspaceId, userId);
    return allowed ? null : "not_space_writer";
  }
  if (row.ownerId !== undefined) {
    if (row.ownerId === userId) return null;
    if (row.ownerId && (await personOfOwner(db, row.ownerId)) === userId)
      return null;
    return "not_owner";
  }
  return "system";
}

/** {@link rowWriteRefusal} as a boolean. */
export async function mayWriteRow(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  db: any,
  userId: string,
  row: WritableRow
): Promise<boolean> {
  return (await rowWriteRefusal(db, userId, row)) === null;
}
