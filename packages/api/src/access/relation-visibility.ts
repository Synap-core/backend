/**
 * THE rule of who reads a LINK (`relations`): one stored in a space follows
 * the space's members; one in no space has no collaborative boundary and stays
 * private to its author. Read by the registry (every `scopedDb` door) and by
 * the linked-record filter (`relationFilterFloor`), which counts no link its
 * reader could not read there.
 */
import type { SQL } from "drizzle-orm";
import type { WorkspaceLens } from "@synap/database";
import { relations } from "@synap/database/schema";
import { ownerPrivateVisibleWhere } from "../utils/user-visible-where.js";

export function relationVisibleWhere(
  userId: string,
  lens?: WorkspaceLens
): SQL {
  return ownerPrivateVisibleWhere(
    relations.workspaceId,
    relations.userId,
    userId,
    { lens }
  );
}
