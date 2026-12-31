/**
 * ONE reading of what a holder can do, over the stores that already hold it
 * (Access in pod admin P1, founder decision 1 of 29 Nov 2026: no new store,
 * every line carries where it comes from). The model is the pure one in
 * `@synap-core/types/grants` (`resolveHolderAccess`, `areaLevels`); this file
 * only LOADS its inputs and decides who may read and change them.
 *
 *   agent    — its limit as the gate reads it (`readAgentLimit`: its keys'
 *              grants, else `users.agent_metadata.capabilities`), its keys,
 *              and its computer's limit when it is hosted (`host_user_id`);
 *   computer — the machine user's own keys; its hosted agents (decision 4:
 *              "agents here can have at most this");
 *   device   — `devices.principal_user_id` → the machine user → as computer;
 *   key      — one key's live grants (+ its holder's computer, if hosted);
 *   app      — the app agent's keys (what the app asked and was given);
 *   member   — the person's role: a pod admin is Full everywhere, else each
 *              space's role (viewer → See, editor → Change, admin/owner →
 *              Full), every area but Secrets below Full.
 *
 * WHO may read and change (decision 2): the holder's owner (the person a key
 * acts for, an agent's or computer's creator, an app's owner, a device's
 * owner, a member themself for reading) and every pod admin. Anyone else
 * learns nothing (NOT_FOUND), the rule of `apiKeys.setGrants`.
 *
 * `listHolderAccess` (Access P4, "Who can do what"): EVERY holder of the pod
 * in one read, for its owner or a pod admin only. Batched: one read per
 * store (users, keys, grants, apps, devices, spaces, memberships), then the
 * same pure reading per holder, never a query per holder.
 *
 * Every reading is worded in the viewer's language (`users.locale`,
 * `viewerLocale`): the sentence is the vocabulary's catalog, never English
 * spliced here.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  eq,
  GrantRepository,
  inArray,
  isNull,
  membershipHolderIds,
  isEditedDefault,
  GUEST_PROJECT_ROLE,
  namesSubject,
  ne,
  rolesOfSeats,
  type KeyReach,
  type TeamRoleView,
} from "@synap/database";
import {
  apiKeys,
  apps,
  devices,
  podMembers,
  projectMembers,
  projects,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import {
  agentLimitFrom,
  readAgentLimitFold,
  type AgentLimitFoldMark,
} from "@synap/database/agent-governance";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { resolveLocale, type Locale } from "@synap-core/types/i18n";
import {
  AREA_LEVELS,
  describedPermissions,
  GRANT_SUBJECT_CATALOG,
  limitedAtPod,
  limitedOnProjects,
  memberRolePermissions,
  resolveHolderAccess,
  type AccessAreaId,
  type AccessSource,
  type AreaAccess,
  type AreaLevel,
  type HolderAccess,
  type HolderKeyInput,
  type KeyAccess,
  parsePlace,
  placeSpaceIds,
  type KeyAccessGrant,
} from "@synap-core/types/grants";
import {
  getPodAdminRole,
  isPodAdmin,
  podAdminRolesOf,
  type PodAdminRole,
} from "../utils/workspace-role.js";
import { GRANT_READ_SPECS } from "../access/grant-read.js";
import { liveGrantsOfPrincipal } from "./key-grant.js";
import {
  heldGrantRolesOf,
  type HeldGrantRole,
  type RoleHoldState,
} from "./grant-role-holders.js";

export const HOLDER_KINDS = [
  "agent",
  "computer",
  "device",
  "key",
  "app",
  "member",
] as const;
export type AccessHolderKind = (typeof HOLDER_KINDS)[number];

export interface AccessHolderRef {
  readonly kind: AccessHolderKind;
  readonly id: string;
}

/** How a surface changes this holder's access. */
export type AccessChangeDoor =
  /** The Change dialog (`access.change`). */
  | "editor"
  /** An app's access is changed on the app's page (`apps.updateAccess`). */
  | "app-page"
  /** Nothing to change here: ended, a device with no runner, a member's role. */
  | "none";

export interface AccessReadingLine {
  readonly label: string | null;
  readonly sentence: string;
  readonly source: AccessSource | null;
}

export interface HostedAgentSummary {
  readonly id: string;
  readonly name: string;
  readonly state: HolderAccess["state"];
  readonly sentence: string;
  /** Areas this computer holds it below what its own sources allow. */
  readonly held: number;
}

export interface AccessReading {
  readonly holder: {
    readonly kind: AccessHolderKind;
    readonly id: string;
    readonly name: string;
  };
  readonly state: HolderAccess["state"];
  readonly sentence: string;
  readonly areas: readonly AreaAccess[];
  readonly where: HolderAccess["where"];
  readonly lines: readonly AccessReadingLine[];
  /** A hosted agent's (or its key's) computer: its limit, per area. */
  readonly ceiling: {
    readonly source: AccessSource;
    readonly levels: Readonly<Record<AccessAreaId, AreaLevel>>;
  } | null;
  /** A computer or device: the most its agents can have, and who they are. */
  readonly hosted: {
    readonly source: AccessSource;
    readonly levels: Readonly<Record<AccessAreaId, AreaLevel>>;
    readonly agents: readonly HostedAgentSummary[];
    readonly total: number;
  } | null;
  /** The viewer may change it (owner or pod admin). */
  readonly mayChange: boolean;
  readonly changeDoor: AccessChangeDoor;
}

