/**
 * Installations — what the person asked to have on their computers, and the
 * pod-side reconciler that turns it into host jobs (installer reconciliation
 * f75fbb48 §3.1–§3.4, founder 2026-11-07). One model with two kinds: a
 * `tool` (a CLI binary installed by per-OS steps) or a `service` (Docker
 * compose services). The host runner (`synap worker`) only ever sees leased
 * host jobs (`services/host-jobs`); it never reads or writes a desired state.
 *
 *   listInstallations     a person (or an agent of theirs) reads their
 *                         computers' installations, health derived at read;
 *   requestInstallation   the governed ask (`installation/request`): install,
 *                         update, verify or remove one capability on one
 *                         computer. A person's ask applies; an agent's is a
 *                         proposal. Approval is once per (capability,
 *                         computer): a verify or a repair at the approved
 *                         version asks nobody; a new version, a removal or a
 *                         reinstall asks again;
 *   applyInstallationRequest  writes the ASKED half (desired state, version,
 *                         approval) and reconciles;
 *   reconcileInstallation at most ONE open job per installation (the partial
 *                         unique `uq_host_jobs_one_open_per_installation`
 *                         makes a second insert a no-op): planned → install;
 *                         desired removed → remove; a failed lifecycle → a
 *                         check, then a repair; a failed check → install
 *                         again from the approved snapshot (a repair); each
 *                         retried on its own with a back-off and a cap
 *                         (`self-heal.ts`); a drifted version → one repair;
 *                         a check that is due → verify; an install waits
 *                         for the prerequisites it names.
 *
 * Who may write what the computer OBSERVED: only its own key with
 * `host.runner`, through the host-job routes. An agent hosted on the computer
 * (`users.host_user_id`) may READ its computer's installations here, never
 * report them.
 */

import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  inArray,
  ne,
  or,
} from "@synap/database";
import {
  capabilities,
  hostJobs,
  installations,
  ProposalStatus,
  proposals,
  users,
  type HostJobKind,
  type InstallationRow,
} from "@synap/database/schema";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import {
  installKind,
  CapabilityComputerSpecSchema,
  ComputerBlockError,
  placementRefusal,
  postInstallFor,
  recipeEffect,
  recipeSchema,
  type PostInstall,
} from "@synap-core/types/capability-manifest";
import { scopedDb, type AccessContext } from "../../access/index.js";
import {
  hostRunnerRefused,
  hostRunnerSeenAt,
  listMachines,
  loadHostRunnerKeyHolders,
  machineName,
  type MachineView,
} from "../machine-roster.js";
import {
  HELD_INSTALLATION_STATUSES,
  HOST_RUNNER_SEEN_WRITE_SECONDS,
  installationHealth,
  isoDurationSeconds,
  releaseOrphanedInstallation,
  TOOL_REVERIFY_DEFAULT_SECONDS,
  toolStateFresh,
  type InstallationHealthVerdict,
} from "../host-jobs/host-jobs.js";
import {
  loadInstallationJobHistory,
  selfHealGate,
  type InstallationJobHistoryEntry,
} from "./self-heal.js";
import { askForPrerequisites } from "./self-heal-notice.js";
import { contentHashVersion } from "@synap-core/types/package-updates";
import { deepEqual } from "../capabilities/market-source.js";

/**
 * Was this installation request already approved? The approve executor's
 * re-approval check (re-approving does nothing), read here like the package
 * update's (`isPackageUpdateProposalApproved`).
 */
export async function isInstallationRequestApproved(
  proposalId: string
): Promise<boolean> {
  const [row] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, proposalId));
  return row?.status === ProposalStatus.APPROVED;
}

/** A computer, as the doors name it. */
export interface ComputerRef {
  id: string;
  ownerUserId: string;
  name: string;
  os: string | null;
  arch: string | null;
  /** "Installs from the pod" is on (the switch, `agentMetadata.hostsServices`). */
  installsFromPod: boolean;
  /**
   * One of its live keys carries `host.runner`, the scope the host-job door
   * reads (`liveKeyCarriesHostRunner`). The switch on with this false: an
   * install would wait forever, so it is refused with its own reason.
   */
  hostRunnerKey: boolean;
}

const computerColumns = {
  id: users.id,
  owner: users.createdByUserId,
  name: users.name,
  agentType: users.agentType,
  hostUserId: users.hostUserId,
  agentMetadata: users.agentMetadata,
};

type ComputerSelect = {
  id: string;
  owner: string | null;
  name: string | null;
  agentMetadata: unknown;
};

function toRef(r: ComputerSelect, hostRunnerKey: boolean): ComputerRef {
  const meta = (r.agentMetadata ?? {}) as {
    platform?: string;
    arch?: string;
    hostsServices?: boolean;
  };
  return {
    id: r.id,
    ownerUserId: r.owner!,
    name: machineName(r),
    os: meta.platform ?? null,
    arch: meta.arch ?? null,
    installsFromPod: meta.hostsServices === true,
    hostRunnerKey,
  };
}

/**
 * The computer a READ speaks for: the computer's own key, or an agent hosted
 * on it (`users.host_user_id`), whose person is the request's. Null when the
 * key is neither. Never used to authorize a write of observed state.
 */
export async function resolveCallerComputer(identity: {
  userId: string;
  agentUserId?: string | null;
}): Promise<ComputerRef | null> {
  if (!identity.agentUserId) return null;
  const [caller] = await db
    .select(computerColumns)
    .from(users)
    .where(eq(users.id, identity.agentUserId))
    .limit(1);
  if (!caller) return null;
  let machine: ComputerSelect & { agentType: string | null } = caller;
  if (caller.agentType !== MACHINE_AGENT_TYPE) {
    if (!caller.hostUserId) return null;
    const [host] = await db
      .select(computerColumns)
      .from(users)
      .where(eq(users.id, caller.hostUserId))
      .limit(1);
    if (!host) return null;
    machine = host;
  }
  if (machine.agentType !== MACHINE_AGENT_TYPE) return null;
  if (!machine.owner || machine.owner !== identity.userId) return null;
  const holders = await loadHostRunnerKeyHolders([machine.id]);
  return toRef(machine, holders.has(machine.id));
}

