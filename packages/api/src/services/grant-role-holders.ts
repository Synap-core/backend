/**
 * Who holds each role (pod-wide roles, founder decision 11 Dec 2026): per
 * role, the agents, computers, apps and people's keys whose LIVE grant came
 * from it. The Roles page shows them; each holder opens through
 * `access.forHolder({ kind, id })`.
 *
 * Two ways a grant is tied to a role, and the response says which:
 *  - `lineage` (a stored role): the grant's `role_id`, stamped when the key
 *    was minted from the role (`grantRoleLineage`). A role is a template, so
 *    a holder keeps the copy it got: editing the role changes no holder.
 *  - `value` (a built-in preset, `GRANT_PRESETS`): presets record no lineage,
 *    so a grant with no `role_id` is matched by its PERMISSIONS, the same
 *    rule the selector uses (`matchGrantRole`). Narrowing (spaces, projects,
 *    objects) is not compared: "Standard, only in Sales" still reads as
 *    Standard. The UI labels these as "same access as", not "made from".
 *
 * Only live grants on live keys count (not revoked, not expired, key on).
 * A pod admin sees every holder of the pod; anyone else sees the holders
 * acting on their own behalf (`grants.on_behalf_of`), so a member never reads
 * another person's keys here. A failed read throws; an empty list is "no
 * holder".
 */

import {
  and,
  db,
  eq,
  gt,
  inArray,
  isNull,
  or,
  GrantRoleRepository,
} from "@synap/database";
import { apiKeys, apps, grants, users } from "@synap/database/schema";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { GRANT_PRESETS, matchGrantRole } from "@synap-core/types/grants";
import { isPodAdmin } from "../utils/workspace-role.js";

/** A holder, in the `access.forHolder` vocabulary (a device reads as its computer). */
export type RoleHolderKind = "agent" | "computer" | "app" | "key";

export interface RoleHolder {
  readonly kind: RoleHolderKind;
  /** agent / computer: the user id; app: its public id; key: the key id. */
  readonly id: string;
  /** Its name (agent, computer, app) or the key's name; null when unnamed. */
  readonly name: string | null;
  /** The person whose access bounds it. */
  readonly onBehalfOf: string;
  /** The live keys through which it holds the role. */
  readonly keyIds: readonly string[];
}

export interface RoleHolders {
  /** A stored role's uuid, or a preset's id (`GRANT_PRESETS`). */
  readonly roleId: string;
  readonly stored: boolean;
  /** `lineage` = minted from the role; `value` = same permissions as the preset. */
  readonly match: "lineage" | "value";
  readonly holders: readonly RoleHolder[];
}

export interface GrantRoleHoldersResult {
  /** True when the viewer may create, edit and archive roles (a pod admin, signed in as themself). */
  readonly canManage: boolean;
  /** `pod`: every holder of the pod; `mine`: only those acting for the viewer. */
  readonly scope: "pod" | "mine";
  /** Presets first (built-in order), then the stored roles the viewer sees, by name. */
  readonly roles: readonly RoleHolders[];
}

export async function listGrantRoleHolders(args: {
  viewerId: string;
  /** The call came through an agent's key (an agent never manages a role). */
  viaAgent?: boolean;
  roleId?: string;
  now?: Date;
}): Promise<GrantRoleHoldersResult> {
  const now = args.now ?? new Date();
  const [admin, stored] = await Promise.all([
    isPodAdmin(args.viewerId),
    new GrantRoleRepository(db).listVisible(args.viewerId),
  ]);
  const storedIds = new Set(stored.map((r) => r.id));

  const live = and(
    isNull(grants.revokedAt),
    or(isNull(grants.expiresAt), gt(grants.expiresAt, now)),
    eq(apiKeys.isActive, true),
    isNull(apiKeys.revokedAt),
    or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now))
  );
  const rows = await db
    .select({
      keyId: apiKeys.id,
      keyName: apiKeys.keyName,
      keyUserId: apiKeys.userId,
      onBehalfOf: grants.onBehalfOf,
      roleId: grants.roleId,
      permissions: grants.permissions,
    })
    .from(grants)
    .innerJoin(apiKeys, eq(apiKeys.id, grants.apiKeyId))
    .where(admin ? live : and(live, eq(grants.onBehalfOf, args.viewerId)));

  const userIds = [...new Set(rows.map((r) => r.keyUserId))];
  const userRows: Array<{
    id: string;
    name: string | null;
    userType: string;
    agentType: string | null;
  }> =
    userIds.length === 0
      ? []
      : await db
          .select({
            id: users.id,
            name: users.name,
            userType: users.userType,
            agentType: users.agentType,
          })
          .from(users)
          .where(inArray(users.id, userIds));
  const appRows: Array<{
    publicId: string;
    name: string;
    agentUserId: string | null;
  }> =
    userIds.length === 0
      ? []
      : await db
          .select({
            publicId: apps.publicId,
            name: apps.name,
            agentUserId: apps.agentUserId,
          })
          .from(apps)
          .where(
            and(inArray(apps.agentUserId, userIds), isNull(apps.removedAt))
          );
  const userOf = new Map(userRows.map((u) => [u.id, u]));
  const appOf = new Map(appRows.map((a) => [a.agentUserId, a]));

  /** The holder a key reads as: its app, computer or agent, else the person's key. */
  const holderOf = (r: (typeof rows)[number]) => {
    const app = appOf.get(r.keyUserId);
    if (app) return { kind: "app" as const, id: app.publicId, name: app.name };
    const u = userOf.get(r.keyUserId);
    if (u?.userType === "agent")
      return {
        kind:
          u.agentType === MACHINE_AGENT_TYPE
            ? ("computer" as const)
            : ("agent" as const),
        id: u.id,
        name: u.name ?? null,
      };
    return { kind: "key" as const, id: r.keyId, name: r.keyName };
  };

  // roleId → holder key → holder
  const byRole = new Map<string, Map<string, RoleHolder>>();
  for (const r of rows) {
    let roleId: string | undefined;
    if (r.roleId) {
      // Lineage to a role the viewer cannot see (archived, someone's own) is
      // not shown; the grant still holds what it was given.
      if (storedIds.has(r.roleId)) roleId = r.roleId;
    } else {
      roleId = matchGrantRole(
        { permissions: r.permissions },
        GRANT_PRESETS
      )?.id;
    }
    if (!roleId) continue;
    const h = holderOf(r);
    const key = `${h.kind}:${h.id}`;
    const holders = byRole.get(roleId) ?? new Map<string, RoleHolder>();
    const prev = holders.get(key);
    holders.set(key, {
      ...h,
      onBehalfOf: r.onBehalfOf,
      keyIds: prev ? [...new Set([...prev.keyIds, r.keyId])] : [r.keyId],
    });
    byRole.set(roleId, holders);
  }

  const list = (roleId: string) => [...(byRole.get(roleId)?.values() ?? [])];
  const roles: RoleHolders[] = [
    ...GRANT_PRESETS.map((p) => ({
      roleId: p.id,
      stored: false,
      match: "value" as const,
      holders: list(p.id),
    })),
    ...stored.map((r) => ({
      roleId: r.id,
      stored: true,
      match: "lineage" as const,
      holders: list(r.id),
    })),
  ];
  return {
    canManage: admin && !args.viaAgent,
    scope: admin ? "pod" : "mine",
    roles: args.roleId ? roles.filter((r) => r.roleId === args.roleId) : roles,
  };
}
