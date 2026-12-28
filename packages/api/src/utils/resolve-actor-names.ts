import { db, users, inArray } from "@synap/database";
import { displayNameForUser } from "../routers/proposals/helper-functions.js";

/**
 * Resolve display names for a batch of user IDs (agents + humans), by the one
 * rule (`displayNameForUser`). An id with no users row, or an agent with
 * nothing to name it by, is absent from the map — the caller says "an agent" / "someone",
 * never the id. Shared by the activity feed and the document version rail.
 */
export async function resolveActorNames(
  userIds: string[]
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(userIds.filter(Boolean)));
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      userType: users.userType,
      agentMetadata: users.agentMetadata,
    })
    .from(users)
    .where(inArray(users.id, unique));

  const map = new Map<string, string>();
  for (const row of rows) {
    const label = displayNameForUser(
      row as Parameters<typeof displayNameForUser>[0]
    );
    if (label) map.set(row.id, label);
  }
  return map;
}
