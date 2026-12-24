/**
 * "Also update the N agents that hold it" (founder decision D2, 22 Dec 2026):
 * an edited saved role written to the agents that held it exactly. A role is
 * a template, so this is the only way an edit reaches an agent.
 *
 * Who is written: the agents whose state was `holds` against the role as it
 * was BEFORE the edit (`previous`; roles keep no history, so the caller says
 * what it was and the pod decides who held it). Customised and narrowed
 * holders are left alone, and so are computers, apps and people's keys.
 *
 * How: each one goes through `access.change {kind: 'role'}`
 * (`changeHolderAccess`), so there is no second way to write a grant: every
 * key, the hold release, lineage, and `proposed` for an agent still held by
 * its capabilities. A computer's limit is never raised here: an agent the new
 * role would take past it is reported in `failed`, unchanged.
 */

import { TRPCError } from "@trpc/server";
import { changeHolderAccess, liveGrantsOf } from "./access-change.js";
import {
  listGrantRoleHolders,
  type RoleAsOf,
  type RoleHolder,
} from "./grant-role-holders.js";

/** The agents of one saved role, by how they hold it. */
export async function agentHoldersOfRole(
  viewerId: string,
  roleId: string,
  asOf?: RoleAsOf
): Promise<readonly RoleHolder[]> {
  const { roles } = await listGrantRoleHolders({ viewerId, roleId, asOf });
  return (roles[0]?.holders ?? []).filter((h) => h.kind === "agent");
}

export interface RoleReapplyResult {
  /** Agents written now. */
  readonly updated: number;
  /** Agents whose change waits for approval (nothing written yet). */
  readonly proposed: number;
  /** Agents left as they were, by name. */
  readonly failed: ReadonlyArray<{ id: string; name: string | null }>;
}

/**
 * The spaces one agent's grants name, or `undefined` when its keys work in
 * different ones (one role write could not keep them all).
 */
async function spacesOf(
  holder: RoleHolder
): Promise<{ where?: string[] } | undefined> {
  const seen = new Map<string, string[] | undefined>();
  for (const keyId of holder.keyIds)
    for (const g of (await liveGrantsOf(keyId)) ?? []) {
      const spaces = g.workspaceIds?.length
        ? [...g.workspaceIds].sort()
        : undefined;
      seen.set(JSON.stringify(spaces ?? null), spaces);
    }
  if (seen.size > 1) return undefined;
  const [where] = seen.values();
  return where ? { where } : {};
}

export async function reapplyGrantRole(args: {
  roleId: string;
  previous: RoleAsOf["grant"];
  /** The role names spaces now: the role door then takes no `where`. */
  roleNamesSpaces: boolean;
  actorId: string;
}): Promise<RoleReapplyResult> {
  const holders = await agentHoldersOfRole(args.actorId, args.roleId, {
    roleId: args.roleId,
    grant: args.previous,
  });
  // A role that named its spaces gave them; otherwise they are the agent's own.
  const keepsOwnSpaces =
    !args.roleNamesSpaces && !args.previous.workspaceIds?.length;
  let updated = 0;
  let proposed = 0;
  const failed: RoleReapplyResult["failed"][number][] = [];
  // One at a time: each write re-clips and records its own facts.
  for (const h of holders) {
    if (h.state !== "holds") continue;
    const own = keepsOwnSpaces ? await spacesOf(h) : {};
    if (!own) {
      failed.push({ id: h.id, name: h.name });
      continue;
    }
    try {
      const out = await changeHolderAccess({
        ref: { kind: "agent", id: h.id },
        change: { kind: "role", roleId: args.roleId, ...own },
        actorId: args.actorId,
      });
      if (out.status === "proposed") proposed++;
      else updated++;
    } catch (err) {
      // A refusal for this agent (its computer's limit, no working key); the
      // others still get the role. Anything else is a real failure.
      if (!(err instanceof TRPCError)) throw err;
      failed.push({ id: h.id, name: h.name });
    }
  }
  return { updated, proposed, failed };
}
