/**
 * What a person's roles say about deleting a record in a space, read from the
 * one table for answers (`place_answers`), or null when they say nothing: then
 * the role check decides as before. The gate asks it for `entity/delete`.
 *
 * The person is asked, never the AI acting for them: an AI does no more than
 * its person. A failed read throws; the gate then refuses.
 */
import {
  db,
  getWorkspaceMembership,
  podRoleOf,
  roleAnswerOf,
} from "@synap/database";
import type { Resolved } from "@synap-core/types/place-answers";
import { TRPCError } from "@trpc/server";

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

/**
 * Every other door that removes a record (merging two, undoing a creation, a
 * purge, a pod admin's batch delete) asks this: where the person's role may
 * never delete, it may not remove a record either. "Asks first" and "goes
 * ahead" are the deletion door's alone: those doors keep their own way of
 * asking. A record in no space has no role in a space to ask.
 */
export async function assertRoleMayRemove(
  personId: string,
  workspaceIds: readonly (string | null)[]
): Promise<void> {
  for (const workspaceId of new Set(workspaceIds)) {
    if (!workspaceId) continue;
    const said = await recordDeleteAnswer(personId, workspaceId);
    if (said?.answer === "never")
      throw new TRPCError({ code: "FORBIDDEN", message: ROLE_NEVER_DELETES });
  }
}
