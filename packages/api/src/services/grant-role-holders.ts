/**
 * Who holds each role (pod-wide roles, founder decision 11 Dec 2026): per
 * role, the agents, computers, apps and people's keys whose LIVE grant came
 * from it, and HOW each one holds it (T2 "honest holders", founder decision
 * D1 of 22 Dec 2026: "record the built-in role on the grant"). The Roles
 * page shows them; each holder opens through `access.forHolder({ kind, id })`,
 * an agent's role chip and `access.list` read the same answer.
 *
 * Lineage first, per holder:
 *  - `lineage`: one of its grants names the role it was given from, a stored
 *    role (`grants.role_id`) or a built-in one (`grants.preset_id`, 0561).
 *    A role is a template, so a holder keeps the copy it got, and the copy
 *    may have moved since. Its `state` says how it compares with the role
 *    NOW, over ALL its live grants:
 *      `holds`      every grant equals the role: the same permissions, and
 *                   the same place (spaces, projects, objects). A role that
 *                   names no space is given with a `where` by the role door,
 *                   so its holder's spaces are its own, never compared;
 *      `narrowed`   it differs because its computer clipped it: every grant
 *                   is within the role and within the computer's live
 *                   grants, and the computer does not hold the whole role
 *                   (the clip is cumulative: see `driftState`);
 *      `customised` anything else (a level changed, a grant added, the
 *                   place moved). It keeps the role's name: "Normal ·
 *                   customised", never "Custom" for a known origin.
 *  - `value` (legacy): a holder none of whose grants records lineage
 *    (minted before 0561, or by hand) is matched grant by grant by its
 *    PERMISSIONS against the built-in roles (`matchGrantRole`), as before
 *    lineage existed; narrowing is not compared ("Normal, only in Sales"
 *    still reads as Normal), so its state is `holds`.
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
import {
  GRANT_PRESETS,
  matchGrantRole,
  type GrantRole,
} from "@synap-core/types/grants";
import { isPodAdmin } from "../utils/workspace-role.js";
import {
  grantWithinLive,
  liveGrantsOfPrincipal,
  type LiveGrantScope,
} from "./key-grant.js";

/** A holder, in the `access.forHolder` vocabulary (a device reads as its computer). */
export type RoleHolderKind = "agent" | "computer" | "app" | "key";

/** How a holder holds its role now (see the module doc). */
export type RoleHoldState = "holds" | "customised" | "narrowed";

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
  /** `lineage` = given from the role; `value` = no lineage, same permissions as a built-in role. */
  readonly match: "lineage" | "value";
  readonly state: RoleHoldState;
}

