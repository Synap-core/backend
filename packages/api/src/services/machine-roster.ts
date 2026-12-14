/**
 * Computers — the person's roster (MACHINE-IDENTITY-PLAN W5, Connected ›
 * Computers). A computer is an agent user of type `machine` created by the
 * person who approved it (`created_by_user_id`); its agents point at it
 * (`users.host_user_id`). Nothing here mints or widens anything:
 *
 *   - `listMachines`      — the person's computers, each with its key's state
 *                           and the agents it hosts;
 *   - `listAllMachines`   — every member's computers with their owner, for a
 *                           pod admin (`machines.adminList`; the procedure is
 *                           the gate, this reader is unfloored on purpose);
 *   - `renameMachine`    — the display name ("devbox");
 *   - `setMachineOwnKeyTtlDays` — the per-computer lifetime override
 *                           (`agentMetadata.keyTtlDays`, read by
 *                           `resolveMachineKeyTtlDays`); null = the pod default;
 *   - revoke goes through `revokeMachine` (machine-connect.ts), the one door.
 *
 * Rotation has no door here on purpose: a computer's new key can only reach
 * the computer through the device flow (`synap pods reconnect`), which offers
 * the same computer and replaces its key (`mintForApprovedRequest`).
 *
 * OWNERSHIP: every read and write is floored on `created_by_user_id = person`
 * — the loaded row's owner, never a request-supplied id alone — except
 * `listAllMachines`, whose only caller is a `podAdminProcedure`.
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  inArray,
  isNull,
} from "@synap/database";
import {
  BOX_RUNNER_SCOPE,
  HOST_RUNNER_SCOPE,
  apiKeys,
  devices,
  grants,
  hostJobs,
  users,
  type AgentMetadata,
  type HostJobStatus,
} from "@synap/database/schema";
import {
  MACHINE_AGENT_TYPE,
  agentDisplayName,
  type AgentEffectiveWriteMode,
  type CliUpdateState,
  cliUpdateStateOf,
  computerAutoUpdateOf,
  computerTakesOf,
  computerTrustedFoldersOf,
  type WorkProtocol,
} from "@synap-core/types/agents";
import { readEffectiveAgentWriteMode } from "@synap/database/agent-governance";
import type { ComputerBelongsTo } from "@synap-core/types/computers";
import { computerWakerOf, wakesAgentsOf } from "./computer-waker.js";
import { cliMinimumVersion } from "./cli-minimum.js";
import type { ComputerWaker } from "./agent-dispatch/agent-wake.js";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import {
  agentTypeName,
  MACHINE_KEY_TTL_MAX_DAYS,
  MACHINE_KEY_TTL_MIN_DAYS,
  resolveMachineKeyTtlDays,
} from "./machine-connect.js";

/**
 * A key due within this many days reads "expiring". Mirrors the CLI's
 * `COMPUTER_KEY_RENEW_DAYS` (synap-cli `lib/device-connect.ts`): the window in
 * which `synap login` renews a computer key on its own.
 */
export const MACHINE_KEY_RENEW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Where a principal's newest key stands — ONE derivation, server-side. */
export type MachineKeyState =
  "active" | "expiring" | "expired" | "revoked" | "none";

interface KeyRow {
  id: string;
  userId: string;
  isActive: boolean;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  /** On a COMPUTER's key: its waker's last poll (the wake lease, `computer-waker.ts`). */
  workerServedAt: Date | null;
  /** The CLI version that poll said. */
  workerServedVersion: string | null;
  createdAt: Date;
  /** What the key may do (`host.runner`, `box.runner`, ...). */
  scope: string[] | null;
}

export function machineKeyState(
  key: Pick<KeyRow, "isActive" | "expiresAt" | "revokedAt"> | null,
  now: number = Date.now()
): MachineKeyState {
  if (!key) return "none";
  if (key.revokedAt) return "revoked";
  if (key.expiresAt && key.expiresAt.getTime() <= now) return "expired";
  if (!key.isActive) return "revoked";
  if (
    key.expiresAt &&
    key.expiresAt.getTime() - now < MACHINE_KEY_RENEW_DAYS * DAY_MS
  )
    return "expiring";
  return "active";
}

export interface MachineKeyView {
  id: string;
  state: MachineKeyState;
  expiresAt: Date | null;
}