/** How many hosted agents a computer's panel lists before "Show all N". */
export const HOSTED_AGENTS_SHOWN = 3;

const notFound = (what: string) =>
  new TRPCError({ code: "NOT_FOUND", message: `${what} not found` });

type KeyRow = typeof apiKeys.$inferSelect;
type UserRow = typeof users.$inferSelect;

const UNGRANTED: KeyReach = { access: "ungranted", grants: [] };

async function reachOf(keyIds: readonly string[]) {
  const reach = await new GrantRepository(db).reachForKeys(keyIds);
  return (id: string): KeyReach => reach.get(id) ?? UNGRANTED;
}

function keyIsLive(k: KeyRow, now: number): boolean {
  return (
    k.isActive && !k.revokedAt && !(k.expiresAt && k.expiresAt.getTime() <= now)
  );
}

/** A key as the holder reading takes it (a switched-off key reads as revoked). */
function keyInput(k: KeyRow, reach: KeyReach): HolderKeyInput {
  return {
    id: k.id,
    name: k.keyName,
    access: reach.access as KeyAccess,
    grants: reach.grants as KeyAccessGrant[],
    expiresAt: k.expiresAt ?? null,
    lastUsedAt: k.lastUsedAt ?? null,
    revokedAt: k.revokedAt ?? (k.isActive ? null : new Date(0)),
  };
}

function levelsOf(
  areas: readonly AreaAccess[]
): Record<AccessAreaId, AreaLevel> {
  const out = {} as Record<AccessAreaId, AreaLevel>;
  for (const a of areas) out[a.area] = a.level;
  return out;
}

function linesOf(h: HolderAccess): AccessReadingLine[] {
  return h.lines.map((l) => ({
    label: l.label,
    sentence: l.summary.sentence,
    source: l.source,
  }));
}

async function viewerIsAdmin(viewerId: string): Promise<boolean> {
  return isPodAdmin(viewerId);
}

async function userById(id: string): Promise<UserRow | undefined> {
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return row;
}

async function keysOfUser(userId: string): Promise<KeyRow[]> {
  return db.select().from(apiKeys).where(eq(apiKeys.userId, userId));
}

/** A computer's limit: the live grants of its own keys, named for it. */
async function computerCeiling(host: UserRow): Promise<{
  source: AccessSource;
  grants: KeyAccessGrant[];
}> {
  const live = await liveGrantsOfPrincipal(host.id);
  return {
    source: { kind: "computer", id: host.id, name: host.name ?? "Computer" },
    grants: live as KeyAccessGrant[],
  };
}

function capabilitiesOf(u: UserRow): string[] | null {
  const meta = (u.agentMetadata ?? null) as { capabilities?: unknown } | null;
  return Array.isArray(meta?.capabilities)
    ? (meta!.capabilities as string[])
    : null;
}

async function appOfAgent(agentUserId: string) {
  const [row] = await db
    .select({ id: apps.id, publicId: apps.publicId, name: apps.name })
    .from(apps)
    .where(eq(apps.agentUserId, agentUserId))
    .limit(1);
  return row ?? null;
}

// ─── Per holder ──────────────────────────────────────────────────────────

type ReachOf = (keyId: string) => KeyReach;
type Ceiling = { source: AccessSource; grants: KeyAccessGrant[] };

/**
 * The agent's limit as the gate's rung 1 reads it, from the rows already
 * loaded: the same decision (`agentLimitFrom`, behind `readAgentLimit`) on
 * the union of its live keys' live grants. An agent not judged yet is shown
 * as the gate's next read will judge it; this read stamps nothing. Pure.
 */
function agentLimitOf(
  agent: UserRow,
  keys: readonly KeyRow[],
  reach: ReachOf,
  mark: AgentLimitFoldMark | null,
  now: number
): string[] | null {
  const live = new Set<string>();
  for (const k of keys) {
    if (!keyIsLive(k, now)) continue;
    const r = reach(k.id);
    if (r.access !== "granted") continue;
    for (const g of r.grants) for (const p of g.permissions) live.add(p);
  }
  const limit = agentLimitFrom({
    mark,
    agentUserId: agent.id,
    capabilities: capabilitiesOf(agent),
    live: live.size > 0 ? [...live] : null,
  });
  return limit.permissions ? [...limit.permissions] : null;
}

/** An agent's reading from its loaded keys and its computer's limit (pure). */
function agentHolderOf(
  agent: UserRow,
  keys: readonly KeyRow[],
  reach: ReachOf,
  ceiling: Ceiling | null,
  mark: AgentLimitFoldMark | null,
  now: number,
  locale?: Locale
): HolderAccess {
  return resolveHolderAccess({
    kind: "agent",
    id: agent.id,
    name: agent.name ?? "Agent",
    limits: {
      source: "capabilities",
      capabilities: agentLimitOf(agent, keys, reach, mark, now),
    },
    keys: keys.map((k) => keyInput(k, reach(k.id))),
    ceiling,
    now,
    locale,
  });
}

