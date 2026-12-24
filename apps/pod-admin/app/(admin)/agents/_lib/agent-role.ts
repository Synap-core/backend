/**
 * An agent's ROLE, as Agents reads it — pure. A role is what Permissions
 * names a set of access (a built-in one, "Standard", or a pod role); its home
 * is Permissions › Roles (polish rule 5), so Agents only names it and opens
 * it.
 *
 * ONE derivation, the pod's: `grantRoles.holders` (#1846), read through
 * Permissions' helpers (`roleOfAgent`, lane W3). The role it was given
 * (lineage) first, with how it holds it now (holds, customised, narrowed),
 * then the same access as a built-in one, else none. The console never
 * matches permissions itself: an agent with empty limits holds a `*` key
 * grant, so the pod already answers Full access for it, never "unset". A
 * person's Synap AI holds its role on its pod-held key, which is the agent's
 * own key, so it is read the same way.
 */

import type { GrantRole } from "@synap-core/types/grants";
import {
  roleOfAgent,
  type HeldRole,
  type RoleHoldersLike,
} from "../../../_lib/access/roles";

/** What the pod's roles say, once read: who holds what, and every role. */
export interface AgentRolesRead {
  readonly holders: readonly RoleHoldersLike[];
  readonly roles: readonly GrantRole[];
  /** `mine`: only holders acting for the viewer are listed (a member). */
  readonly scope: "pod" | "mine";
}

/**
 * What a row or a header says about the role: the role it holds (and how:
 * made from it, or the same access as it), "custom" (its access equals no
 * role), or nothing to say.
 */
export type AgentRoleFace =
  | { kind: "role"; held: HeldRole; role: GrantRole }
  | { kind: "custom" }
  | { kind: "none" };

export function agentRoleFace(
  agentId: string,
  read: AgentRolesRead | null,
  /**
   * It holds no key access of its own to name: the pod's own built-in agent
   * (no key), or a person's Synap AI with no grant yet. Absent from the
   * holders, it says nothing, never "Custom".
   */
  opts: { noOwnAccess?: boolean } = {}
): AgentRoleFace {
  // Not read yet (or failed): say nothing rather than "custom".
  if (!read) return { kind: "none" };
  const held = roleOfAgent(read.holders, agentId);
  if (!held) {
    // A member's read lists only what acts for them: absence proves nothing.
    return read.scope === "pod" && !opts.noOwnAccess
      ? { kind: "custom" }
      : { kind: "none" };
  }
  const role = read.roles.find((r) => r.id === held.roleId);
  // A role the viewer cannot see is never named.
  return role ? { kind: "role", held, role } : { kind: "none" };
}
