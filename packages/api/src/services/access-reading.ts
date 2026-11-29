/**
 * ONE reading of what a holder can do, over the stores that already hold it
 * (Access in pod admin P1, founder decision 1 of 29 Nov 2026: no new store,
 * every line carries where it comes from). The model is the pure one in
 * `@synap-core/types/grants` (`resolveHolderAccess`, `areaLevels`); this file
 * only LOADS its inputs and decides who may read and change them.
 *
 *   agent    — `users.agent_metadata.capabilities` (its limits), its keys,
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
  type KeyReach,
} from "@synap/database";
import {
  apiKeys,
  apps,
  devices,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import {
  ACCESS_AREAS,
  AREA_LEVELS,
  resolveHolderAccess,
  setAreaLevels,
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
import { getPodAdminRole, isPodAdmin } from "../utils/workspace-role.js";
import { liveGrantsOfPrincipal } from "./key-grant.js";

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

/** An agent: its limits ∩ its live keys ∩ its computer. */
async function agentAccess(agent: UserRow, now: number) {
  const keys = await keysOfUser(agent.id);
  const reach = await reachOf(keys.map((k) => k.id));
  const host = agent.hostUserId ? await userById(agent.hostUserId) : undefined;
  const ceiling = host ? await computerCeiling(host) : null;
  const name = agent.name ?? "Agent";
  const access = resolveHolderAccess({
    kind: "agent",
    id: agent.id,
    name,
    limits: { source: "capabilities", capabilities: capabilitiesOf(agent) },
    keys: keys.map((k) => keyInput(k, reach(k.id))),
    ceiling,
    now,
  });
  return { access, ceiling, host: host ?? null, keys };
}

/** A computer: the union of its own live keys' grants. */
async function computerAccess(
  machine: UserRow,
  kind: "computer" | "device",
  name: string,
  now: number
) {
  const keys = await keysOfUser(machine.id);
  const reach = await reachOf(keys.map((k) => k.id));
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
  });
  return { access: holder, keys, source };
}

async function hostedAgents(
  machine: UserRow,
  now: number
): Promise<{ agents: HostedAgentSummary[]; total: number }> {
  const rows = await db
    .select()
    .from(users)
    .where(eq(users.hostUserId, machine.id));
  const shown = rows.slice(0, HOSTED_AGENTS_SHOWN);
  const agents: HostedAgentSummary[] = [];
  for (const a of shown) {
    const { access } = await agentAccess(a, now);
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

/** A member: their role, as grants per space. */
async function memberGrants(userId: string): Promise<{
  grants: KeyAccessGrant[];
  source: AccessSource;
}> {
  const podRole = await getPodAdminRole(userId);
  if (podRole)
    return {
      grants: [{ permissions: ["*"], expiresAt: null }],
      source: { kind: "role", role: podRole, id: null, name: podRole },
    };
  const rows = await db
    .select({
      workspaceId: workspaceMembers.workspaceId,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .where(inArray(workspaceMembers.userId, membershipHolderIds(userId)));
  const below = (level: AreaLevel) =>
    setAreaLevels(
      [],
      Object.fromEntries(
        ACCESS_AREAS.filter((a) => a.id !== "secrets").map((a) => [a.id, level])
      )
    );
  const grants: KeyAccessGrant[] = [];
  for (const r of rows) {
    const permissions =
      r.role === "owner" || r.role === "admin"
        ? ["*"]
        : r.role === "editor"
          ? below("change")
          : below("see");
    grants.push({
      permissions,
      workspaceIds: [r.workspaceId],
      expiresAt: null,
    });
  }
  return {
    grants,
    source: { kind: "role", role: "member", id: null, name: "member" },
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
  now: number = Date.now()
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
      const { access, ceiling, host, keys } = await agentAccess(agent, now);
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
        now
      );
      const { agents, total } = await hostedAgents(machine, now);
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
      const { grants, source } = await memberGrants(person.id);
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
      const access = resolveHolderAccess({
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
      });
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

/** Every level, lowest first (re-exported for the door's input schema). */
export { AREA_LEVELS };