/** A computer of the person's roster, as the installation doors name it. */
export function computerRefOf(
  personId: string,
  m: Pick<
    MachineView,
    "id" | "name" | "platform" | "arch" | "hostsServices" | "hostRunnerKey"
  >
): ComputerRef {
  return {
    id: m.id,
    ownerUserId: personId,
    name: m.name,
    os: m.platform,
    arch: m.arch,
    installsFromPod: m.hostsServices,
    hostRunnerKey: m.hostRunnerKey,
  };
}

/**
 * One of the person's computers by id, or null (a stranger's reads as none).
 * Read through the ONE roster (`machine-roster.ts` `listMachines`), the read
 * an ask names a computer through (`listPersonsComputers`), so the computer
 * an agent's ask was filed for is the computer its approval finds.
 */
export async function loadPersonsComputer(
  personId: string,
  computerId: string
): Promise<ComputerRef | null> {
  const m = (await listMachines(personId)).find((c) => c.id === computerId);
  return m ? computerRefOf(personId, m) : null;
}

/**
 * Why `computerId` is not one of the person's computers, as the end of a
 * refusal: it is gone, it is not a computer, or it is someone else's. Only
 * for wording a refusal after `loadPersonsComputer` found nothing; it
 * decides nothing.
 */
export async function whyNotPersonsComputer(
  personId: string,
  computerId: string
): Promise<string> {
  const [row] = await db
    .select({ ...computerColumns, userType: users.userType })
    .from(users)
    .where(eq(users.id, computerId))
    .limit(1);
  if (!row) return "this computer is no longer on the pod";
  const name = row.agentType === MACHINE_AGENT_TYPE ? machineName(row) : null;
  if (row.userType !== "agent" || !name)
    return `${row.name?.trim() || "what it names"} is not a computer`;
  if (row.owner !== personId) return `${name} is not one of your computers`;
  return `${name} is not on your list of computers`;
}

// ── Reads ───────────────────────────────────────────────────────────────────

