/**
 * An agent's ROLE, as Agents reads it — pure. A role is what Permissions
 * names a set of access (a built-in one, "Standard", or a pod role); its home
 * is Permissions › Roles, and an agent shows it read-only (polish rule 5).
 *
 * The role comes from the holder's access reading (`access.forHolder`) when
 * the pod serves it there (`role`); Agents never re-derives one from labels.
 */

import type { AccessReadingLike } from "../../../_lib/access/access-view";
import { navHref } from "../../../../lib/console-nav";

/** The role a reading names: its id (a preset id or a pod role's uuid) and name. */
export interface ReadingRole {
  readonly id: string;
  readonly name: string;
}

export type ReadingWithRole = AccessReadingLike & {
  readonly role?: ReadingRole | null;
};

/** The role the reading names, or null when it names none (or is older). */
export function readingRole(
  reading: ReadingWithRole | null | undefined
): ReadingRole | null {
  const r = reading?.role;
  return r && typeof r.id === "string" && typeof r.name === "string" ? r : null;
}

/**
 * Where a role chip opens: Permissions, focused on that role when there is
 * one (its home), else Permissions itself.
 */
export function agentRoleHref(role: ReadingRole | null): string {
  return navHref("whoCan", role ? { role: role.id } : undefined);
}
