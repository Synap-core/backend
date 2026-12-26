/**
 * What a person's roles say about deleting a record in a space, read from the
 * one table for answers (`place_answers`), or null when they say nothing: then
 * the role check decides as before. The gate asks it for `entity/delete`.
 *
 * The person is asked, never the AI acting for them: an AI does no more than
 * its person. A failed read throws; the gate then refuses.
 */
import { db, getWorkspaceMembership, podRoleOf, roleAnswerOf } from "@synap/database";
import type { Resolved } from "@synap-core/types/place-answers";

export async function recordDeleteAnswer(
  personId: string,
  workspaceId: string
): Promise<Resolved | null> {
  const [seat, pod] = await Promise.all([
    getWorkspaceMembership(db, workspaceId, personId),
    podRoleOf(personId),
  ]);
  return roleAnswerOf(
    db,
    "record.delete",
    // Everybody in the pod with no other role there is a teammate.
    { space: seat?.role ?? null, pod: pod ?? "teammate" },
    workspaceId
  );
}

/** What somebody whose role may never delete here is told. */
export const ROLE_NEVER_DELETES =
  "Your role in this space may not delete records. Its owners and admins can change that in Permissions.";