/** An installation as the doors return it. */
export interface InstallationView {
  id: string;
  computerId: string;
  computerName: string;
  capabilityKey: string;
  kind: "service" | "tool";
  /** The lifecycle, as stored. */
  status: InstallationRow["status"];
  statusDetail: string | null;
  desiredState: InstallationRow["desiredState"];
  desiredVersion: string | null;
  approvedAt: string | null;
  observedVersion: string | null;
  observedOs: string | null;
  observedArch: string | null;
  verifiedAt: string | null;
  /** Derived at read, never stored; null while the lifecycle has not run. */
  health: InstallationHealthVerdict | null;
  healthDetail: string | null;
  /**
   * What the person entered for this tool on this computer, as approved
   * (`installations.settings`, checked against `manifest.settings`). `{}`
   * when it declares none.
   */
  settings: Record<string, unknown>;
  /**
   * The steps the person does once it is installed (`manifest.postInstall`),
   * for this computer's system (observed, else as the computer reported it);
   * null when it declares none for that system (or its block is broken:
   * `postInstallProblem` then says why, never read as "none").
   */
  postInstall: PostInstall | null;
  /** The approved snapshot's `postInstall` block does not pass the contract: why. */
  postInstallProblem: string | null;
  /**
   * What the tool last said about ITSELF (`health.tool`): running, paused by
   * the person, or stopped with its reason. Null when it said nothing, or
   * when what it said is older than its check window (`toolStateFresh`, the
   * same rule the health reads), so a stale "stopped" is never shown.
   */
  toolState: {
    state: "running" | "paused" | "stopped";
    reason: string | null;
    since: string | null;
    reportedAt: string;
  } | null;
  /**
   * Why a planned installation has not started, derived at read
   * (`installationWaiting`); null when it is not planned, or a job of it is
   * already leased or running.
   */
  waiting: InstallationWaiting | null;
  updatedAt: string;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

// ── Why a planned install waits ─────────────────────────────────────────────

/** Why a planned installation has not started, in the order it is checked. */
export const INSTALLATION_WAITING_REASONS = [
  "INSTALLS_OFF",
  "INSTALLS_KEY_MISSING",
  "KEY_REFUSED",
  "PREREQUISITE",
  "NOT_QUEUED",
  "RUNNER_NEVER_SEEN",
  "RUNNER_QUIET",
  "QUEUED",
] as const;
export type InstallationWaitingReason =
  (typeof INSTALLATION_WAITING_REASONS)[number];

export interface InstallationWaiting {
  reason: InstallationWaitingReason;
  /** One plain sentence for the person. */
  text: string;
  /** For RUNNER_QUIET: when the computer last asked for work; for KEY_REFUSED: when its key was refused. */
  since: string | null;
}

/**
 * A runner that has not leased for this long is "quiet". Its last-seen time
 * is written at most every {@link HOST_RUNNER_SEEN_WRITE_SECONDS} (5 min), so
 * a live runner's is never older than that plus one lease pass: twice the
 * write interval (10 min) never calls a live runner quiet.
 */
export const HOST_RUNNER_QUIET_SECONDS = 2 * HOST_RUNNER_SEEN_WRITE_SECONDS;

/** The sentence for "the switch is on, but no live key carries it". */
export function installsKeyMissingText(computerName: string): string {
  return `"Installs from the pod" is on for ${computerName}, but its key does not have the permission to install yet: press Repair on its page, or reconnect ${computerName}.`;
}

/**
 * The sentence for "its worker asked for its installs with a key that lacks
 * `host.runner`, and was refused". Pure.
 */
export function keyRefusedText(
  computerName: string,
  at: Date,
  keyHint: string | null
): string {
  const key = keyHint ? ` (key …${keyHint})` : "";
  return `${computerName} tried to pick up its installs at ${plainMoment(at)} with a key that does not have the permission to install${key}. Press Repair on its page; if it is still refused, reconnect it: run synap pods reconnect on ${computerName}.`;
}

/** What the waiting derivation reads of the installation's jobs. */
export interface WaitingJobs {
  /** A lifecycle job of it is leased or running. */
  inFlight: boolean;
  /** A lifecycle job of it is queued (the runner's next pass takes it). */
  queued: boolean;
  /** Another lifecycle job is leased or running on its computer: its runner is busy, not quiet. */
  computerBusy: boolean;
  /** The capabilities it needs first on its computer (`requiredCapabilityKeys`). */
  prerequisites: readonly string[];
}

/** What the waiting derivation reads of the computer. */
export interface WaitingComputer {
  name: string;
  installsFromPod: boolean;
  hostRunnerKey: boolean;
  /** When its host runner last leased; null = never. */
  hostRunnerSeenAt: Date | null;
  /**
   * When its worker was last refused at the host-job door for its key's
   * scope (`hostRunnerRefused`); null = never.
   */
  hostRunnerRefusedAt: Date | null;
  /** The last 4 characters of that refused key's id; null when unknown. */
  hostRunnerRefusedKeyHint: string | null;
}

/** "9 Dec 2026, 14:05 UTC": a moment a person reads, the same on every door. */
function plainMoment(d: Date): string {
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

/**
 * Why this installation waits, or null when it does not: only a `planned`
 * one the person still wants, with no job of it leased or running. Checked
 * in order: the switch is off; the switch is on but no live key carries
 * `host.runner` (the lease door refuses the computer); the computer's worker
 * WAS refused at the lease door since it last leased (the key it sends lacks
 * `host.runner`, whatever its other keys carry: what "never seen" or "quiet"
 * would hide); no job of it is
 * queued (it waits for a prerequisite, `nextJobFor`, or nothing queued it);
 * its runner never leased; it has not leased for
 * {@link HOST_RUNNER_QUIET_SECONDS} while nothing else runs there; else it
 * is queued for the runner's next pass. Pure.
 */
export function installationWaiting(
  row: Pick<InstallationRow, "status" | "desiredState">,
  computer: WaitingComputer,
  jobs: WaitingJobs,
  now: Date = new Date()
): InstallationWaiting | null {
  if (row.status !== "planned" || row.desiredState !== "installed") return null;
  if (jobs.inFlight) return null;
  if (!computer.installsFromPod)
    return {
      reason: "INSTALLS_OFF",
      text: `${computer.name} does not take installs: turn on "Installs from the pod" on its page.`,
      since: null,
    };
  if (!computer.hostRunnerKey)
    return {
      reason: "INSTALLS_KEY_MISSING",
      text: installsKeyMissingText(computer.name),
      since: null,
    };
  const refused = computer.hostRunnerRefusedAt;
  if (
    refused &&
    (!computer.hostRunnerSeenAt || refused > computer.hostRunnerSeenAt)
  )
    return {
      reason: "KEY_REFUSED",
      text: keyRefusedText(
        computer.name,
        refused,
        computer.hostRunnerRefusedKeyHint
      ),
      since: refused.toISOString(),
    };
  if (!jobs.queued)
    return jobs.prerequisites.length > 0
      ? {
          reason: "PREREQUISITE",
          text: `It waits for ${jobs.prerequisites.join(", ")} on ${computer.name}: it starts once ${jobs.prerequisites.length > 1 ? "those are" : "that is"} installed.`,
          since: null,
        }
      : {
          reason: "NOT_QUEUED",
          text: "Nothing is queued for it: remove it and install it again.",
          since: null,
        };
  const seen = computer.hostRunnerSeenAt;
  if (!seen)
    return {
      reason: "RUNNER_NEVER_SEEN",
      text: `${computer.name} has not asked for its installs yet: check that Synap is running on it.`,
      since: null,
    };
  if (
    !jobs.computerBusy &&
    (now.getTime() - seen.getTime()) / 1000 > HOST_RUNNER_QUIET_SECONDS
  )
    return {
      reason: "RUNNER_QUIET",
      text: `${computer.name} has not asked for work since ${plainMoment(seen)}: check that Synap is running on it.`,
      since: seen.toISOString(),
    };
  return {
    reason: "QUEUED",
    text: jobs.computerBusy
      ? `Queued: ${computer.name} is busy with another install and picks it up next.`
      : `Queued: ${computer.name} picks it up on its next pass.`,
    since: null,
  };
}

export function toInstallationView(
  row: InstallationRow,
  computerName: string,
  now: Date = new Date(),
  computerOs: string | null = null,
  /** What the waiting derivation reads; absent, a planned row reads no wait. */
  waitingOn: { computer: WaitingComputer; jobs: WaitingJobs } | null = null
): InstallationView {
  const health = installationHealth(row, now);
  let postInstall: PostInstall | null = null;
  let postInstallProblem: string | null = null;
  try {
    postInstall = postInstallFor(row.manifest, row.observedOs ?? computerOs);
  } catch (err) {
    if (!(err instanceof ComputerBlockError)) throw err;
    postInstallProblem = err.message;
  }
  return {
    id: row.id,
    computerId: row.machineUserId,
    computerName,
    capabilityKey: row.capabilityKey,
    kind: row.kind,
    status: row.status,
    statusDetail: row.statusDetail,
    desiredState: row.desiredState,
    desiredVersion: row.desiredVersion,
    approvedAt: iso(row.approvedAt),
    observedVersion: row.observedVersion,
    observedOs: row.observedOs,
    observedArch: row.observedArch,
    verifiedAt: iso(row.verifiedAt),
    health: health.health,
    healthDetail: health.detail,
    settings: row.settings ?? {},
    postInstall,
    postInstallProblem,
    toolState: toolStateOf(row, now),
    waiting: waitingOn
      ? installationWaiting(row, waitingOn.computer, waitingOn.jobs, now)
      : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The tool's own word on itself while it is fresh (`toolStateFresh`); else null. */
function toolStateOf(
  row: Pick<InstallationRow, "health" | "manifest">,
  now: Date
): InstallationView["toolState"] {
  const tool = row.health?.tool;
  if (!tool || !toolStateFresh(tool.reportedAt, row.manifest ?? {}, now))
    return null;
  return {
    state: tool.state,
    reason: tool.reason ?? null,
    since: tool.since ?? null,
    reportedAt: tool.reportedAt,
  };
}

/**
 * Each computer's name, the system it reported (`agent_metadata.platform`),
 * its switch, when its host runner last leased and when its key was last
 * refused at the lease door.
 */
async function namesOf(ids: readonly string[]): Promise<
  Map<
    string,
    {
      name: string;
      os: string | null;
      installsFromPod: boolean;
      hostRunnerSeenAt: Date | null;
      hostRunnerRefused: { at: Date; keyHint: string | null } | null;
    }
  >
> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      agentMetadata: users.agentMetadata,
    })
    .from(users)
    .where(inArray(users.id, [...ids]));
  return new Map(
    rows.map((r) => {
      const meta = r.agentMetadata as {
        platform?: unknown;
        hostsServices?: unknown;
      } | null;
      const platform = meta?.platform;
      return [
        r.id,
        {
          name: machineName(r),
          os: typeof platform === "string" ? platform : null,
          installsFromPod: meta?.hostsServices === true,
          hostRunnerSeenAt: hostRunnerSeenAt(r.agentMetadata),
          hostRunnerRefused: hostRunnerRefused(r.agentMetadata),
        },
      ];
    })
  );
}

/**
 * The person's installations, through the access layer (the owner floor):
 * the live ones (not removed), by computer then capability. Both filters
 * optional: one computer's ("this computer's tools"), or the computers that
 * have one capability ("which computers have X").
 */
export async function listInstallations(
  access: AccessContext,
  filter: { computerId?: string; capabilityKey?: string } = {}
): Promise<InstallationView[]> {
  const conds = [
    ne(installations.status, "removed"),
    filter.computerId
      ? eq(installations.machineUserId, filter.computerId)
      : undefined,
    filter.capabilityKey
      ? eq(installations.capabilityKey, filter.capabilityKey)
      : undefined,
  ].filter((c) => c !== undefined);
  const rows = await scopedDb(access).findMany<InstallationRow>(installations, {
    where: and(...conds),
  });
  return toViews(rows);
}

/** One installation with its approved snapshot, read by id (`detail`). */
export interface InstallationDetail extends InstallationView {
  capabilityId: string | null;
  /** The pod definition's version the snapshot was taken at (`h-…`). */
  capabilityVersion: string | null;
  /** The computer block AS APPROVED: what the runner builds from. */
  manifest: Record<string, unknown>;
  /** Service id → image digest, pinned at approval. */
  digests: Record<string, string>;
  /** The pod capability row's CURRENT computer block; null when the pod has none. */
  current: {
    capabilityId: string;
    version: string | null;
    manifest: Record<string, unknown>;
  } | null;
  /**
   * The snapshot against `current`, the comparison an update request makes
   * (`requestNeedsApproval`): `same` ⇒ an update is a repair at the approved
   * definition (asks nobody); `changed` ⇒ an update asks the person again;
   * `no_current_definition` ⇒ the pod has no installable definition of it.
   */
  drift:
    | {
        verdict: "same" | "changed";
        recipesAdded: string[];
        recipesRemoved: string[];
      }
    | { verdict: "no_current_definition" };
}

/**
 * ONE live installation by id with its approved snapshot and its drift
 * against the pod's current definition (ticket c5e95df3), through the same
 * owner floor as {@link listInstallations}. Null when the floor reaches no
 * such live row.
 */
export async function getInstallationDetail(
  access: AccessContext,
  installationId: string
): Promise<InstallationDetail | null> {
  const [row] = await scopedDb(access).findMany<InstallationRow>(
    installations,
    {
      where: and(
        eq(installations.id, installationId),
        ne(installations.status, "removed")
      ),
    }
  );
  if (!row) return null;
  const [view] = await toViews([row]);
  const current = await loadInstallableCapability(row.capabilityKey);
  const manifest = row.manifest ?? {};
  const change = current ? definitionChange(manifest, current.manifest) : null;
  return {
    ...view!,
    capabilityId: row.capabilityId,
    capabilityVersion: row.capabilityVersion,
    manifest,
    digests: row.digests ?? {},
    current: current
      ? {
          capabilityId: current.capabilityId,
          version: current.version,
          manifest: current.manifest,
        }
      : null,
    drift: change
      ? {
          verdict: change.same ? "same" : "changed",
          recipesAdded: change.recipesAdded,
          recipesRemoved: change.recipesRemoved,
        }
      : { verdict: "no_current_definition" },
  };
}

/**
 * What is installed on ONE computer, read for that computer's own key: its
 * person's live rows on it (owner AND machine), the floor the host-job
 * routes read on, never through a grant. The caller is the computer itself
 * (`resolveCallerComputer` returned it for its own key): a computer reads
 * what is on it whatever its key's grant names, and nothing on another
 * computer or of another person.
 */
export async function listComputerOwnInstallations(
  computer: ComputerRef,
  filter: { capabilityKey?: string } = {}
): Promise<InstallationView[]> {
  const rows = await db
    .select()
    .from(installations)
    .where(
      and(
        eq(installations.userId, computer.ownerUserId),
        eq(installations.machineUserId, computer.id),
        ne(installations.status, "removed"),
        filter.capabilityKey
          ? eq(installations.capabilityKey, filter.capabilityKey)
          : undefined
      )
    );
  return toViews(rows);
}

/** Rows by computer then capability, each as the doors return it. */
async function toViews(rows: InstallationRow[]): Promise<InstallationView[]> {
  rows.sort(
    (a, b) =>
      a.machineUserId.localeCompare(b.machineUserId) ||
      a.capabilityKey.localeCompare(b.capabilityKey)
  );
  // Why a planned one waits needs its computer's key and whether a job of
  // it is out: read once for the whole list, only for the planned rows.
  const planned = rows.filter(
    (r) => r.status === "planned" && r.desiredState === "installed"
  );
  const plannedComputers = [...new Set(planned.map((r) => r.machineUserId))];
  const [names, keyHolders, open] = await Promise.all([
    namesOf([...new Set(rows.map((r) => r.machineUserId))]),
    loadHostRunnerKeyHolders(plannedComputers),
    openLifecycleJobs(
      planned.map((r) => r.id),
      plannedComputers
    ),
  ]);
  const now = new Date();
  return rows.map((r) => {
    const computer = names.get(r.machineUserId);
    const name = computer?.name ?? r.machineUserId;
    // A computer the read did not find gives no reason: "the switch is off"
    // would be a guess, not a fact.
    if (!computer) return toInstallationView(r, name, now, null, null);
    return toInstallationView(r, name, now, computer.os ?? null, {
      computer: {
        name,
        installsFromPod: computer.installsFromPod,
        hostRunnerKey: keyHolders.has(r.machineUserId),
        hostRunnerSeenAt: computer.hostRunnerSeenAt ?? null,
        hostRunnerRefusedAt: computer.hostRunnerRefused?.at ?? null,
        hostRunnerRefusedKeyHint: computer.hostRunnerRefused?.keyHint ?? null,
      },
      jobs: {
        inFlight: open.inFlight.has(r.id),
        queued: open.queued.has(r.id),
        computerBusy: open.busyComputers.has(r.machineUserId),
        prerequisites: requiredCapabilityKeys(
          r,
          r.observedOs ?? computer.os ?? null
        ),
      },
    });
  });
}

/**
 * The open lifecycle jobs the waiting derivation reads, in ONE read: which of
 * the installations `ids` have one leased or running (`inFlight`) or queued
 * (`queued`), and which of the `computers` run one now (`busyComputers`).
 */
async function openLifecycleJobs(
  ids: readonly string[],
  computers: readonly string[]
): Promise<{
  inFlight: Set<string>;
  queued: Set<string>;
  busyComputers: Set<string>;
}> {
  const out = {
    inFlight: new Set<string>(),
    queued: new Set<string>(),
    busyComputers: new Set<string>(),
  };
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      installationId: hostJobs.installationId,
      machineUserId: hostJobs.machineUserId,
      status: hostJobs.status,
    })
    .from(hostJobs)
    .where(
      and(
        ne(hostJobs.kind, "verb"),
        or(
          and(
            inArray(hostJobs.installationId, [...ids]),
            inArray(hostJobs.status, ["queued", "leased", "running"])
          ),
          and(
            inArray(hostJobs.machineUserId, [...computers]),
            inArray(hostJobs.status, ["leased", "running"])
          )
        )
      )
    );
  const mine = new Set(ids);
  for (const r of rows) {
    const running = r.status === "leased" || r.status === "running";
    if (running) out.busyComputers.add(r.machineUserId);
    if (!r.installationId || !mine.has(r.installationId)) continue;
    (running ? out.inFlight : out.queued).add(r.installationId);
  }
  return out;
}