export interface HostedAgentView {
  id: string;
  agentType: string | null;
  /** "Claude Code" */
  name: string;
  /** "Claude Code on devbox" — `agentDisplayName`, the one phrasing. */
  displayName: string;
  lastSeenAt: Date | null;
  key: MachineKeyView | null;
  /**
   * Its newest add from pod admin (`agent_add`, `machines.addAgent`): the
   * job's status, when it was queued, the template it adds and, when it
   * failed, what the computer said (its words, a detail); null = it
   * was never added there. An open one (queued, leased, running) means the
   * computer has not made it yet. Optional on the type so a reader built
   * against an older pod (or a sample world) need not set it.
   */
  lastAdd?: {
    status: HostJobStatus;
    queuedAt: Date;
    templateSlug: string | null;
    error: string | null;
  } | null;
}

export interface MachineView {
  id: string;
  name: string;
  hostname: string | null;
  platform: string | null;
  /** The processor (`process.arch`), when the computer reported it. */
  arch: string | null;
  createdAt: Date;
  /** Newest `last_used_at` over the computer's own keys. */
  lastSeenAt: Date | null;
  /** The computer's newest key (the live one when there is one). */
  key: MachineKeyView | null;
  /** The computer's own lifetime override; null = the pod default. */
  keyTtlDays: number | null;
  /** What a key minted now would last (override → pod default → 90). */
  effectiveKeyTtlDays: number;
  minKeyTtlDays: number;
  maxKeyTtlDays: number;
  /** The live key's access, by the grant's name ("AI — read & propose"). */
  accessName: string | null;
  /** "Runs scripts" is on: the computer leases its person's box runs. */
  runsScripts: boolean;
  /** "Wakes agents" is on: the pod may count on this computer's waker. */
  wakesAgents: boolean;
  /**
   * The work it takes, by work protocol (`agentMetadata.takes`,
   * `computerTakesOf`): `null` = every protocol, the default.
   */
  takes: WorkProtocol[] | null;
  /**
   * Its waker, as THE wake rule reads it (`computerWakerOf`): `null` = no
   * waker ever ran on it; `online` = it polled within the wake lease;
   * `outdated` = the CLI version it said is below the pod's minimum.
   */
  waker: ComputerWaker | null;
  /**
   * Where an update of its CLI stands (`cliUpdateStateOf`, plan d8d386c6 §2):
   * `null` = nothing to update (no waker ever ran on it, or it runs the
   * minimum or newer). `lastJob` = its newest "Update now" (`cli_update`).
   */
  cliUpdate: {
    state: CliUpdateState;
    /** The version its waker last said; null = it said none. */
    current: string | null;
    minimum: string;
    lastJob: {
      status: HostJobStatus;
      queuedAt: Date;
      /** When its runner took it; null = nobody has yet. */
      leasedAt: Date | null;
      finishedAt: Date | null;
      error: string | null;
    } | null;
  } | null;
  /** "Update automatically" is on (`agentMetadata.autoUpdate`). */
  autoUpdate: boolean;
  /**
   * The folders its person added to what it trusts
   * (`computerTrustedFoldersOf`); its worker always trusts the folder it
   * starts in and its work root. `[]` = none added.
   */
  trustedFolders: string[];
  /** "Installs from the pod" is on: the computer installs software on itself. */
  hostsServices: boolean;
  /**
   * One of its live keys carries `host.runner` (`liveKeyCarriesHostRunner`):
   * what the host-job door reads. The switch on with this false = installs
   * wait (the key predates the switch; a switch toggle or a reconnect fixes it).
   */
  hostRunnerKey: boolean;
  /** When its host runner last leased (`hostRunnerSeenAt`); null = never. */
  hostRunnerSeenAt: Date | null;
  /**
   * When its worker was last refused at the host-job door because the key it
   * sent lacks `host.runner` (`hostRunnerRefused`); null = never. Newer than
   * `hostRunnerSeenAt`: its installs wait on that key (`KEY_REFUSED`).
   */
  hostRunnerRefusedAt: Date | null;
  /** The last 4 characters of that refused key's id; null when unknown. */
  hostRunnerRefusedKeyHint: string | null;
  /** Whose computer it is (0388). Null only on a row written before it. */
  belongsTo: ComputerBelongsTo | null;
  agents: HostedAgentView[];
}

/** The live key if any, else the newest. */
function pickKey(rows: KeyRow[], now: number): KeyRow | null {
  const sorted = [...rows].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
  );
  return (
    sorted.find(
      (k) =>
        machineKeyState(k, now) === "active" ||
        machineKeyState(k, now) === "expiring"
    ) ??
    sorted[0] ??
    null
  );
}

/**
 * Whether a computer's newest key reads "revoked" (`machineKeyState`, the
 * roster's one rule). A computer with a live, expired or no key at all is
 * not: only a revoked one is measured, never a missing key.
 */
