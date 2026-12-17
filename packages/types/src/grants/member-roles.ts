/**
 * A PERSON's role on the pod, as access: the one rule that turns a member's
 * role into permissions. People's roles (Owner, Admin, Editor, Viewer) are a
 * separate system from the roles an agent or a key is given (`presets.ts`):
 * they come from the person's space memberships (`workspace_members.role`)
 * or their pod-admin role, and nothing edits them as a list of permissions.
 *
 *   owner, admin → everything (`*`), in the spaces they hold it
 *   editor       → Change in every area but Secrets
 *   viewer       → See in every area but Secrets
 *
 * Read by the pod's access reading (`access-reading.ts`, a member's grants
 * per space) and by pod admin's Roles page (what each person's role allows),
 * so the two can never disagree. Pure: no I/O.
 */

import { ACCESS_AREAS, setAreaLevels, type AreaLevel } from "./access-areas.js";

/** The space member roles, highest first. */
export const MEMBER_ROLES = ["owner", "admin", "editor", "viewer"] as const;

export type MemberRole = (typeof MEMBER_ROLES)[number];

export function isMemberRole(role: string): role is MemberRole {
  return (MEMBER_ROLES as readonly string[]).includes(role);
}

/** Every area but Secrets at one level. */
function everyAreaButSecrets(level: AreaLevel): string[] {
  return setAreaLevels(
    [],
    Object.fromEntries(
      ACCESS_AREAS.filter((a) => a.id !== "secrets").map((a) => [a.id, level])
    )
  );
}

/**
 * What a member role allows, as permission patterns. An unknown role reads as
 * the lowest (viewer): a role the pod does not know never widens.
 */
export function memberRolePermissions(role: string): string[] {
  if (role === "owner" || role === "admin") return ["*"];
  if (role === "editor") return everyAreaButSecrets("change");
  return everyAreaButSecrets("see");
}