/** An agent: its limits ∩ its live keys ∩ its computer. */
async function agentAccess(agent: UserRow, now: number, locale?: Locale) {
  const keys = await keysOfUser(agent.id);
  const reach = await reachOf(keys.map((k) => k.id));
  const host = agent.hostUserId ? await userById(agent.hostUserId) : undefined;
  const ceiling = host ? await computerCeiling(host) : null;
  const mark = await readAgentLimitFold(db);
  const access = agentHolderOf(agent, keys, reach, ceiling, mark, now, locale);
  return { access, ceiling, host: host ?? null, keys };
}

/** A computer's reading from its loaded keys: their live grants' union (pure). */
function computerHolderOf(
  machine: UserRow,
  keys: readonly KeyRow[],
  reach: ReachOf,
  kind: "computer" | "device",
  name: string,
  now: number,
  locale?: Locale
): { access: HolderAccess; source: AccessSource } {
  const live = keys.filter((k) => keyIsLive(k, now));
  const grants = live.flatMap((k) =>
    reach(k.id).access === "granted"
      ? (reach(k.id).grants as KeyAccessGrant[])
      : []
  );
  const access: KeyAccess =
    grants.length > 0 ? "granted" : live.length > 0 ? "ungranted" : "ended";
  const first = live[0];
  const source: AccessSource = {
    kind: "computer",
    id: machine.id,
    name: machine.name ?? name,
  };
  const holder = resolveHolderAccess({
    kind,
    id: machine.id,
    name,
    limits: {
      source: "grants",
      access: keys.length ? access : "ungranted",
      grants,
    },
    source: first ? { kind: "key", id: first.id, name: first.keyName } : source,
    now,
    locale,
  });
  return { access: holder, source };
}

/** A computer: the union of its own live keys' grants. */
async function computerAccess(
  machine: UserRow,
  kind: "computer" | "device",
  name: string,
  now: number,
  locale?: Locale
) {
  const keys = await keysOfUser(machine.id);
  const reach = await reachOf(keys.map((k) => k.id));
  return {
    ...computerHolderOf(machine, keys, reach, kind, name, now, locale),
    keys,
  };
}

async function hostedAgents(
  machine: UserRow,
  now: number,
  locale?: Locale
): Promise<{ agents: HostedAgentSummary[]; total: number }> {
  const rows = await db
    .select()
    .from(users)
    .where(eq(users.hostUserId, machine.id));
  const shown = rows.slice(0, HOSTED_AGENTS_SHOWN);
  const agents: HostedAgentSummary[] = [];
  for (const a of shown) {
    const { access } = await agentAccess(a, now, locale);
    agents.push({
      id: a.id,
      name: a.name ?? "Agent",
      state: access.state,
      sentence: access.sentence,
      held: access.areas.filter((x) => x.clippedBy?.source.kind === "computer")
        .length,
    });
  }
  return { agents, total: rows.length };
}

/** The seats of the people read (every person's when none is named). */
async function memberSeatsOf(
  userId?: string
): Promise<(userId: string) => MemberSeats> {
  const holders = userId ? membershipHolderIds(userId) : null;
  const [spaces, onProjects, atPod] = await Promise.all([
    db
      .select({
        userId: workspaceMembers.userId,
        workspaceId: workspaceMembers.workspaceId,
        role: workspaceMembers.role,
        teamRoleId: workspaceMembers.teamRoleId,
        invitedBy: workspaceMembers.invitedBy,
      })
      .from(workspaceMembers)
      .where(holders ? inArray(workspaceMembers.userId, holders) : undefined),
    // A guest's seat is no role given to a member (`nearestSeats`).
    db
      .select({
        userId: projectMembers.userId,
        projectId: projectMembers.projectId,
        homeId: projects.workspaceId,
        role: projectMembers.role,
        teamRoleId: projectMembers.teamRoleId,
      })
      .from(projectMembers)
      .leftJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(
        and(
          ne(projectMembers.role, GUEST_PROJECT_ROLE),
          holders ? inArray(projectMembers.userId, holders) : undefined
        )
      ),
    db
      .select({
        userId: podMembers.userId,
        role: podMembers.podRole,
        teamRoleId: podMembers.teamRoleId,
      })
      .from(podMembers)
      .where(
        and(
          isNull(podMembers.removedAt),
          holders ? inArray(podMembers.userId, holders) : undefined
        )
      ),
  ]);
  const held = await rolesOfSeats(db, [
    ...spaces.map((r) => ({ kind: "space" as const, ...seatColumns(r) })),
    ...onProjects.map((r) => ({ kind: "project" as const, ...seatColumns(r) })),
    ...atPod.map((r) => ({ kind: "pod" as const, ...seatColumns(r) })),
  ]);
  const roleAt = (i: number) => held[i]!.role;
  const seats = {
    spaces: spaces.map((r, i) => ({
      userId: r.userId,
      workspaceId: r.workspaceId,
      role: r.role,
      held: roleAt(i),
      given: !!(r.invitedBy || r.teamRoleId),
    })),
    projects: onProjects.map((r, i) => ({
      userId: r.userId,
      projectId: r.projectId,
      homeId: r.homeId,
      role: r.role,
      held: roleAt(spaces.length + i),
    })),
    pod: atPod.map((r, i) => ({
      userId: r.userId,
      held: roleAt(spaces.length + onProjects.length + i),
    })),
  };
  return (id) => {
    // One person was asked for: every row read is theirs (an agent's person).
    const theirs = <T extends { userId: string }>(rows: readonly T[]) =>
      userId ? [...rows] : rows.filter((r) => r.userId === id);
    return {
      spaces: theirs(seats.spaces),
      projects: theirs(seats.projects),
      pod: theirs(seats.pod)[0]?.held ?? null,
    };
  };
}