// ── The manifest a request installs ────────────────────────────────────────

export interface InstallableCapability {
  capabilityId: string;
  capabilityKey: string;
  /** The computer blocks AS STORED by the applier (`metadata.computer`). */
  manifest: Record<string, unknown>;
  kind: "service" | "tool";
  /**
   * The pod definition's version, as the catalog lists it (its content hash,
   * `h-…`, `contentHashVersion`); null when the row carries no hash. Stamped
   * on the installation as `capabilityVersion` when its snapshot is taken.
   */
  version: string | null;
}

/**
 * The installed capability a request names, by catalog key, with its
 * computer blocks. Null when the pod has no such capability or it has
 * nothing to install on a computer.
 */
export async function loadInstallableCapability(
  capabilityKey: string
): Promise<InstallableCapability | null> {
  const rows = await db
    .select({
      id: capabilities.id,
      key: capabilities.templateKey,
      metadata: capabilities.metadata,
    })
    .from(capabilities)
    .where(eq(capabilities.templateKey, capabilityKey))
    .orderBy(desc(capabilities.updatedAt))
    .limit(5);
  for (const r of rows) {
    const computer = (r.metadata as Record<string, unknown> | null)?.computer;
    if (!computer || typeof computer !== "object") continue;
    const parsed = CapabilityComputerSpecSchema.safeParse(computer);
    if (!parsed.success) continue;
    const kind = installKind(parsed.data);
    if (!kind) continue;
    const contentHash = (r.metadata as Record<string, unknown>).contentHash;
    return {
      capabilityId: r.id,
      capabilityKey,
      manifest: computer as Record<string, unknown>,
      kind,
      version: contentHashVersion(
        typeof contentHash === "string" ? contentHash : null
      ),
    };
  }
  return null;
}