export async function isMachineRevoked(
  machineUserId: string,
  now: number = Date.now()
): Promise<boolean> {
  const keys = await db
    .select({
      id: apiKeys.id,
      userId: apiKeys.userId,
      isActive: apiKeys.isActive,
      expiresAt: apiKeys.expiresAt,
      revokedAt: apiKeys.revokedAt,
      lastUsedAt: apiKeys.lastUsedAt,
      workerServedAt: apiKeys.workerServedAt,
      workerServedVersion: apiKeys.workerServedVersion,
      createdAt: apiKeys.createdAt,
      scope: apiKeys.scope,
    })
    .from(apiKeys)
    .where(eq(apiKeys.userId, machineUserId));
  return machineKeyState(pickKey(keys, now), now) === "revoked";
}

function newest(dates: Array<Date | null>): Date | null {
  let best: Date | null = null;
  for (const d of dates) if (d && (!best || d > best)) best = d;
  return best;
}

/**
 * Does one of these keys, live (not revoked, active, not expired), carry
 * `host.runner`? The ONE rule for "its key takes installs": the host-job
 * door (`resolveHostRunner`) reads the calling key's scope, so the switch
 * (`hostsServices`) alone can say "on" while no key may lease a job.
 */
export function liveKeyCarriesHostRunner(
  keys: ReadonlyArray<
    Pick<KeyRow, "isActive" | "expiresAt" | "revokedAt" | "scope">
  >,
  now: number = Date.now()
): boolean {
  return keys.some((k) => {
    const state = machineKeyState(k, now);
    return (
      (state === "active" || state === "expiring") &&
      (k.scope ?? []).includes(HOST_RUNNER_SCOPE)
    );
  });
}

/**
 * The computers among `machineIds` whose live key carries `host.runner`, in
 * ONE read (for the reads that do not go through the roster).
 */
export async function loadHostRunnerKeyHolders(
  machineIds: readonly string[]
): Promise<Set<string>> {
  const unique = [...new Set(machineIds)];
  if (unique.length === 0) return new Set();
  const rows = await db
    .select({
      userId: apiKeys.userId,
      isActive: apiKeys.isActive,
      expiresAt: apiKeys.expiresAt,
      revokedAt: apiKeys.revokedAt,
      scope: apiKeys.scope,
    })
    .from(apiKeys)
    .where(and(inArray(apiKeys.userId, unique), isNull(apiKeys.revokedAt)));
  const now = Date.now();
  return new Set(
    unique.filter((id) =>
      liveKeyCarriesHostRunner(
        rows.filter((r) => r.userId === id),
        now
      )
    )
  );
}

/**
 * When the computer's host runner (`synap worker`) last leased, as the lease
 * door notes it (`noteHostRunner`: `agentMetadata.hostRunner.seenAt`); null
 * when it never did.
 */
export function hostRunnerSeenAt(agentMetadata: unknown): Date | null {
  const seen = (
    (agentMetadata ?? {}) as { hostRunner?: { seenAt?: unknown } | null }
  ).hostRunner?.seenAt;
  if (typeof seen !== "string") return null;
  const d = new Date(seen);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The computer's last call refused at the host-job door for its key's scope,
 * as `noteHostRunnerRefused` notes it (`agentMetadata.hostRunner.refused`):
 * when, and the last 4 characters of the refused key's id (a hint the person
 * matches against the key list; the whole id is never needed). Null when it
 * was never refused, or since a lease that worked.
 */
export function hostRunnerRefused(
  agentMetadata: unknown
): { at: Date; keyHint: string | null } | null {
  const refused = (
    (agentMetadata ?? {}) as {
      hostRunner?: {
        refused?: { at?: unknown; apiKeyId?: unknown } | null;
      } | null;
    }
  ).hostRunner?.refused;
  if (typeof refused?.at !== "string") return null;
  const at = new Date(refused.at);
  if (Number.isNaN(at.getTime())) return null;
  const keyId = refused.apiKeyId;
  return {
    at,
    keyHint: typeof keyId === "string" && keyId ? keyId.slice(-4) : null,
  };
}

const keyView = (k: KeyRow | null, now: number): MachineKeyView | null =>
  k
    ? { id: k.id, state: machineKeyState(k, now), expiresAt: k.expiresAt }
    : null;

/** The person's computers, newest first, each with the agents it hosts. */
export async function listMachines(personId: string): Promise<MachineView[]> {
  return (await loadMachineViews(personId)).map(({ view }) => view);
}