const seatColumns = (r: { role: string; teamRoleId: string | null }) => ({
  role: r.role,
  teamRoleId: r.teamRoleId,
});

type MemberSeat = {
  workspaceId: string;
  role: string;
  /** The team role the seat holds (`rolesOfSeats`, as enforcement reads it). */
  held: TeamRoleView;
  /** Somebody invited them, or gave them a role there: not a copied admin seat. */
  given: boolean;
};

type MemberSeats = {
  spaces: MemberSeat[];
  projects: Array<{
    projectId: string;
    /** The space the project sits in. */
    homeId: string | null;
    role: string;
    held: TeamRoleView;
  }>;
  pod: TeamRoleView | null;
};

/** Can the role limit its holder: one made for people, or an edited default? */
const limits = (held: TeamRoleView) => !held.systemKey || isEditedDefault(held);

/**
 * What a seat reads as. A default row reads as its member role, the one rule
 * shared with pod admin's Roles page (`member-roles.ts`), until an owner or
 * admin edits it: then, and for any other role, as what it lists and, where it
 * names nothing, as every read and its base's writes, the checks' own answer
 * (`describedPermissions`).
 */
const seatPermissions = (seat: { role: string; held: TeamRoleView }) =>
  limits(seat.held)
    ? describedPermissions(seat.held)
    : memberRolePermissions(seat.role);

/** The subjects a project role answers for: those whose rows are filed. */
const filedSubjects = () => [
  ...new Set(
    [...GRANT_READ_SPECS.values()].flatMap((s) => (s.filed ? [s.subject] : []))
  ),
];

/**
 * A member's grants, from the role each of their seats holds, place by place as
 * enforcement reads them (`personGrantOf`): Full everywhere for the pod's owner,
 * and for an admin whose pod role was not limited; else what each space seat
 * and each project seat gives. `limited`: the project roles that allow less
 * than that on what is filed there (a space's owner is never limited).
 * Pure.
 */
function memberGrantsOf(
  podRole: string | null,
  seats: MemberSeats
): {
  grants: KeyAccessGrant[];
  source: AccessSource;
  limited: { projectId: string; subjects: string[] }[];
  /** A limiting role held at the pod by somebody who is no admin. */
  atPod: { name: string; subjects: string[] } | null;
} {
  const owned = new Set(
    seats.spaces.filter((s) => s.role === "owner").map((s) => s.workspaceId)
  );
  const limited =
    podRole === "owner"
      ? []
      : seats.projects
          .filter((p) => limits(p.held) && !(p.homeId && owned.has(p.homeId)))
          .map((p) => ({
            projectId: p.projectId,
            subjects: filedSubjects().filter((s) =>
              namesSubject(p.held.permissions, s)
            ),
          }));
  const projectGrants = seats.projects.map((p): KeyAccessGrant => ({
    permissions: seatPermissions(p),
    projectIds: [p.projectId],
    expiresAt: null,
  }));
  const spaceGrants = (rows: readonly MemberSeat[]) =>
    rows.map((r): KeyAccessGrant => ({
      permissions: seatPermissions(r),
      workspaceIds: [r.workspaceId],
      expiresAt: null,
    }));
  if (podRole) {
    const source: AccessSource = {
      kind: "role",
      role: podRole,
      id: null,
      name: podRole,
    };
    // A role given at the pod answers wherever they hold no seat of their own.
    if (podRole !== "owner" && seats.pod && limits(seats.pod))
      return {
        grants: [
          { permissions: describedPermissions(seats.pod), expiresAt: null },
          ...spaceGrants(
            seats.spaces.filter((s) => s.given || s.role !== podRole)
          ),
          ...projectGrants,
        ],
        source,
        limited,
        atPod: null,
      };
    return {
      grants: [
        { permissions: ["*"], expiresAt: null },
        ...(limited.length > 0 ? projectGrants : []),
      ],
      source,
      limited,
      atPod: null,
    };
  }
  return {
    grants: [...spaceGrants(seats.spaces), ...projectGrants],
    source: { kind: "role", role: "member", id: null, name: "member" },
    limited,
    atPod:
      seats.pod && limits(seats.pod)
        ? {
            name: seats.pod.name,
            subjects: GRANT_SUBJECT_CATALOG.map((s) => s.subject).filter((s) =>
              namesSubject(seats.pod!.permissions, s)
            ),
          }
        : null,
  };
}