/** Why this capability cannot go on this computer, in words; null when it can. */
export function installRefusal(
  capability: Pick<InstallableCapability, "manifest">,
  computer: ComputerRef
): string | null {
  if (!computer.installsFromPod)
    return `Turn on "Installs from the pod" for ${computer.name} first.`;
  // The switch is on, but the host-job door reads the KEY's scope: with no
  // live key carrying it, the install would sit planned with nothing moving.
  if (!computer.hostRunnerKey) return installsKeyMissingText(computer.name);
  return placementRefusal(capability.manifest, {
    os: computer.os,
    arch: computer.arch,
  });
}

// ── The ask ─────────────────────────────────────────────────────────────────

export const INSTALLATION_REQUEST_ACTIONS = [
  "install",
  "update",
  "verify",
  "remove",
] as const;
export type InstallationRequestAction =
  (typeof INSTALLATION_REQUEST_ACTIONS)[number];

/** The live installation of one capability on one computer, if any. */
export async function loadLiveInstallation(
  machineUserId: string,
  capabilityKey: string
): Promise<InstallationRow | null> {
  const [row] = await db
    .select()
    .from(installations)
    .where(
      and(
        eq(installations.machineUserId, machineUserId),
        eq(installations.capabilityKey, capabilityKey),
        ne(installations.status, "removed")
      )
    )
    .limit(1);
  return row ?? null;
}

