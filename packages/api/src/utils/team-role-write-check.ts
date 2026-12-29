/**
 * What a person's TEAM ROLE lets them write, per kind (0595; founder, 29 Dec
 * 2026; design: pod document 0c7c93e2, step 4 "write rules per role").
 *
 * A role's permissions are the key grammar (`entity.<kind>.create|update|
 * delete`). A write to a record is checked against them with THE check a
 * key's grant gets (`grantDeniedKey`, the pure core of `grantWriteDenial`):
 * the same server-derived request (the STORED kind of the record, both kinds
 * of a convert, the new record's kind on a create), the same pattern match.
 * Only the refusal's words differ, and no access request is filed: a role is
 * changed by the pod's owners and admins, never widened by asking.
 *
 *  - Asked of the PERSON, at the place the gate checks their seat (the
 *    space; the nearest seat wins, `teamRoleOf`). An AI acting for them is
 *    asked through them, so it never does more than its person's role, and
 *    is refused, never proposed: approving would let the role do what it
 *    may not.
 *  - Only a role a person made or a template shipped is asked. A seat that
 *    holds a system row (Owner, Admin, Editor, Viewer, Member) writes exactly
 *    as before team roles: its member role already decides.
 *  - The record acts a role answers are its own: a status move is checked as
 *    the update it is, a purge as the delete it is. "May it delete?" is
 *    answered by both: the permission (what kinds) and the role's
 *    `record.delete` answer (never, asks first, goes ahead), which the gate
 *    reads first (`record-delete-answer.ts`).
 *  - A failed read THROWS; the gate then refuses.
 */
import { db, teamRoleOf, type KeyGrant } from "@synap/database";
import { grantDeniedKey } from "./grant-write-check.js";

/**
 * The record writes a role's permissions decide. A status move folds onto
 * update as it does for a key (`grantRequestKeys`); a purge is judged as the
 * delete it is.
 */
const DECIDED = new Set(["create", "update", "transition", "delete", "purge"]);

/** What somebody whose role does not allow a write is told. */
export function roleRefusal(roleName: string, key: string): string {
  return `Your role "${roleName}" does not allow "${key}" here. The pod's owners and admins can change what your role may do in Permissions.`;
}

/**
 * null when the person's team role at the space allows this write (or does
 * not decide it); the refusal's words otherwise.
 */
export async function teamRoleWriteDenial(input: {
  personId: string;
  workspaceId: string;
  subjectType: string;
  action: string;
  data?: Record<string, unknown> | null;
}): Promise<string | null> {
  if (input.subjectType !== "entity") return null;
  if (!DECIDED.has(input.action)) return null;
  const held = await teamRoleOf(db, input.personId, {
    workspaceId: input.workspaceId,
  });
  // No seat here: the membership check decides. A system row: as before.
  if (!held || held.role.systemKey !== null || held.role.id === null)
    return null;
  const grant: KeyGrant = {
    scopes: [{ permissions: held.role.permissions }],
    clientId: null,
  };
  const denied = await grantDeniedKey(
    {
      subjectType: "entity",
      action: input.action === "purge" ? "delete" : input.action,
      workspaceId: input.workspaceId,
      data: input.data ?? null,
    },
    grant
  );
  return denied ? roleRefusal(held.role.name, denied.key) : null;
}