// ─── The door ────────────────────────────────────────────────────────────

export interface LoadedHolder {
  readonly reading: AccessReading;
  /** For `access.change`: what to write through. */
  readonly target:
    | {
        readonly kind: "key";
        readonly key: KeyRow;
        readonly hostId: string | null;
      }
    | {
        readonly kind: "agent";
        readonly agent: UserRow;
        readonly keys: readonly KeyRow[];
        readonly hostId: string | null;
      }
    | {
        readonly kind: "computer";
        readonly machine: UserRow;
        readonly keys: readonly KeyRow[];
      }
    | { readonly kind: "app"; readonly publicId: string }
    | { readonly kind: "none" };
}

/** Read one holder for this viewer, or NOT_FOUND when it is not theirs to see. */
export async function loadHolderAccess(
  ref: AccessHolderRef,
  viewerId: string,
  now: number = Date.now(),
  locale?: Locale
): Promise<LoadedHolder> {
  switch (ref.kind) {
    case "key": {
      const [key] = await db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.id, ref.id))
        .limit(1);
      if (!key) throw notFound("Key");
      const own = key.userId === viewerId || key.linkedUserId === viewerId;
      const admin = own ? false : await viewerIsAdmin(viewerId);
      if (!own && !admin) throw notFound("Key");
      const holderUser = await userById(key.userId);
      const host = holderUser?.hostUserId
        ? await userById(holderUser.hostUserId)
        : undefined;
      const ceiling = host ? await computerCeiling(host) : null;
      const reach = (await reachOf([key.id]))(key.id);
      const access = resolveHolderAccess({
        kind: "key",
        id: key.id,
        name: key.keyName,
        limits: {
          source: "grants",
          access: reach.access as KeyAccess,
          grants: reach.grants as KeyAccessGrant[],
        },
        expiresAt: key.expiresAt ?? null,
        lastUsedAt: key.lastUsedAt ?? null,
        revokedAt: key.revokedAt ?? (key.isActive ? null : new Date(0)),
        ceiling,
        now,
        locale,
      });
      const app = holderUser ? await appOfAgent(holderUser.id) : null;
      const changeDoor: AccessChangeDoor =
        access.state === "ended" ? "none" : app ? "app-page" : "editor";
      return {
        reading: {
          holder: { kind: "key", id: key.id, name: key.keyName },
          state: access.state,
          sentence: access.sentence,
          areas: access.areas,
          where: access.where,
          lines: linesOf(access),
          ceiling: ceiling
            ? {
                source: ceiling.source,
                levels: levelsOf(
                  resolveHolderAccess({
                    kind: "computer",
                    name: ceiling.source.name,
                    limits: {
                      source: "grants",
                      access: "granted",
                      grants: ceiling.grants,
                    },
                    now,
                  }).areas
                ),
              }
            : null,
          hosted: null,
          mayChange: true,
          changeDoor,
        },
        target: { kind: "key", key, hostId: host?.id ?? null },
      };
    }

    case "agent": {
      const agent = await userById(ref.id);
      if (
        !agent ||
        agent.userType !== "agent" ||
        agent.agentType === MACHINE_AGENT_TYPE
      )
        throw notFound("Agent");
      const own = agent.createdByUserId === viewerId;
      if (!own && !(await viewerIsAdmin(viewerId))) throw notFound("Agent");
      const { access, ceiling, host, keys } = await agentAccess(
        agent,
        now,
        locale
      );
      const app = await appOfAgent(agent.id);
      return {
        reading: {
          holder: { kind: "agent", id: agent.id, name: agent.name ?? "Agent" },
          state: access.state,
          sentence: access.sentence,
          areas: access.areas,
          where: access.where,
          lines: linesOf(access),
          ceiling:
            ceiling && host
              ? {
                  source: ceiling.source,
                  levels: levelsOf(
                    (
                      await computerAccess(
                        host,
                        "computer",
                        host.name ?? "",
                        now
                      )
                    ).access.areas
                  ),
                }
              : null,
          hosted: null,
          mayChange: true,
          changeDoor: app ? "app-page" : "editor",
        },
        target: { kind: "agent", agent, keys, hostId: host?.id ?? null },
      };
    }

    case "computer":
    case "device": {
      let machine: UserRow | undefined;
      let name: string;
      if (ref.kind === "device") {
        const [device] = await db
          .select()
          .from(devices)
          .where(and(eq(devices.id, ref.id), isNull(devices.retiredAt)))
          .limit(1);
        if (!device) throw notFound("Device");
        name = device.name;
        machine = device.principalUserId
          ? await userById(device.principalUserId)
          : undefined;
        const own = device.ownerUserId === viewerId;
        if (!own && !(await viewerIsAdmin(viewerId))) throw notFound("Device");
        if (!machine) {
          // A device with no runner never holds a key: it can do nothing.
          const nothing = resolveHolderAccess({
            kind: "device",
            id: device.id,
            name,
            limits: { source: "grants", access: "ungranted", grants: [] },
            now,
            locale,
          });
          return {
            reading: {
              holder: { kind: "device", id: device.id, name },
              state: nothing.state,
              sentence: nothing.sentence,
              areas: nothing.areas,
              where: nothing.where,
              lines: [],
              ceiling: null,
              hosted: null,
              mayChange: true,
              changeDoor: "none",
            },
            target: { kind: "none" },
          };
        }
      } else {
        machine = await userById(ref.id);
        if (!machine || machine.agentType !== MACHINE_AGENT_TYPE)
          throw notFound("Computer");
        name = machine.name ?? "Computer";
        const own = machine.createdByUserId === viewerId;
        if (!own && !(await viewerIsAdmin(viewerId)))
          throw notFound("Computer");
      }
      const { access, keys, source } = await computerAccess(
        machine,
        ref.kind,
        name,
        now,
        locale
      );
      const { agents, total } = await hostedAgents(machine, now, locale);
      return {
        reading: {
          holder: { kind: ref.kind, id: ref.id, name },
          state: access.state,
          sentence: access.sentence,
          areas: access.areas,
          where: access.where,
          lines: linesOf(access),
          ceiling: null,
          hosted: { source, levels: levelsOf(access.areas), agents, total },
          mayChange: true,
          changeDoor: access.state === "ended" ? "none" : "editor",
        },
        target: { kind: "computer", machine, keys },
      };
    }

    case "app": {
      const [app] = await db
        .select()
        .from(apps)
        .where(and(eq(apps.publicId, ref.id), isNull(apps.removedAt)))
        .limit(1);
      if (!app) throw notFound("App");
      const own = app.ownerUserId === viewerId;
      if (!own && !(await viewerIsAdmin(viewerId))) throw notFound("App");
      const keys = app.agentUserId ? await keysOfUser(app.agentUserId) : [];
      const reach = await reachOf(keys.map((k) => k.id));
      const live = keys.filter((k) => keyIsLive(k, now));
      const grants = live.flatMap((k) =>
        reach(k.id).access === "granted"
          ? (reach(k.id).grants as KeyAccessGrant[])
          : []
      );
      const access = resolveHolderAccess({
        kind: "app",
        id: app.publicId,
        name: app.name,
        limits: {
          source: "grants",
          access: app.revokedAt
            ? "ended"
            : grants.length > 0
              ? "granted"
              : "ungranted",
          grants,
        },
        revokedAt: app.revokedAt ?? null,
        now,
        locale,
      });
      return {
        reading: {
          holder: { kind: "app", id: app.publicId, name: app.name },
          state: access.state,
          sentence: access.sentence,
          areas: access.areas,
          where: access.where,
          lines: linesOf(access),
          ceiling: null,
          hosted: null,
          mayChange: own,
          changeDoor: access.state === "ended" ? "none" : "app-page",
        },
        target: { kind: "app", publicId: app.publicId },
      };
    }

    case "member": {
      const self = ref.id === viewerId;
      if (!self && !(await viewerIsAdmin(viewerId))) throw notFound("Member");
      const person = await userById(ref.id);
      if (!person || person.userType === "agent") throw notFound("Member");
      const { grants, source, limited, atPod } = memberGrantsOf(
        await getPodAdminRole(person.id),
        (await memberSeatsOf(person.id))(person.id)
      );
      const spaceIds = [
        ...new Set(grants.flatMap((g) => placeSpaceIds(parsePlace(g, "key")))),
      ];
      const names = spaceIds.length
        ? Object.fromEntries(
            (
              await db
                .select({ id: workspaces.id, name: workspaces.name })
                .from(workspaces)
                .where(inArray(workspaces.id, spaceIds))
            ).map((w) => [w.id, w.name])
          )
        : {};
      const name = person.name ?? person.email ?? "Member";
      const access = limitedAtPod(
        limitedOnProjects(
          resolveHolderAccess({
            kind: "member",
            id: person.id,
            name,
            limits: {
              source: "grants",
              access: grants.length > 0 ? "granted" : "ungranted",
              grants,
            },
            source,
            workspaceNames: names,
            now,
            locale,
          }),
          limited,
          locale
        ),
        atPod,
        locale
      );
      return {
        reading: {
          holder: { kind: "member", id: person.id, name },
          state: access.state,
          sentence: access.sentence,
          areas: access.areas,
          where: access.where,
          lines: linesOf(access),
          ceiling: null,
          hosted: null,
          mayChange: false,
          changeDoor: "none",
        },
        target: { kind: "none" },
      };
    }
  }
}