/** What the pod's current definition changes against an installation's snapshot. */
export interface DefinitionChange {
  /** The snapshot IS the pod's current definition: an update is a repair. */
  same: boolean;
  recipesAdded: string[];
  recipesRemoved: string[];
  /**
   * The recipes that run WITHOUT the person's approval after the update and
   * did not before: new recipes declaring `effect: "read"`, and recipes that
   * now declare it. Named on the card: approving them is approving that.
   */
  recipesNowRead: string[];
}

/** The raw recipes a computer block declares (flat, or under `spec`). */
function rawRecipesOf(manifest: Record<string, unknown>): unknown[] {
  const spec =
    manifest.spec && typeof manifest.spec === "object"
      ? (manifest.spec as Record<string, unknown>)
      : manifest;
  return Array.isArray(spec.recipes) ? spec.recipes : [];
}

/** The recipe names a computer block declares (flat, or under `spec`). */
function recipeNamesOf(manifest: Record<string, unknown>): string[] {
  return rawRecipesOf(manifest)
    .map((r) =>
      r && typeof r === "object" ? (r as { name?: unknown }).name : null
    )
    .filter((n): n is string => typeof n === "string");
}

/**
 * The recipes a computer block declares as READS (`effect: "read"`), each
 * checked by the one schema: an agent's run of one may run without asking
 * (`recipeReadVerdict`), so the install and update cards name them.
 */
export function readRecipeNamesOf(manifest: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const raw of rawRecipesOf(manifest)) {
    const parsed = recipeSchema.safeParse(raw);
    if (parsed.success && recipeEffect(parsed.data) === "read")
      out.push(parsed.data.name);
  }
  return out;
}

/**
 * The approved snapshot against the pod's current definition of the same
 * capability: whether they differ at all (the whole computer block), and the
 * recipes the update adds or removes, named on the card.
 */
export function definitionChange(
  approved: Record<string, unknown>,
  current: Record<string, unknown>
): DefinitionChange {
  const before = new Set(recipeNamesOf(approved));
  const after = new Set(recipeNamesOf(current));
  const readBefore = new Set(readRecipeNamesOf(approved));
  return {
    same: deepEqual(approved, current),
    recipesAdded: [...after].filter((n) => !before.has(n)),
    recipesRemoved: [...before].filter((n) => !after.has(n)),
    recipesNowRead: readRecipeNamesOf(current).filter(
      (n) => !readBefore.has(n)
    ),
  };
}

/**
 * Does this ask need the person's approval? Approval is once per
 * (capability, computer, definition): a verify, or an install of what is
 * already approved (a repair), asks nobody. A first install, a new version,
 * a removal or a reinstall (after a removal: no live row) asks again, and so
 * does an UPDATE when the pod's capability has a newer definition than the
 * installation's snapshot (`current`): it widens what runs on the computer
 * (founder decision 2: upgrades ask). An update to the definition already
 * approved is a repair. Settings that differ from the ones kept
 * (`req.settings`, resolved) are a change the person approves too.
 */
export function requestNeedsApproval(
  row: InstallationRow | null,
  req: {
    action: InstallationRequestAction;
    version?: string | null;
    settings?: Record<string, unknown> | null;
  },
  current?: Record<string, unknown> | null
): boolean {
  if (req.action === "verify") return false;
  if (req.action === "remove") return true;
  if (!row || !row.approvedAt || row.desiredState !== "installed") return true;
  if (req.settings && !deepEqual(req.settings, row.settings ?? {})) return true;
  if (
    req.action === "update" &&
    !req.version &&
    current &&
    !definitionChange(row.manifest ?? {}, current).same
  )
    return true;
  return (req.version ?? row.desiredVersion ?? null) !== row.desiredVersion;
}

/**
 * Write what the person approved (directly, or by approving an agent's
 * ask), then reconcile. A first install creates the live row with the
 * manifest AS APPROVED and its settings; a new version or new settings
 * update the asked half and the snapshot (an installed tool whose settings
 * changed runs an `update`); a removal sets the desired state. `settings`
 * are already resolved against `capability.manifest` (`resolveSettings`);
 * absent, the row keeps its own. Returns the installation and the job it
 * queued, if any.
 */
