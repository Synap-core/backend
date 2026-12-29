/**
 * What a person's TEAM ROLE answers for deleting a record in a space (0595):
 * the role their nearest seat holds (`teamRoleOf`), its own answer, else its
 * base's default; an owner goes ahead. Null when they hold no seat there: then
 * the role check decides as before. The gate asks it for `entity/delete` and
 * `entity/purge`.
 *
 * A role means the same everywhere: the answer lives ON the role, keyed by the
 * role's id through the seat's pointer, never by the seat's member role. So an
 * answer given to a custom role reaches only the people who hold it.
 *
 * The person is asked, never the AI acting for them: an AI does no more than
 * its person. A failed read throws; the gate then refuses.
 *
 * The door wiring (the gate, `assertRoleMayRemove` and the doors that call it,
 * the tripwire `removing-doors-ask-the-delete-answer.test.ts`) comes from the
 * role settings of PR #2968, whose per-place answers this replaces.
 */
import { db, roleAnswerOf, type TeamRoleAnswer } from "@synap/database";
import { TRPCError } from "@trpc/server";

export async function recordDeleteAnswer(
  personId: string,
  workspaceId: string
): Promise<TeamRoleAnswer | null> {
  return roleAnswerOf(db, "record.delete", personId, { workspaceId });
}

/** What somebody whose role may never delete here is told. */
export const ROLE_NEVER_DELETES =
  "Your role may not delete records here. The pod's owners and admins can change what your role may do in Permissions.";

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