// ─── Every holder: "Who can do what" (Access P4) ─────────────────────────

/**
 * The role a holder holds, named beside it (T2 "honest holders"), so the
 * console never joins two reads:
 *  - `grant`: an agent, a computer (and its devices), an app or a person's
 *    key, from the ONE derivation of who holds each role
 *    (`grant-role-holders.ts`): the role's id, its name (a stored role's as
 *    written; a built-in role is named by its id) and how it holds it;
 *  - `pod`: a member's pod role, through THE pod-role reader (R3,
 *    `podAdminRolesOf`): `owner`, `admin`, else `member`;
 *  - `space`: with `space`, a member's role in that space (a pod owner or
 *    admin with no seat there keeps their pod role; anyone else with no seat
 *    there holds none).
 * Null: it holds no role (custom access, or nothing).
 */
export type AccessListRole =
  | {
      readonly source: "grant";
      readonly id: string;
      readonly name: string;
      readonly state: RoleHoldState;
    }
  | { readonly source: "pod"; readonly role: PodAdminRole | "member" }
  | { readonly source: "space"; readonly role: string };

/** One holder of the pod and what it can do, for the global page. */
export interface AccessListHolder {
  readonly kind: AccessHolderKind;
  readonly id: string;
  readonly name: string;
  readonly state: HolderAccess["state"];
  readonly sentence: string;
  readonly areas: readonly AreaAccess[];
  /** A hosted agent's computer, a device's machine user; else null. */
  readonly computerId: string | null;
  readonly role: AccessListRole | null;
}