export async function applyInstallationRequest(input: {
  computer: ComputerRef;
  capability: InstallableCapability;
  action: Exclude<InstallationRequestAction, "verify">;
  version?: string | null;
  approverId: string;
  proposalId?: string | null;
  settings?: Record<string, unknown>;
}): Promise<{ installation: InstallationRow; jobId: string | null }> {
  const now = new Date();
  const live = await loadLiveInstallation(
    input.computer.id,
    input.capability.capabilityKey
  );
  let row: InstallationRow;
  let kindHint: HostJobKind | undefined;
  if (input.action === "remove") {
    if (!live) throw new InstallationRequestError("NOT_INSTALLED");
    [row] = (await db
      .update(installations)
      .set({
        desiredState: "removed",
        approvedAt: now,
        approvedBy: input.approverId,
        ...(input.proposalId ? { proposalId: input.proposalId } : {}),
        updatedAt: now,
      })
      .where(eq(installations.id, live.id))
      .returning()) as [InstallationRow];
    // The person asked: it runs now, whatever the ladder's back-off.
    kindHint = "remove";
  } else if (!live) {
    const [inserted] = await db
      .insert(installations)
      .values({
        userId: input.computer.ownerUserId,
        kind: input.capability.kind,
        capabilityId: input.capability.capabilityId,
        capabilityKey: input.capability.capabilityKey,
        machineUserId: input.computer.id,
        manifest: input.capability.manifest,
        settings: input.settings ?? {},
        capabilityVersion: input.capability.version,
        desiredState: "installed",
        desiredVersion: input.version ?? null,
        approvedAt: now,
        approvedBy: input.approverId,
        proposalId: input.proposalId ?? null,
        status: "planned",
      })
      // Another ask won the race for the one live row: read it below.
      .onConflictDoNothing()
      .returning();
    row =
      inserted ??
      (await loadLiveInstallation(
        input.computer.id,
        input.capability.capabilityKey
      ))!;
  } else {
    const upgrade =
      live.status === "installed" &&
      (input.version ?? null) !== (live.desiredVersion ?? null);
    // New settings reach an installed tool by an update: the runner writes
    // them and restarts what reads them (its login item).
    const resettle =
      live.status === "installed" &&
      input.settings !== undefined &&
      !deepEqual(input.settings, live.settings ?? {});
    [row] = (await db
      .update(installations)
      .set({
        desiredState: "installed",
        desiredVersion: input.version ?? live.desiredVersion,
        manifest: input.capability.manifest,
        ...(input.settings !== undefined ? { settings: input.settings } : {}),
        capabilityVersion: input.capability.version,
        capabilityId: input.capability.capabilityId,
        approvedAt: now,
        approvedBy: input.approverId,
        ...(input.proposalId ? { proposalId: input.proposalId } : {}),
        updatedAt: now,
      })
      .where(eq(installations.id, live.id))
      .returning()) as [InstallationRow];
    if (upgrade || resettle || input.action === "update") kindHint = "update";
    // The person approved a repair (their own ask, or the pod's "try
    // again" card): it runs now, whatever the self-heal ladder says.
    else if (input.action === "install") kindHint = repairKindFor(live);
  }
  const jobId = await reconcileInstallation(row, { kind: kindHint });
  // Where its data lives (a `location` setting): made ready under this same
  // approval, on every install, update or repair, so a step that failed is
  // tried again (each step is idempotent: one open folder job, one pending
  // engine ask, the library kept on the installation).
  if (input.action !== "remove") {
    const { ensureLocations } = await import("./locations.js");
    await ensureLocations(row);
  }
  if (input.action === "install" && !jobId) {
    // An install that waits for a prerequisite nobody approved on this
    // computer: ONE ask, now, never one per lease.
    const prerequisites = await loadPrerequisiteState(row);
    if (prerequisites.missing.length > 0) {
      await askForPrerequisites(row, prerequisites.missing);
    }
  }
  return { installation: row, jobId };
}

/**
 * The job a person's repair ask (an install of the version already
 * approved) runs now, past the ladder: an install on an installed or failed
 * installation; a CHECK first on one left installing or updating by a job
 * that ended without its finish (the tool may well be there: finding
 * 36daa4e2's media-matte), which `reconcileInstallation` releases to
 * `failed` before it queues, so a failed check is then repaired. Nothing
 * while a lifecycle job is still open (the one open job stays the one).
 */
export function repairKindFor(
  row: Pick<InstallationRow, "status">
): HostJobKind | undefined {
  if (row.status === "installed" || row.status === "failed") return "install";
  if (row.status === "installing" || row.status === "updating") return "verify";
  return undefined;
}

export class InstallationRequestError extends Error {
  constructor(readonly code: "NOT_INSTALLED") {
    super(code);
  }
}

// ── The reconciler ──────────────────────────────────────────────────────────

/** An installation's prerequisites (`placement.requires.capabilities`) as they stand on its computer. */
export interface PrerequisiteState {
  /** Approved on this computer, not installed and working yet: an install waits for it. */
  waiting: string[];
  /** Not approved on this computer: an install waits for the person's yes. */
  missing: string[];
}

export const NO_PREREQUISITES: PrerequisiteState = { waiting: [], missing: [] };

/**
 * The capability keys an installation's manifest needs first on its computer,
 * for that computer's system (an entry with `os` counts only there). Pure.
 */
export function requiredCapabilityKeys(
  row: Pick<InstallationRow, "capabilityKey" | "manifest">,
  os: string | null
): string[] {
  // A row written before its manifest was stored (or a test's bare row) has none: no prerequisite.
  const placement = (row.manifest?.placement ?? {}) as {
    requires?: { capabilities?: Array<{ slug?: unknown; os?: unknown }> };
  };
  const keys = new Set<string>();
  for (const dep of placement.requires?.capabilities ?? []) {
    if (typeof dep?.slug !== "string" || dep.slug === row.capabilityKey)
      continue;
    if (typeof dep.os === "string" && os && dep.os !== os) continue;
    keys.add(dep.slug);
  }
  return [...keys];
}

/**
 * Where each prerequisite of this installation stands on the same computer:
 * ready (installed, its last check not failed), waiting (approved, not ready
 * yet) or missing (no live installation the person still wants).
 */
export async function loadPrerequisiteState(
  row: InstallationRow
): Promise<PrerequisiteState> {
  let os = row.observedOs;
  if (!os) {
    const [computer] = await db
      .select({ agentMetadata: users.agentMetadata })
      .from(users)
      .where(eq(users.id, row.machineUserId))
      .limit(1);
    const platform = (computer?.agentMetadata as { platform?: unknown } | null)
      ?.platform;
    os = typeof platform === "string" ? platform : null;
  }
  const keys = requiredCapabilityKeys(row, os);
  if (keys.length === 0) return NO_PREREQUISITES;
  const deps = await db
    .select()
    .from(installations)
    .where(
      and(
        eq(installations.machineUserId, row.machineUserId),
        eq(installations.userId, row.userId),
        inArray(installations.capabilityKey, keys),
        ne(installations.status, "removed")
      )
    );
  const state: PrerequisiteState = { waiting: [], missing: [] };
  for (const key of keys) {
    const dep = deps.find((d) => d.capabilityKey === key);
    if (!dep || dep.desiredState === "removed") state.missing.push(key);
    else if (
      dep.status !== "installed" ||
      installationHealth(dep).health === "failed"
    )
      state.waiting.push(key);
  }
  return state;
}