export interface RoleHolders {
  /** A stored role's uuid, or a preset's id (`GRANT_PRESETS`). */
  readonly roleId: string;
  readonly stored: boolean;
  /**
   * `lineage` when every holder was given from the role (a stored role
   * always: it is never matched by value); `value` when a holder is only
   * matched by its permissions ("same access as").
   */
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

/** The place a role or a grant pins (null = not pinned on that axis). */
interface Shape {
  readonly permissions: readonly string[];
  readonly workspaceIds?: readonly string[] | null;
  readonly projectIds?: readonly string[] | null;
  readonly entityIds?: readonly string[] | null;
}

const pinned = (v: readonly string[] | null | undefined) =>
  v && v.length > 0 ? [...new Set(v)].sort() : null;

/** One pinning axis, equal when both pin the same ids (or neither pins). */
const samePin = (
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined
) => JSON.stringify(pinned(a)) === JSON.stringify(pinned(b));

/** Does `g` give exactly the role? The spaces count only when the role names them. */
function equalsRole(g: Shape, role: GrantRole): boolean {
  return (
    !!matchGrantRole({ permissions: [...g.permissions] }, [role]) &&
    samePin(g.projectIds, role.grant.projectIds) &&
    samePin(g.entityIds, role.grant.entityIds) &&
    (!pinned(role.grant.workspaceIds) ||
      samePin(g.workspaceIds, role.grant.workspaceIds))
  );
}

/**
 * A lineage holder that no longer equals its role: `narrowed` when its
 * computer cut it, else `customised`.
 *
 * The clip is cumulative: each grant write on the computer cuts what the
 * agent ALREADY holds (`clipHostedAgentGrants`) and never gives back, so a
 * part the computer lacked once stays gone after the computer regains it
 * (role given under a computer without `facet.read`, computer later set to
 * see records: the agent still has no `facet.read`). One clip of the role
 * under today's computer is therefore not what the agent holds. The holder is
 * read against the two bounds instead: every grant within the role (in its
 * own spaces when the role names none) and within the computer, and the
 * computer does not hold the whole role there (so the clip did cut it).
 * Limit: no clip history is stored, so a person's lowering of a hosted agent
 * whose computer also cuts its role reads as narrowed.
 */
function driftState(
  role: GrantRole,
  held: readonly Shape[],
  computerGrants: readonly LiveGrantScope[] | null
): "customised" | "narrowed" {
  if (!computerGrants) return "customised";
  const bound = (s: Shape): LiveGrantScope => ({
    permissions: [...s.permissions],
    workspaceIds: pinned(s.workspaceIds),
    projectIds: pinned(s.projectIds),
    entityIds: pinned(s.entityIds),
    expiresAt: null,
  });
  // The role as this grant was given it: its own spaces, or the grant's.
  const roleAt = (g: Shape) =>
    bound({
      ...role.grant,
      workspaceIds: pinned(role.grant.workspaceIds) ?? g.workspaceIds,
    });
  const within = (g: Shape, live: readonly LiveGrantScope[]) =>
    g.permissions.length === 0 || grantWithinLive(g, live) !== null;
  const cut = held.filter((g) => g.permissions.length > 0);
  return cut.length > 0 &&
    cut.every((g) => within(g, [roleAt(g)]) && within(g, computerGrants)) &&
    cut.some((g) => !within(roleAt(g), computerGrants))
    ? "narrowed"
    : "customised";
}

/** A stored role in the shared `GrantRole` shape (its permissions and place). */
function storedRole(r: {
  id: string;
  name: string;
  permissions: string[];
  workspaceIds: string[] | null;
  projectIds: string[] | null;
  entityIds: string[] | null;
}): GrantRole {
  return {
    id: r.id,
    name: r.name,
    description: "",
    stored: true,
    grant: {
      permissions: r.permissions,
      workspaceIds: r.workspaceIds,
      projectIds: r.projectIds,
      entityIds: r.entityIds,
    },
  };
}

export async function listGrantRoleHolders(args: {
  viewerId: string;
  /** The call came through an agent's key (an agent never manages a role). */
  viaAgent?: boolean;
  roleId?: string;
  now?: Date;
  /** Read a stored role's holders as if it still gave this (`reapply`). */
  asOf?: RoleAsOf;
}): Promise<GrantRoleHoldersResult> {
  const { admin, roles } = await readRoleHolders(
    args.viewerId,
    args.now,
    args.asOf
  );
  return {
    canManage: admin && !args.viaAgent,
    scope: admin ? "pod" : "mine",
    roles: args.roleId ? roles.filter((r) => r.roleId === args.roleId) : roles,
  };
}

/** A stored role as it was before an edit (roles keep no history). */
export interface RoleAsOf {
  readonly roleId: string;
  readonly grant: Shape;
}

/** The ONE derivation: every role the viewer sees and how each holder holds it. */
async function readRoleHolders(
  viewerId: string,
  now: Date = new Date(),
  asOf?: RoleAsOf
): Promise<{
  admin: boolean;
  roles: RoleHolders[];
  /** Every role the viewer sees, by id (built-in and stored). */
  roleOf: ReadonlyMap<string, GrantRole>;
}> {
  const [admin, storedRows] = await Promise.all([
    isPodAdmin(viewerId),
    new GrantRoleRepository(db).listVisible(viewerId),
  ]);
  const stored = storedRows.map((r) => {
    const role = storedRole(r);
    return asOf?.roleId === r.id
      ? {
          ...role,
          grant: {
            permissions: [...asOf.grant.permissions],
            workspaceIds: pinned(asOf.grant.workspaceIds),
            projectIds: pinned(asOf.grant.projectIds),
            entityIds: pinned(asOf.grant.entityIds),
          },
        }
      : role;
  });
  const presetOf = new Map(GRANT_PRESETS.map((p) => [p.id, p]));
  const storedOf = new Map(stored.map((r) => [r.id, r]));

  const live = and(
    isNull(grants.revokedAt),
    or(isNull(grants.expiresAt), gt(grants.expiresAt, now)),
    eq(apiKeys.isActive, true),
    isNull(apiKeys.revokedAt),
    or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now))
  );
  const rows = await db
    .select({
      grantId: grants.id,
      grantedAt: grants.createdAt,
      keyId: apiKeys.id,
      keyName: apiKeys.keyName,
      keyUserId: apiKeys.userId,
      onBehalfOf: grants.onBehalfOf,
      roleId: grants.roleId,
      presetId: grants.presetId,
      permissions: grants.permissions,
      workspaceIds: grants.workspaceIds,
      projectIds: grants.projectIds,
      entityIds: grants.entityIds,
    })
    .from(grants)
    .innerJoin(apiKeys, eq(apiKeys.id, grants.apiKeyId))
    .where(admin ? live : and(live, eq(grants.onBehalfOf, viewerId)));

  const userIds = [...new Set(rows.map((r) => r.keyUserId))];
  const userRows: Array<{
    id: string;
    name: string | null;
    userType: string;
    agentType: string | null;
    hostUserId: string | null;
  }> =
    userIds.length === 0
      ? []
      : await db
          .select({
            id: users.id,
            name: users.name,
            userType: users.userType,
            agentType: users.agentType,
            hostUserId: users.hostUserId,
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

  // Each holder with all its live grants: its role is read over all of them.
  const byHolder = new Map<
    string,
    { h: ReturnType<typeof holderOf>; rows: (typeof rows)[number][] }
  >();
  for (const r of rows) {
    const h = holderOf(r);
    const key = `${h.kind}:${h.id}`;
    const entry = byHolder.get(key) ?? { h, rows: [] };
    entry.rows.push(r);
    byHolder.set(key, entry);
  }

  // A hosted agent's computer limit, read once per computer and only for a
  // holder that differs from its role.
  const computerGrants = new Map<string, Promise<LiveGrantScope[]>>();
  const computerOf = (h: ReturnType<typeof holderOf>) => {
    const hostId = h.kind === "agent" ? userOf.get(h.id)?.hostUserId : null;
    if (!hostId) return null;
    let read = computerGrants.get(hostId);
    if (!read) {
      read = liveGrantsOfPrincipal(hostId);
      computerGrants.set(hostId, read);
    }
    return read;
  };

  // roleId → holder key → holder
  const byRole = new Map<string, Map<string, RoleHolder>>();
  const add = (
    roleId: string,
    h: ReturnType<typeof holderOf>,
    held: readonly (typeof rows)[number][],
    match: RoleHolder["match"],
    state: RoleHoldState
  ) => {
    const key = `${h.kind}:${h.id}`;
    const holders = byRole.get(roleId) ?? new Map<string, RoleHolder>();
    const prev = holders.get(key);
    holders.set(key, {
      ...h,
      onBehalfOf: held[0]!.onBehalfOf,
      keyIds: [
        ...new Set([...(prev?.keyIds ?? []), ...held.map((r) => r.keyId)]),
      ],
      match,
      state,
    });
    byRole.set(roleId, holders);
  };

  for (const { h, rows: held } of byHolder.values()) {
    // Two keys may carry two roles: the newest grant's role is shown (then
    // the higher id), never the order the database happened to return.
    const given = held
      .filter((r) => r.roleId || r.presetId)
      .sort(
        (a, b) =>
          b.grantedAt.getTime() - a.grantedAt.getTime() ||
          b.grantId.localeCompare(a.grantId)
      )[0];
    if (given) {
      // Lineage to a role the viewer cannot see (archived, someone's own) or
      // to a built-in role that no longer exists is not shown; the grant
      // still holds what it was given, and is never matched by value.
      const role = given.roleId
        ? storedOf.get(given.roleId)
        : presetOf.get(given.presetId!);
      if (!role) continue;
      const holds = held.every((g) => equalsRole(g, role));
      const computer = holds ? null : computerOf(h);
      add(
        role.id,
        h,
        held,
        "lineage",
        holds
          ? "holds"
          : driftState(role, held, computer ? await computer : null)
      );
      continue;
    }
    for (const r of held) {
      const preset = matchGrantRole(
        { permissions: r.permissions },
        GRANT_PRESETS
      );
      if (preset) add(preset.id, h, [r], "value", "holds");
    }
  }

  const list = (roleId: string) => [...(byRole.get(roleId)?.values() ?? [])];
  const roles: RoleHolders[] = [
    ...GRANT_PRESETS.map((p) => {
      const holders = list(p.id);
      return {
        roleId: p.id,
        stored: false,
        match:
          holders.length > 0 && holders.every((x) => x.match === "lineage")
            ? ("lineage" as const)
            : ("value" as const),
        holders,
      };
    }),
    ...stored.map((r) => ({
      roleId: r.id,
      stored: true,
      match: "lineage" as const,
      holders: list(r.id),
    })),
  ];
  return {
    admin,
    roles,
    roleOf: new Map<string, GrantRole>([...presetOf, ...storedOf]),
  };
}

/** The role one holder holds, for a list that names it beside the holder. */
export interface HeldGrantRole {
  /** A stored role's uuid, or a built-in role's id (`GRANT_PRESETS`). */
  readonly id: string;
  /** A stored role's name as written; a built-in role's is named by its id. */
  readonly name: string;
  readonly state: RoleHoldState;
}

/**
 * Each holder's role, by `<kind>:<id>` (`access.list`): the SAME derivation
 * as {@link listGrantRoleHolders}, read once for the viewer. A holder listed
 * under two roles (a legacy holder whose keys match two built-in roles by
 * value) keeps the first: built-in roles first, in their order.
 */
export async function heldGrantRolesOf(
  viewerId: string,
  now?: Date
): Promise<Map<string, HeldGrantRole>> {
  const { roles, roleOf } = await readRoleHolders(viewerId, now);
  const out = new Map<string, HeldGrantRole>();
  for (const r of roles)
    for (const h of r.holders) {
      const key = `${h.kind}:${h.id}`;
      if (out.has(key)) continue;
      out.set(key, {
        id: r.roleId,
        name: roleOf.get(r.roleId)!.name,
        state: h.state,
      });
    }
  return out;
}