export interface AccessList {
  readonly holders: readonly AccessListHolder[];
  /** The pod's spaces by name, for "in Sales" beside an area. */
  readonly spaces: readonly { readonly id: string; readonly name: string }[];
}

/** The viewer's language (`users.locale`); English when unset or unread. */
export async function viewerLocale(viewerId: string): Promise<Locale> {
  const [row] = await db
    .select({ locale: users.locale })
    .from(users)
    .where(eq(users.id, viewerId))
    .limit(1);
  return resolveLocale(row?.locale ? [row.locale] : []);
}

function entry(
  kind: AccessHolderKind,
  id: string,
  name: string,
  access: HolderAccess,
  role: AccessListRole | null,
  computerId: string | null = null
): AccessListHolder {
  return {
    kind,
    id,
    name,
    state: access.state,
    sentence: access.sentence,
    areas: access.areas,
    computerId,
    role,
  };
}

/** A role from the holders read, as `access.list` names it. */
function grantRole(held: HeldGrantRole | undefined): AccessListRole | null {
  return held
    ? { source: "grant", id: held.id, name: held.name, state: held.state }
    : null;
}

/**
 * EVERY holder of the pod and what it can do (the door checks the caller is
 * the owner or a pod admin): agents (an app's own agent reads as its app),
 * computers, devices (each through its computer), people's keys (an agent's
 * or a computer's keys read inside it), apps and members. One read per store,
 * then the same pure reading `forHolder` gives each one, and the role each
 * one holds (`AccessListRole`).
 */