/** Who a computer belongs to: the person who approved it on `/device`. */
export interface MachineOwnerView {
  id: string;
  /** Their display name, else their email. */
  name: string;
}

export interface AdminMachineView extends MachineView {
  /** null = the approver's row is gone (or was never recorded). */
  owner: MachineOwnerView | null;
}

/**
 * EVERY member's computers, newest first, each with its owner — the pod
 * admin's roster (`machines.adminList`). Unfloored: the procedure is the gate.
 * The same view as `listMachines`, so an admin and an owner read one shape
 * and every derived word (key state, agents) agrees.
 */
export async function listAllMachines(): Promise<AdminMachineView[]> {
  const rows = await loadMachineViews(null);
  const ownerIds = [
    ...new Set(
      rows.map((r) => r.ownerId).filter((id): id is string => id !== null)
    ),
  ];
  const owners = ownerIds.length
    ? await db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(inArray(users.id, ownerIds))
    : [];
  const ownerOf = new Map(
    owners.map((o) => [
      o.id,
      { id: o.id, name: o.name?.trim() || o.email || o.id },
    ])
  );
  return rows.map(({ view, ownerId }) => ({
    ...view,
    owner: (ownerId && ownerOf.get(ownerId)) || null,
  }));
}

/**
 * The computers behind `ids` (agents' `host_user_id`s), each named by
 * `machineName`. An id that is not a computer is absent.
 */
export async function loadMachineNames(
  ids: readonly string[]
): Promise<Map<string, { id: string; name: string }>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: users.id, name: users.name, meta: users.agentMetadata })
    .from(users)
    .where(
      and(inArray(users.id, unique), eq(users.agentType, MACHINE_AGENT_TYPE))
    );
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        name: machineName({ name: r.name, agentMetadata: r.meta }),
      },
    ])
  );
}

/**
 * The computer each filing KEY names (B7: `proposals.api_key_id` →
 * `api_keys.instance_label`), read LIVE so labelling a key later names every
 * proposal it filed. Only the label leaves this read — never the key. A key
 * with no label maps to `null` (the agent's host is the fallback in
 * `actorDisplayName`). The ONE reader: the proposal list, its clusters and
 * the source panel all name the same computer.
 */
export async function loadKeyComputerNames(
  apiKeyIds: readonly (string | null | undefined)[]
): Promise<Map<string, string | null>> {
  const unique = [...new Set(apiKeyIds.filter((id): id is string => !!id))];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: apiKeys.id, label: apiKeys.instanceLabel })
    .from(apiKeys)
    .where(inArray(apiKeys.id, unique));
  return new Map(rows.map((r) => [r.id, r.label ?? null]));
}

/**
 * The computers — one person's when `personId` is set, else every one — each
 * shaped into a `MachineView`, with its approver's id beside it.
 */
