/**
 * The agents a person made (`users.created_by_user_id`), for the doors that
 * end a person on the pod: an agent works for its person, so what ends the
 * person ends their agents too. One home for the account deletion
 * (`system.deleteUser`) and the removal from the pod (`removeFromPod`).
 */
import { and, eq, inArray, type SQL } from "drizzle-orm";
import { apiKeys, db, users } from "@synap/database";
import { revokeApiKeys } from "@synap/database/api-key-revocation";
import { agentAddsOf, closeOpenAgentAdds } from "./host-jobs/host-jobs.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The `users` rows that are the person's agents. */
function isAgentOf(personId: string): SQL {
  return and(eq(users.userType, "agent"), eq(users.createdByUserId, personId))!;
}

/** The person's agents, as a subquery over `users.id`. */
export function agentsOfPerson(personId: string) {
  return db.select({ id: users.id }).from(users).where(isAgentOf(personId));
}

/** The keys the person's agents hold in their own name. */
export function keysOfAgentsOf(personId: string): SQL {
  return inArray(apiKeys.userId, agentsOfPerson(personId));
}

/**
 * Remove the person's agents with their keys: through the revoke door first
 * (a hard DELETE alone leaves a key validating from the verification cache
 * for up to 30s), then the keys, any add of them still waiting for a
 * computer, and the agents themselves. Returns the removed agents' ids.
 */
export async function removeAgentsOfPerson(
  tx: Tx,
  personId: string,
  by: { revokedBy: string; reason: string }
): Promise<string[]> {
  const ids = (
    await tx.select({ id: users.id }).from(users).where(isAgentOf(personId))
  ).map((row) => row.id);
  if (ids.length === 0) return ids;
  await revokeApiKeys(tx, {
    where: inArray(apiKeys.userId, ids),
    revokedBy: by.revokedBy,
    reason: by.reason,
  });
  await tx.delete(apiKeys).where(inArray(apiKeys.userId, ids));
  await closeOpenAgentAdds(agentAddsOf(ids), "The agent was removed.", tx);
  await tx.delete(users).where(inArray(users.id, ids));
  return ids;
}