export async function listHolderAccess(
  opts: {
    /** Who reads (a pod admin): the roles they see name the holders' roles. */
    readonly viewerId: string;
    readonly kind?: AccessHolderKind;
    /** Name each member's role in this space instead of their pod role. */
    readonly space?: string;
  },
  locale?: Locale,
  now: number = Date.now()
): Promise<AccessList> {
  const want = (k: AccessHolderKind) => !opts.kind || opts.kind === k;
  const [allUsers, allKeys, appRows, deviceRows, spaceRows, roles, heldRoles] =
    await Promise.all([
      db.select().from(users),
      db.select().from(apiKeys),
      db
        .select({
          publicId: apps.publicId,
          name: apps.name,
          agentUserId: apps.agentUserId,
          revokedAt: apps.revokedAt,
        })
        .from(apps)
        .where(isNull(apps.removedAt)),
      db
        .select({
          id: devices.id,
          name: devices.name,
          principalUserId: devices.principalUserId,
        })
        .from(devices)
        .where(isNull(devices.retiredAt)),
      db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces),
      podAdminRolesOf(),
      heldGrantRolesOf(opts.viewerId, new Date(now)),
    ]);
  const people = await db
    .select({ userId: podMembers.userId })
    .from(podMembers)
    .where(isNull(podMembers.removedAt));
  const reach = await reachOf(allKeys.map((k) => k.id));
  const fold = await readAgentLimitFold(db);

  const userOf = new Map(allUsers.map((u) => [u.id, u]));
  const keysOf = new Map<string, KeyRow[]>();
  for (const k of allKeys)
    keysOf.set(k.userId, [...(keysOf.get(k.userId) ?? []), k]);
  const appAgents = new Set(
    appRows.map((a) => a.agentUserId).filter((id): id is string => !!id)
  );
  const isMachine = (u: UserRow | undefined) =>
    !!u && u.agentType === MACHINE_AGENT_TYPE;

  // A computer's limit: its live keys' grants (`liveGrantsOfPrincipal`, read
  // from the loaded keys).
  const ceilings = new Map<string, Ceiling>();
  const ceilingOf = (host: UserRow): Ceiling => {
    let c = ceilings.get(host.id);
    if (!c) {
      const grants = (keysOf.get(host.id) ?? [])
        .filter((k) => keyIsLive(k, now))
        .flatMap((k) =>
          reach(k.id).access === "granted"
            ? (reach(k.id).grants as KeyAccessGrant[])
            : []
        );
      c = {
        source: {
          kind: "computer",
          id: host.id,
          name: host.name ?? "Computer",
        },
        grants,
      };
      ceilings.set(host.id, c);
    }
    return c;
  };

  const holders: AccessListHolder[] = [];
  for (const u of allUsers) {
    if (u.userType !== "agent") continue;
    if (isMachine(u)) {
      if (!want("computer")) continue;
      const name = u.name ?? "Computer";
      const { access } = computerHolderOf(
        u,
        keysOf.get(u.id) ?? [],
        reach,
        "computer",
        name,
        now,
        locale
      );
      holders.push(
        entry(
          "computer",
          u.id,
          name,
          access,
          grantRole(heldRoles.get(`computer:${u.id}`))
        )
      );
      continue;
    }
    if (!want("agent") || appAgents.has(u.id)) continue;
    const host = u.hostUserId ? userOf.get(u.hostUserId) : undefined;
    const access = agentHolderOf(
      u,
      keysOf.get(u.id) ?? [],
      reach,
      host ? ceilingOf(host) : null,
      fold,
      now,
      locale
    );
    holders.push(
      entry(
        "agent",
        u.id,
        u.name ?? "Agent",
        access,
        grantRole(heldRoles.get(`agent:${u.id}`)),
        host?.id ?? null
      )
    );
  }

  if (want("device"))
    for (const d of deviceRows) {
      const machine = d.principalUserId
        ? userOf.get(d.principalUserId)
        : undefined;
      if (!machine) {
        // A device with no runner never holds a key: it can do nothing.
        const nothing = resolveHolderAccess({
          kind: "device",
          id: d.id,
          name: d.name,
          limits: { source: "grants", access: "ungranted", grants: [] },
          now,
          locale,
        });
        holders.push(entry("device", d.id, d.name, nothing, null));
        continue;
      }
      const { access } = computerHolderOf(
        machine,
        keysOf.get(machine.id) ?? [],
        reach,
        "device",
        d.name,
        now,
        locale
      );
      // A device holds what its computer holds, the computer's role too.
      holders.push(
        entry(
          "device",
          d.id,
          d.name,
          access,
          grantRole(heldRoles.get(`computer:${machine.id}`)),
          machine.id
        )
      );
    }

  if (want("key"))
    for (const k of allKeys) {
      // A person's key; an agent's, a computer's or an app's reads inside it.
      if (k.revokedAt || userOf.get(k.userId)?.userType !== "human") continue;
      const r = reach(k.id);
      const access = resolveHolderAccess({
        kind: "key",
        id: k.id,
        name: k.keyName,
        limits: {
          source: "grants",
          access: r.access as KeyAccess,
          grants: r.grants as KeyAccessGrant[],
        },
        expiresAt: k.expiresAt ?? null,
        lastUsedAt: k.lastUsedAt ?? null,
        revokedAt: k.isActive ? null : new Date(0),
        now,
        locale,
      });
      holders.push(
        entry(
          "key",
          k.id,
          k.keyName,
          access,
          grantRole(heldRoles.get(`key:${k.id}`))
        )
      );
    }

  if (want("app"))
    for (const app of appRows) {
      const keys = app.agentUserId ? (keysOf.get(app.agentUserId) ?? []) : [];
      const grants = keys
        .filter((k) => keyIsLive(k, now))
        .flatMap((k) =>
          reach(k.id).access === "granted"
            ? (reach(k.id).grants as KeyAccessGrant[])
            : []
        );
      const access = resolveHolderAccess({
        kind: "app",
        id: app.publicId,
        name: app.name,
        limits: {
          source: "grants",
          access: app.revokedAt
            ? "ended"
            : grants.length > 0
              ? "granted"
              : "ungranted",
          grants,
        },
        revokedAt: app.revokedAt ?? null,
        now,
        locale,
      });
      holders.push(
        entry(
          "app",
          app.publicId,
          app.name,
          access,
          grantRole(heldRoles.get(`app:${app.publicId}`))
        )
      );
    }

  const spaceNames = Object.fromEntries(spaceRows.map((w) => [w.id, w.name]));
  if (want("member")) {
    const seatsOf = await memberSeatsOf();
    for (const { userId } of people) {
      const person = userOf.get(userId);
      if (!person || person.userType === "agent") continue;
      const podRole = roles.get(userId) ?? null;
      const seats = seatsOf(userId);
      const { grants, source, limited, atPod } = memberGrantsOf(podRole, seats);
      const name = person.name ?? person.email ?? "Member";
      const access = limitedAtPod(
        limitedOnProjects(
          resolveHolderAccess({
            kind: "member",
            id: person.id,
            name,
            limits: {
              source: "grants",
              access: grants.length > 0 ? "granted" : "ungranted",
              grants,
            },
            source,
            workspaceNames: spaceNames,
            now,
            locale,
          }),
          limited,
          locale
        ),
        atPod,
        locale
      );
      const seat = opts.space
        ? seats.spaces.find((m) => m.workspaceId === opts.space)
        : undefined;
      const role: AccessListRole | null = seat
        ? { source: "space", role: seat.role }
        : opts.space && !podRole
          ? null
          : { source: "pod", role: podRole ?? "member" };
      holders.push(entry("member", person.id, name, access, role));
    }
  }

  return { holders, spaces: spaceRows };
}

/** Every level, lowest first (re-exported for the door's input schema). */
export { AREA_LEVELS };