async function loadMachineViews(
  personId: string | null
): Promise<Array<{ view: MachineView; ownerId: string | null }>> {
  const machines = await db
    .select({
      id: users.id,
      name: users.name,
      meta: users.agentMetadata,
      createdAt: users.createdAt,
      createdByUserId: users.createdByUserId,
      belongsTo: users.computerBelongsTo,
    })
    .from(users)
    .where(
      and(
        eq(users.userType, "agent"),
        eq(users.agentType, MACHINE_AGENT_TYPE),
        personId === null ? undefined : eq(users.createdByUserId, personId)
      )
    )
    .orderBy(desc(users.createdAt));
  if (machines.length === 0) return [];

  const machineIds = machines.map((m) => m.id);
  const hosted = await db
    .select({
      id: users.id,
      name: users.name,
      agentType: users.agentType,
      hostUserId: users.hostUserId,
    })
    .from(users)
    .where(inArray(users.hostUserId, machineIds));

  const hostedIds = hosted.map((a) => a.id);
  // Each hosted agent's newest add from pod admin (`agent_add`), bounded by
  // these agents; each computer's newest "Update now" (`cli_update`),
  // bounded by these computers; and the keys of the computers and what they
  // host: three independent reads, run together.
  const principalIds = [...machineIds, ...hostedIds];
  const [adds, updates, keys] = await Promise.all([
    hostedIds.length
      ? db
          .selectDistinctOn([drizzleSql`${hostJobs.spec} ->> 'agentUserId'`], {
            agentUserId: drizzleSql<string>`${hostJobs.spec} ->> 'agentUserId'`,
            status: hostJobs.status,
            queuedAt: hostJobs.queuedAt,
            templateSlug: drizzleSql<
              string | null
            >`${hostJobs.spec} ->> 'templateSlug'`,
            error: hostJobs.error,
          })
          .from(hostJobs)
          .where(
            and(
              // The computers' own jobs first: the queue index's lead column.
              inArray(hostJobs.machineUserId, machineIds),
              eq(hostJobs.kind, "agent_add"),
              inArray(
                drizzleSql<string>`${hostJobs.spec} ->> 'agentUserId'`,
                hostedIds
              )
            )
          )
          .orderBy(
            drizzleSql`${hostJobs.spec} ->> 'agentUserId'`,
            desc(hostJobs.queuedAt)
          )
      : [],
    db
      .selectDistinctOn([hostJobs.machineUserId], {
        machineUserId: hostJobs.machineUserId,
        status: hostJobs.status,
        queuedAt: hostJobs.queuedAt,
        leasedAt: hostJobs.leasedAt,
        finishedAt: hostJobs.finishedAt,
        error: hostJobs.error,
      })
      .from(hostJobs)
      .where(
        and(
          inArray(hostJobs.machineUserId, machineIds),
          eq(hostJobs.kind, "cli_update")
        )
      )
      .orderBy(hostJobs.machineUserId, desc(hostJobs.queuedAt)),
    db
      .select({
        id: apiKeys.id,
        userId: apiKeys.userId,
        isActive: apiKeys.isActive,
        expiresAt: apiKeys.expiresAt,
        revokedAt: apiKeys.revokedAt,
        lastUsedAt: apiKeys.lastUsedAt,
        workerServedAt: apiKeys.workerServedAt,
        workerServedVersion: apiKeys.workerServedVersion,
        createdAt: apiKeys.createdAt,
        scope: apiKeys.scope,
      })
      .from(apiKeys)
      .where(inArray(apiKeys.userId, principalIds)),
  ]);
  const lastAddOf = new Map(
    adds.map((r) => [
      r.agentUserId,
      {
        status: r.status,
        queuedAt: r.queuedAt,
        templateSlug: r.templateSlug,
        error: r.error,
      },
    ])
  );

  const lastUpdateOf = new Map(
    updates.map((r) => [
      r.machineUserId,
      {
        status: r.status,
        queuedAt: r.queuedAt,
        leasedAt: r.leasedAt,
        finishedAt: r.finishedAt,
        error: r.error,
      },
    ])
  );
  const minimum = cliMinimumVersion();
  const keysOf = (userId: string): KeyRow[] =>
    keys.filter((k) => k.userId === userId);

  const now = Date.now();
  const liveKeyIds = machines
    .map((m) => pickKey(keysOf(m.id), now))
    .filter((k): k is KeyRow => !!k && machineKeyState(k, now) !== "revoked")
    .map((k) => k.id);
  const grantRows = liveKeyIds.length
    ? await db
        .select({ apiKeyId: grants.apiKeyId, label: grants.label })
        .from(grants)
        .where(
          and(inArray(grants.apiKeyId, liveKeyIds), isNull(grants.revokedAt))
        )
    : [];

  return Promise.all(
    machines.map(async (m) => {
      const meta = (m.meta ?? {}) as AgentMetadata;
      const name = machineName({ name: m.name, agentMetadata: m.meta });
      const own = keysOf(m.id);
      const key = pickKey(own, now);
      const refused = hostRunnerRefused(m.meta);
      const wakerKey = own
        .filter((k) => k.workerServedAt)
        .sort(
          (a, b) => b.workerServedAt!.getTime() - a.workerServedAt!.getTime()
        )[0];
      const waker = computerWakerOf(
        {
          stamp: wakerKey
            ? {
                at: wakerKey.workerServedAt!,
                version: wakerKey.workerServedVersion,
              }
            : null,
          wakesAgents: wakesAgentsOf(meta),
        },
        new Date(now),
        minimum
      );
      const lastUpdate = lastUpdateOf.get(m.id) ?? null;
      // A version the waker did not say, or one that is not a version, is
      // neither outdated nor owed an update: the poll's door lets it work
      // (`cliOutdatedRefusal`), so the roster never says otherwise.
      const updateState = waker
        ? cliUpdateStateOf({
            version: waker.version,
            minimum,
            lastJob: lastUpdate,
            now: new Date(now),
          })
        : null;
      const labels = key
        ? grantRows
            .filter((g) => g.apiKeyId === key.id && g.label)
            .map((g) => g.label as string)
        : [];
      const view: MachineView = {
        id: m.id,
        name,
        hostname: meta.hostname ?? null,
        platform: meta.platform ?? null,
        arch: meta.arch ?? null,
        createdAt: m.createdAt,
        lastSeenAt: newest(own.map((k) => k.lastUsedAt)),
        key: keyView(key, now),
        keyTtlDays:
          typeof meta.keyTtlDays === "number" ? meta.keyTtlDays : null,
        effectiveKeyTtlDays: await resolveMachineKeyTtlDays(m.id),
        minKeyTtlDays: MACHINE_KEY_TTL_MIN_DAYS,
        maxKeyTtlDays: MACHINE_KEY_TTL_MAX_DAYS,
        accessName: labels.length > 0 ? [...new Set(labels)].join(", ") : null,
        runsScripts: meta.runsScripts === true,
        wakesAgents: wakesAgentsOf(meta),
        takes: computerTakesOf(meta),
        waker,
        cliUpdate: updateState
          ? {
              state: updateState,
              current: waker!.version,
              minimum,
              lastJob: lastUpdate,
            }
          : null,
        autoUpdate: computerAutoUpdateOf(meta),
        trustedFolders: computerTrustedFoldersOf(meta),
        hostsServices: meta.hostsServices === true,
        hostRunnerKey: liveKeyCarriesHostRunner(own, now),
        hostRunnerSeenAt: hostRunnerSeenAt(m.meta),
        hostRunnerRefusedAt: refused?.at ?? null,
        hostRunnerRefusedKeyHint: refused?.keyHint ?? null,
        belongsTo: m.belongsTo ?? null,
        agents: hosted
          .filter((a) => a.hostUserId === m.id)
          .map((a) => {
            const agentName =
              a.name?.trim() || (a.agentType ? agentTypeName(a.agentType) : "");
            const agentKeys = keysOf(a.id);
            return {
              id: a.id,
              agentType: a.agentType,
              name: agentName,
              displayName: agentDisplayName({
                name: agentName,
                hostName: name,
              }),
              lastSeenAt: newest(agentKeys.map((k) => k.lastUsedAt)),
              key: keyView(pickKey(agentKeys, now), now),
              lastAdd: lastAddOf.get(a.id) ?? null,
            };
          })
          .sort((a, b) => a.displayName.localeCompare(b.displayName)),
      };
      return { view, ownerId: m.createdByUserId };
    })
  );
}

