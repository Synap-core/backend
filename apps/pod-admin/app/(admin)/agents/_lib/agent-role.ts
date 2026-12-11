/**
 * An agent's ROLE, as Agents reads it — pure. A role is what Permissions
 * names a set of access (a built-in one, "Standard", or a pod role); its home
 * is Permissions › Roles (polish rule 5), so Agents only names it and opens
 * it. The ONE rule is Permissions' (`app/_lib/access/roles.ts`, lane W3):
 * an agent holds the role its limits equal, by value (`roleOfAgent`).
 *
 *  - an ordinary agent: its limits (`agentCapabilities`); empty limits are
 *    full access (`agentCapabilitiesToDraft`), never "unset";
 *  - the person's own Synap AI: the grant on its pod-held key (decision
 *    9bd40dfc), when it holds exactly one; none yet = not connected;
 *  - another person's Synap AI: its key is theirs, so nothing is claimed.
 */

import {
  agentCapabilitiesToDraft,
  matchGrantRole,
  type GrantRole,
} from "@synap-core/types/grants";
import {
  agentCapabilities,
  roleOfAgent,
  type RoleAgentLike,
} from "../../../_lib/access/roles";

/**
 * What a row or a header says about the role: the role it holds, "custom"
 * (its access equals no role), or nothing to say.
 */
export type AgentRoleFace =
  { kind: "role"; role: GrantRole } | { kind: "custom" } | { kind: "none" };

/** An ordinary agent's role, from its limits. */
export function agentRoleFace(
  agent: Pick<RoleAgentLike, "agentMetadata"> & {
    id: string;
    isPersonalAgent?: boolean | null;
  },
  roles: readonly GrantRole[] | null
): AgentRoleFace {
  // Roles not read yet (or failed): say nothing rather than "custom".
  if (!roles) return { kind: "none" };
  // A person's Synap AI holds its role on its key, not in its limits.
  if (agent.isPersonalAgent) return { kind: "none" };
  const role = roleOfAgent(
    agentCapabilities({
      id: agent.id,
      name: null,
      agentMetadata: agent.agentMetadata,
    }),
    roles
  );
  return role ? { kind: "role", role } : { kind: "custom" };
}

/** The person's own Synap AI's role, from the grant on its key. */
export function synapAiRoleFace(
  status: {
    connected: boolean;
    grants: ReadonlyArray<{ permissions: readonly string[] }>;
  },
  roles: readonly GrantRole[] | null
): AgentRoleFace {
  if (!roles || !status.connected) return { kind: "none" };
  if (status.grants.length !== 1) return { kind: "custom" };
  const role = matchGrantRole(
    agentCapabilitiesToDraft(status.grants[0]!.permissions),
    roles
  );
  return role ? { kind: "role", role } : { kind: "custom" };
}