/**
 * What job (if any) turns this installation's asked state into its observed
 * one. Pure; {@link reconcileInstallation} queues it. `hint` is a person's own
 * ask (an approved upgrade is an `update`, a repair an `install`, a removal a
 * `remove`): it runs now. The rest is derived, and every job runs the
 * manifest snapshot the person approved:
 *   - desired removed and not removing        → remove
 *   - planned                                 → install
 *   - failed (an install or an update that
 *     did not finish)                         → a check first (the tool may
 *                                               work after all: tonight's
 *                                               ffmpeg, installed, recorded
 *                                               failed after a timeout); after
 *                                               a failed check → install
 *   - installed, last check failed            → install (a repair)
 *   - installed, drifted                      → install, ONCE per finding: a
 *                                               package manager that cannot
 *                                               pin a version would drift
 *                                               forever
 *   - installed, check due (never, or past
 *     `verify.reverifyEvery`, default P7D, or
 *     a tool not checked for 10 min when the
 *     runner came back: `recheckTools`)       → verify
 * A job that failed is tried again only through the ladder
 * ({@link selfHealGate}: back-off, cap, a person's stop). An install (first
 * or repair) waits, counting no failure, while a prerequisite is not ready.
 */
export function nextJobFor(
  row: InstallationRow,
  now: Date = new Date(),
  hint?: HostJobKind,
  history: readonly InstallationJobHistoryEntry[] = [],
  prerequisites: PrerequisiteState = NO_PREREQUISITES,
  recheckTools = false
): HostJobKind | null {
  if (row.status === "removed" || row.status === "removing") return null;
  if (row.desiredState === "removed") {
    return hint === "remove" || selfHealGate(history, now).open
      ? "remove"
      : null;
  }
  if (hint) return hint;
  const install = (): HostJobKind | null =>
    prerequisites.waiting.length === 0 && prerequisites.missing.length === 0
      ? "install"
      : null;
  if (row.status === "planned") return install();
  if (row.status === "failed") {
    if (!selfHealGate(history, now).open) return null;
    const last = history[0];
    return last?.kind === "verify" && last.status === "failed"
      ? install()
      : "verify";
  }
  if (row.status !== "installed") return null;
  const health = installationHealth(row, now).health;
  if (health === "failed") {
    return selfHealGate(history, now).open ? install() : null;
  }
  if (health === "drifted") {
    const last = history[0]?.kind ?? null;
    return last === "install" || last === "update" ? null : install();
  }
  const verify = (row.manifest.verify ?? {}) as { reverifyEvery?: unknown };
  const cadence =
    isoDurationSeconds(verify.reverifyEvery) ?? TOOL_REVERIFY_DEFAULT_SECONDS;
  const every =
    recheckTools && row.kind === "tool"
      ? Math.min(cadence, TOOL_RECHECK_MIN_AGE_SECONDS)
      : cadence;
  if (
    row.verifiedAt === null ||
    (now.getTime() - row.verifiedAt.getTime()) / 1000 > every
  )
    return "verify";
  return null;
}

/**
 * When the computer's runner comes back (`noteHostRunner`), every tool on it
 * not checked in this long is checked again: a version check, cheap, and the
 * moment a tool removed by hand is found (instead of its next `reverifyEvery`).
 */
export const TOOL_RECHECK_MIN_AGE_SECONDS = 10 * 60;

/**
 * Queue the next job for this installation, at most ONE open lifecycle job
 * per installation: a second insert meets the partial unique index and is a
 * no-op (hosted verb runs are not counted, 0415). Returns the queued job's id, or null when nothing was due, the
 * ladder holds it back, or a job is already open.
 */
export async function reconcileInstallation(
  current: InstallationRow,
  opts: { now?: Date; kind?: HostJobKind; recheckTools?: boolean } = {}
): Promise<string | null> {
  // A status only a job's finish moves, with no job open to finish it: it
  // is failed (checked, then repaired), never left for good (36daa4e2).
  const row = HELD_INSTALLATION_STATUSES.includes(current.status)
    ? ((await releaseOrphanedInstallation(current)) ?? current)
    : current;
  const history = await loadInstallationJobHistory(row.id);
  const prerequisites =
    row.desiredState === "installed"
      ? await loadPrerequisiteState(row)
      : NO_PREREQUISITES;
  const kind = nextJobFor(
    row,
    opts.now,
    opts.kind,
    history,
    prerequisites,
    opts.recheckTools ?? false
  );
  if (!kind) return null;
  const [job] = await db
    .insert(hostJobs)
    .values({
      kind,
      installationId: row.id,
      userId: row.userId,
      machineUserId: row.machineUserId,
      workspaceId: row.workspaceId,
      proposalId: row.proposalId,
      spec: {
        op: kind,
        capabilityKey: row.capabilityKey,
        version: row.desiredVersion,
      },
    })
    .onConflictDoNothing()
    .returning({ id: hostJobs.id });
  return job?.id ?? null;
}

/**
 * Reconcile every live installation on one computer: the door a lease calls
 * before it picks the queue head, so a computer waking from sleep finds the
 * one job each installation is due (a verify past its cadence), never a pile.
 * This replaces a separate timer: a computer that never leases has nothing
 * to run anyway.
 */
export async function reconcileComputer(
  runner: {
    machineUserId: string;
    ownerUserId: string;
  },
  opts: { recheckTools?: boolean } = {}
): Promise<number> {
  const rows = await db
    .select()
    .from(installations)
    .where(
      and(
        eq(installations.machineUserId, runner.machineUserId),
        eq(installations.userId, runner.ownerUserId),
        ne(installations.status, "removed"),
        // Skip the ones with an open LIFECYCLE job without a round trip per
        // row; a queued hosted verb run does not hold its check back (0415).
        drizzleSql`NOT EXISTS (SELECT 1 FROM ${hostJobs} WHERE ${hostJobs.installationId} = ${installations.id} AND ${hostJobs.kind} <> 'verb' AND ${hostJobs.status} IN ('queued', 'leased', 'running'))`
      )
    );
  let queued = 0;
  const now = new Date();
  for (const row of rows)
    if (
      await reconcileInstallation(row, {
        now,
        recheckTools: opts.recheckTools,
      })
    )
      queued += 1;
  return queued;
}