/**
 * A computer's display name: the name a person gave it ("devbox"), else its
 * hostname, else the noun. The ONE rule — the Computers roster and the
 * hand-off roster (`readAgentsForHandoff`) and an agent's host link
 * (`loadMachineNames`) all read it.
 */
export function machineName(row: {
  name: string | null;
  agentMetadata: unknown;
}): string {
  const meta = (row.agentMetadata ?? {}) as AgentMetadata;
  const hostname =
    typeof meta.hostname === "string" ? meta.hostname.trim() : "";
  return row.name?.trim() || hostname || resolveMachineFallbackName();
}

/** A computer row with no name and no hostname (never expected): its noun. */
function resolveMachineFallbackName(): string {
  return resolveObjectNoun("machine");
}

/**
 * Load a computer the person may manage: theirs (they approved it), or any
 * computer for a pod admin. NOT_FOUND otherwise — a stranger's computer is
 * indistinguishable from none.
 */
export async function loadManageableMachine(
  machineUserId: string,
  personId: string,
  isPodAdmin: boolean
): Promise<{
  id: string;
  name: string | null;
  createdByUserId: string | null;
}> {
  const [row] = await db
    .select({
      id: users.id,
      name: users.name,
      createdByUserId: users.createdByUserId,
    })
    .from(users)
    .where(
      and(eq(users.id, machineUserId), eq(users.agentType, MACHINE_AGENT_TYPE))
    )
    .limit(1);
  if (!row || (row.createdByUserId !== personId && !isPodAdmin))
    throw new TRPCError({ code: "NOT_FOUND", message: "Computer not found" });
  return row;
}

/** The display name ("devbox"). Agents follow it: their name is derived. */
export async function renameMachine(
  machineUserId: string,
  name: string
): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 80)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A computer's name is 1 to 80 characters.",
    });
  // Its device carries the same name: one rename, never half of one.
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ name: trimmed, updatedAt: new Date() })
      .where(
        and(
          eq(users.id, machineUserId),
          eq(users.agentType, MACHINE_AGENT_TYPE)
        )
      );
    await tx
      .update(devices)
      .set({ name: trimmed, updatedAt: new Date() })
      .where(eq(devices.principalUserId, machineUserId));
  });
}

/**
 * The computer's own key lifetime (founder decision 4: overridable per
 * computer). `null` clears it — the computer then follows the pod default.
 * Applies to keys minted from now on; the live key keeps its expiry.
 */
