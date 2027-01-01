/**
 * The guard an import passes to the upsert and the materializer: a record
 * found by an address or a handle is the importer's to write on when it is their own (or their
 * agent's), or it is kept in a space where they have a writing seat (with no
 * member row, the space's owner). Any other match is none: they get a record
 * of their own. A failed read throws.
 *
 * Temporary: one match verdict in the identity match replaces it.
 */
import { eq } from "drizzle-orm";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import { entities } from "../schema/entities.js";
import { personOfOwner } from "./owner-person.js";
import { getWorkspaceMembership } from "./permissions.js";
import { ownsSpace } from "./space-owner.js";

export function writerMatchGuard(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  db: any,
  userId: string
) {
  return async (entityId: string): Promise<"own" | "none"> => {
    const [row] = (await db
      .select({
        userId: entities.userId,
        workspaceId: entities.workspaceId,
      })
      .from(entities)
      .where(eq(entities.id, entityId))
      .limit(1)) as Array<{ userId: string; workspaceId: string | null }>;
    if (!row) return "none";
    const person = (await personOfOwner(db, userId)) ?? userId;
    if (row.userId === person) return "own";
    if ((await personOfOwner(db, row.userId)) === person) return "own";
    if (!row.workspaceId) return "none";
    const seat = await getWorkspaceMembership(db, row.workspaceId, person);
    const writes = seat
      ? isSpaceWriteRole(seat.role)
      : await ownsSpace(db, row.workspaceId, person);
    return writes ? "own" : "none";
  };
}