export async function setMachineOwnKeyTtlDays(
  machineUserId: string,
  keyTtlDays: number | null
): Promise<void> {
  if (
    keyTtlDays !== null &&
    (!Number.isInteger(keyTtlDays) ||
      keyTtlDays < MACHINE_KEY_TTL_MIN_DAYS ||
      keyTtlDays > MACHINE_KEY_TTL_MAX_DAYS)
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `A computer key lasts between ${MACHINE_KEY_TTL_MIN_DAYS} and ${MACHINE_KEY_TTL_MAX_DAYS} days.`,
    });
  await db
    .update(users)
    .set({
      agentMetadata:
        keyTtlDays === null
          ? drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) - 'keyTtlDays'`
          : drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) || ${JSON.stringify(
              { keyTtlDays }
            )}::jsonb`,
      updatedAt: new Date(),
    })
    .where(
      and(eq(users.id, machineUserId), eq(users.agentType, MACHINE_AGENT_TYPE))
    );
}

/**
 * "Wakes agents" (plan v2 slice 4): the pod may count on this computer's waker
 * to start its agents when work is handed to them. Recorded on the computer
 * (`agentMetadata.wakesAgents`); the roster (`readAgentsForHandoff`) and the
 * waker's work list read the flag. A switch only: no key changes.
 */
export async function setMachineWakesAgents(
  machineUserId: string,
  enabled: boolean
): Promise<void> {
  await db
    .update(users)
    .set({
      agentMetadata: enabled
        ? drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) || '{"wakesAgents": true}'::jsonb`
        : drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) - 'wakesAgents'`,
      updatedAt: new Date(),
    })
    .where(
      and(eq(users.id, machineUserId), eq(users.agentType, MACHINE_AGENT_TYPE))
    );
}

/**
 * "Takes" (decision a47cab7b): the work protocols this computer takes, or
 * `null` for every protocol (the key is removed). Recorded on the computer
 * (`agentMetadata.takes`); the hand-off refusal (`handOffRefusal`) and the
 * waker's work list read it. A setting only: no key changes.
 */
export async function setMachineTakes(
  machineUserId: string,
  takes: readonly WorkProtocol[] | null
): Promise<void> {
  await db
    .update(users)
    .set({
      agentMetadata: takes
        ? drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) || jsonb_build_object('takes', ${JSON.stringify(takes)}::jsonb)`
        : drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) - 'takes'`,
      updatedAt: new Date(),
    })
    .where(
      and(eq(users.id, machineUserId), eq(users.agentType, MACHINE_AGENT_TYPE))
    );
}

/**
 * A computer as the doors its Synap CLI calls name it (the waker's poll and
 * its 426, the run claim's 426): who it is and how its person set it (plan
 * d8d386c6 §2, §3). Its OpenAPI schema is `ComputerWakeViewSchema`
 * (`routers/hub-protocol/rest/_codecs/computer.ts`).
 */
export interface ComputerWakeView {
  id: string;
  name: string | null;
  /** "Update automatically" (`agentMetadata.autoUpdate`). */
  autoUpdate: boolean;
  /** The folders its person added to what it trusts; `[]` = none added. */
  trustedFolders: string[];
}

/** THE builder of {@link ComputerWakeView}, from the computer's user row. */
export function computerWakeView(machine: {
  id: string;
  name: string | null;
  agentMetadata: unknown;
}): ComputerWakeView {
  return {
    id: machine.id,
    name: machine.name ?? null,
    autoUpdate: computerAutoUpdateOf(machine.agentMetadata),
    trustedFolders: computerTrustedFoldersOf(machine.agentMetadata),
  };
}

/**
 * "Update automatically" (plan d8d386c6 §2): when the pod says its CLI is
 * below the minimum, the computer updates it itself. Recorded on the computer
 * (`agentMetadata.autoUpdate`, off when absent); its waker's poll carries it
 * (`computer.autoUpdate`). A switch only: no key changes.
 */
export async function setMachineAutoUpdate(
  machineUserId: string,
  enabled: boolean
): Promise<void> {
  await db
    .update(users)
    .set({
      agentMetadata: drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) || jsonb_build_object('autoUpdate', ${enabled}::boolean)`,
      updatedAt: new Date(),
    })
    .where(
      and(eq(users.id, machineUserId), eq(users.agentType, MACHINE_AGENT_TYPE))
    );
}

/**
 * The folders this computer's person adds to what it trusts (plan d8d386c6
 * §3); none removes the key (its worker still trusts the folder it starts in
 * and its work root). Recorded on the computer
 * (`agentMetadata.trustedFolders`); its waker's poll carries them
 * (`computer.trustedFolders`) and its worker reads them before a run. A
 * setting only: no key changes.
 */
export async function setMachineTrustedFolders(
  machineUserId: string,
  folders: readonly string[]
): Promise<void> {
  await db
    .update(users)
    .set({
      agentMetadata:
        folders.length > 0
          ? drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) || jsonb_build_object('trustedFolders', ${JSON.stringify(folders)}::jsonb)`
          : drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) - 'trustedFolders'`,
      updatedAt: new Date(),
    })
    .where(
      and(eq(users.id, machineUserId), eq(users.agentType, MACHINE_AGENT_TYPE))
    );
}

/**
 * "Runs scripts" (code-runtime B0): the computer may lease its person's box
 * runs. Recorded on the computer (`agentMetadata.runsScripts`, so a reconnect
 * mints the key with the scope) AND applied to its live keys' `box.runner`
 * scope now — the box-runs routes read the scope, never the flag.
 */
export async function setMachineRunsScripts(
  machineUserId: string,
  enabled: boolean
): Promise<{ keysUpdated: number }> {
  await db
    .update(users)
    .set({
      agentMetadata: enabled
        ? drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) || '{"runsScripts": true}'::jsonb`
        : drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) - 'runsScripts'`,
      updatedAt: new Date(),
    })
    .where(
      and(eq(users.id, machineUserId), eq(users.agentType, MACHINE_AGENT_TYPE))
    );
  const updated = await db
    .update(apiKeys)
    .set({
      scope: enabled
        ? drizzleSql`array_append(array_remove(${apiKeys.scope}, ${BOX_RUNNER_SCOPE}), ${BOX_RUNNER_SCOPE})`
        : drizzleSql`array_remove(${apiKeys.scope}, ${BOX_RUNNER_SCOPE})`,
    })
    .where(and(eq(apiKeys.userId, machineUserId), isNull(apiKeys.revokedAt)))
    .returning({ id: apiKeys.id });
  return { keysUpdated: updated.length };
}

/**
 * "Installs from the pod" (installations, 0409): the computer may lease the host
 * jobs of the installations on itself. Recorded on the computer
 * (`agentMetadata.hostsServices`, so a reconnect mints the key with the
 * scope) AND applied to its live keys' `host.runner` scope now — the
 * host-job routes read the scope, never the flag. The sibling of
 * {@link setMachineRunsScripts}, written the same way.
 */
export async function setMachineHostsServices(
  machineUserId: string,
  enabled: boolean
): Promise<{ keysUpdated: number }> {
  await db
    .update(users)
    .set({
      agentMetadata: enabled
        ? drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) || '{"hostsServices": true}'::jsonb`
        : drizzleSql`coalesce(${users.agentMetadata}, '{}'::jsonb) - 'hostsServices'`,
      updatedAt: new Date(),
    })
    .where(
      and(eq(users.id, machineUserId), eq(users.agentType, MACHINE_AGENT_TYPE))
    );
  const updated = await db
    .update(apiKeys)
    .set({
      scope: enabled
        ? drizzleSql`array_append(array_remove(${apiKeys.scope}, ${HOST_RUNNER_SCOPE}), ${HOST_RUNNER_SCOPE})`
        : drizzleSql`array_remove(${apiKeys.scope}, ${HOST_RUNNER_SCOPE})`,
    })
    .where(and(eq(apiKeys.userId, machineUserId), isNull(apiKeys.revokedAt)))
    .returning({ id: apiKeys.id });
  return { keysUpdated: updated.length };
}

/**
 * How an agent's writes REALLY land (`readEffectiveAgentWriteMode`: the
 * stricter of the agent and its computer), with the computer named by
 * {@link machineName}. The ONE reader behind `agentUsers.governance` and the
 * Hub `GET /agent-users/:id/governance` `effective` field. Null when the id is
 * not an agent.
 */
export async function readEffectiveWriteMode(
  agentUserId: string
): Promise<AgentEffectiveWriteMode | null> {
  const read = await readEffectiveAgentWriteMode({ db, agentUserId });
  if (!read) return null;
  const { computerUserId, ...mode } = read;
  const named = computerUserId
    ? (await loadMachineNames([computerUserId])).get(computerUserId)
    : undefined;
  return {
    ...mode,
    computer: computerUserId
      ? { id: computerUserId, name: named?.name ?? null }
      : null,
  };
}
