/**
 * The backup plan: what is copied, how often, where, and how often a copy is
 * restore-tested (design 427051bd §1.2-§1.3, ui-design 86437b76 variant B,
 * founder 8 Dec 2026). Pure: the router reads and writes it, the host follows
 * the file `renderHostPlan` makes.
 *
 * Where it lives: `pod_settings.settings.backups` (no table of its own).
 * Secrets never live here: a destination is an id, its credentials stay in
 * `.env` (today) or the vault (W2b).
 *
 * The destinations a plan may name are the ones the HOST says it has
 * (`state/backup-plan/base.json`, written by the backup loop): today at most
 * one, the off-host repository `.env` configures (Synap's vault on a pod the
 * control plane set up, or the person's own). This server's disk always holds
 * the local dumps and is not a destination a plan can remove.
 *
 * Weakening moves (decision D2: a person may turn copies off; a silent off is
 * the risk) need a sign-in from the last 15 minutes, the recovery kit's rule
 * (`sessionMarks`): turning backups or a scope off, and taking the last
 * off-host place away from a scope.
 */

/** How often the database is copied, in minutes (the picker's choices). */
export const BACKUP_EVERY_MINUTES = [15, 60, 360, 1440] as const;
export type BackupEveryMinutes = (typeof BACKUP_EVERY_MINUTES)[number];

/** How often each place is restore-tested, in days. */
export const DRILL_EVERY_DAYS = [7, 14, 30] as const;
export type DrillEveryDays = (typeof DRILL_EVERY_DAYS)[number];

export interface BackupScopePlan {
  enabled: boolean;
  /**
   * Ids of off-host destinations (`BackupDestination.id`). `null`: not known,
   * because the host has not said where its off-site copies go (no
   * base.json, or an unreadable one: finding cfb51850). Unknown is never
   * "none": the host then keeps doing what `.env` says.
   */
  destinations: string[] | null;
  /**
   * Ids of ADDED destinations this scope copies to (W2b: a place a pod admin
   * added on Backups › Add a destination, `BackupAddedDestination.id`).
   * Always known: the pod holds them, the host only follows them.
   */
  added: string[];
}

export interface BackupPlan {
  version: 1;
  /** The master switch. */
  enabled: boolean;
  database: BackupScopePlan & { everyMinutes: BackupEveryMinutes };
  /** Files are copied with each database run, never on their own clock. */
  files: BackupScopePlan;
  drill: { everyDays: DrillEveryDays };
}

/** An off-host place the host has (today: the repository in `.env`). */
export interface BackupDestination {
  id: string;
  /** `synap`: Synap's vault (a CP-registered pod's b2 repository). */
  kind: "synap" | "repository";
  /** The repository URL with any user:password removed. */
  display: string | null;
}

/** What the backup loop reports it has (`state/backup-plan/base.json`). */
export interface BackupBase {
  /** When the loop last wrote it. */
  sampledAt: string;
  destinations: BackupDestination[];
}

/**
 * A place a pod admin added (W2b, design 427051bd §1.2): a restic repository
 * and a vault reference to its credentials. Stored under
 * `pod_settings.settings.backupDestinations`, never in the plan a page sends
 * back, and never with a secret in it.
 */
export interface BackupAddedDestination {
  id: string;
  /** `s3`: any S3-compatible provider; `rest`: the person's restic REST server. */
  kind: "s3" | "rest";
  /** The one name Backups, Settings and the add flow show (`destinationName`). */
  name: string;
  /** The restic repository URL, never with a user:password in it. */
  repository: string;
  /** `vault://<id>`: its credentials in the pod's secrets vault. */
  credentialRef: string;
  /** The pod admin who added it: whose vault access resolves the credential. */
  addedBy: string;
  addedAt: string;
}

/** What a page may see of an added destination (no credential reference). */
export type BackupAddedDestinationView = Omit<
  BackupAddedDestination,
  "credentialRef" | "addedBy"
>;

export const ADDED_DESTINATION_ID = /^d-[0-9a-f]{8}$/;

export function parseAddedDestinations(raw: unknown): BackupAddedDestination[] {
  if (!Array.isArray(raw)) return [];
  const out: BackupAddedDestination[] = [];
  for (const x of raw) {
    const o = x as Record<string, unknown> | null;
    if (
      o &&
      typeof o.id === "string" &&
      ADDED_DESTINATION_ID.test(o.id) &&
      (o.kind === "s3" || o.kind === "rest") &&
      typeof o.name === "string" &&
      typeof o.repository === "string" &&
      typeof o.credentialRef === "string" &&
      typeof o.addedBy === "string" &&
      typeof o.addedAt === "string"
    )
      out.push({
        id: o.id,
        kind: o.kind,
        name: o.name,
        repository: o.repository,
        credentialRef: o.credentialRef,
        addedBy: o.addedBy,
        addedAt: o.addedAt,
      });
  }
  return out;
}

/**
 * Every 6 hours by default (decision D7, 4ee6f145, founder 10 Dec 2026): the
 * hourly full dump cost ~10% of all database time and skip-if-unchanged never
 * skipped (automations write every 5 min). Hourly stays a choice in Backups ›
 * Settings, and a plan already saved keeps its cadence.
 */
export const DEFAULT_EVERY_MINUTES: BackupEveryMinutes = 360;
export const DEFAULT_DRILL_EVERY_DAYS: DrillEveryDays = 7;

/**
 * The plan of a pod that never saved one: everything on, every place the
 * host reports, or `null` (unknown) when it has not reported.
 */
export function defaultBackupPlan(
  base: BackupBase | null,
  added: readonly string[] = []
): BackupPlan {
  const all = base ? base.destinations.map((d) => d.id) : null;
  return {
    version: 1,
    enabled: true,
    database: {
      enabled: true,
      everyMinutes: DEFAULT_EVERY_MINUTES,
      destinations: all,
      added: [...added],
    },
    files: { enabled: true, destinations: all, added: [...added] },
    drill: { everyDays: DEFAULT_DRILL_EVERY_DAYS },
  };
}

const bool = (v: unknown): v is boolean => typeof v === "boolean";
/** A list of ids, `null` (unknown), or `undefined` when it is neither. */
const ids = (v: unknown): string[] | null | undefined =>
  v === null
    ? null
    : Array.isArray(v) && v.every((x) => typeof x === "string" && x.length > 0)
      ? [...new Set(v as string[])]
      : undefined;

/**
 * The stored plan, or null when the blob is not one (absent, or written by
 * something else: then the default applies, said by `source`).
 */
export function parseBackupPlan(raw: unknown): BackupPlan | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const db = o.database as Record<string, unknown> | undefined;
  const fl = o.files as Record<string, unknown> | undefined;
  const dr = o.drill as Record<string, unknown> | undefined;
  if (o.version !== 1 || !bool(o.enabled) || !db || !fl || !dr) return null;
  const dbDest = ids(db.destinations);
  const flDest = ids(fl.destinations);
  // A plan saved before W2b has no `added`: none.
  const dbAdded = db.added === undefined ? [] : ids(db.added);
  const flAdded = fl.added === undefined ? [] : ids(fl.added);
  if (
    !bool(db.enabled) ||
    !bool(fl.enabled) ||
    dbDest === undefined ||
    flDest === undefined ||
    !dbAdded ||
    !flAdded ||
    !BACKUP_EVERY_MINUTES.includes(db.everyMinutes as BackupEveryMinutes) ||
    !DRILL_EVERY_DAYS.includes(dr.everyDays as DrillEveryDays)
  )
    return null;
  return {
    version: 1,
    enabled: o.enabled,
    database: {
      enabled: db.enabled,
      everyMinutes: db.everyMinutes as BackupEveryMinutes,
      destinations: dbDest,
      added: dbAdded,
    },
    files: { enabled: fl.enabled, destinations: flDest, added: flAdded },
    drill: { everyDays: dr.everyDays as DrillEveryDays },
  };
}

/** The host's report, or null when absent or not one. */
export function parseBackupBase(raw: unknown): BackupBase | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.version !== 1 || typeof o.sampledAt !== "string") return null;
  if (Number.isNaN(Date.parse(o.sampledAt))) return null;
  const list = Array.isArray(o.destinations) ? o.destinations : null;
  if (!list) return null;
  const destinations: BackupDestination[] = [];
  for (const d of list) {
    const x = d as Record<string, unknown> | null;
    if (
      !x ||
      typeof x.id !== "string" ||
      !/^[a-z0-9-]{1,40}$/.test(x.id) ||
      (x.kind !== "synap" && x.kind !== "repository")
    )
      return null;
    destinations.push({
      id: x.id,
      kind: x.kind,
      display:
        typeof x.display === "string" && x.display.length > 0
          ? x.display.slice(0, 300)
          : null,
    });
  }
  return { sampledAt: o.sampledAt, destinations };
}

/**
 * Why a plan cannot be saved, or null. A destination the host does not have
 * is refused (never stored as a promise the host cannot keep); files ride the
 * database run, so they cannot be on while the database is off.
 */
export type PlanProblem = "unknown_destination" | "files_need_database";

export function checkBackupPlan(
  plan: BackupPlan,
  base: BackupBase | null,
  addedIds: readonly string[] = []
): PlanProblem | null {
  const added = new Set(addedIds);
  for (const id of [...plan.database.added, ...plan.files.added])
    if (!added.has(id)) return "unknown_destination";
  // Places unknown (no base.json): nothing to judge them by, and the door
  // keeps the current places then (finding cfb51850), never the sent ones.
  const known = base ? new Set(base.destinations.map((d) => d.id)) : null;
  if (known)
    for (const id of [
      ...(plan.database.destinations ?? []),
      ...(plan.files.destinations ?? []),
    ])
      if (!known.has(id)) return "unknown_destination";
  if (plan.files.enabled && !plan.database.enabled)
    return "files_need_database";
  return null;
}

/** A move that weakens what is copied (decision D2): each needs a fresh sign-in. */
export type WeakeningMove =
  | "backups_off"
  | "database_off"
  | "files_off"
  | "database_last_offsite_removed"
  | "files_last_offsite_removed";

/**
 * The weakening moves from `before` to `after`. Strengthening, keeping, or
 * changing a cadence is not weakening (a slower cadence is the person's
 * load choice, decision D4; the ledger still says how old the last copy is).
 */
export function weakeningMoves(
  before: BackupPlan,
  after: BackupPlan
): WeakeningMove[] {
  const out: WeakeningMove[] = [];
  if (before.enabled && !after.enabled) out.push("backups_off");
  if (before.database.enabled && !after.database.enabled)
    out.push("database_off");
  if (before.files.enabled && !after.files.enabled) out.push("files_off");
  // Only a known list counts: an unknown one (`null`) is never "removed".
  // A scope's off-host places are the host's (`destinations`) and the added
  // ones (`added`): the LAST one going is the move.
  const emptied = (a: BackupScopePlan, b: BackupScopePlan) =>
    a.destinations !== null &&
    b.destinations !== null &&
    a.destinations.length + a.added.length > 0 &&
    b.destinations.length + b.added.length === 0;
  if (emptied(before.database, after.database))
    out.push("database_last_offsite_removed");
  if (emptied(before.files, after.files))
    out.push("files_last_offsite_removed");
  return out;
}

/**
 * The file the backup loop follows (`state/backup-plan/plan.json`): only what
 * the host acts on, in its own units. `offsite` is per scope because the host
 * has one repository today; W2b turns it into a list of destinations.
 */
export interface HostBackupPlan {
  version: 1;
  writtenAt: string;
  enabled: boolean;
  /** `offsite: null`: not known here, the host keeps what `.env` says. */
  database: { enabled: boolean; everySeconds: number; offsite: boolean | null };
  files: { enabled: boolean; offsite: boolean | null };
  drill: { everySeconds: number };
  /**
   * The added destinations the database copies to (W2b), credentials
   * resolved: the backup loop must run when the backend is down, so it reads
   * them here (design 427051bd §1.3; this file is 0600, at the trust level
   * of `.env`). `files`: the snapshot carries the files too.
   */
  repositories: HostRepository[];
}

export interface HostRepository {
  id: string;
  repository: string;
  /** Restic's own variables (AWS_ACCESS_KEY_ID…, RESTIC_REST_USERNAME…). */
  env: Record<string, string>;
  files: boolean;
}

export function renderHostPlan(
  plan: BackupPlan,
  now: Date,
  repositories: Omit<HostRepository, "files">[] = []
): HostBackupPlan {
  return {
    version: 1,
    writtenAt: now.toISOString(),
    enabled: plan.enabled,
    database: {
      enabled: plan.database.enabled,
      everySeconds: plan.database.everyMinutes * 60,
      offsite: offsiteOf(plan.database.destinations),
    },
    files: {
      enabled: plan.files.enabled,
      offsite: offsiteOf(plan.files.destinations),
    },
    drill: { everySeconds: plan.drill.everyDays * 86_400 },
    repositories: plan.database.enabled
      ? repositories
          .filter((r) => plan.database.added.includes(r.id))
          .map((r) => ({
            ...r,
            files: plan.files.enabled && plan.files.added.includes(r.id),
          }))
      : [],
  };
}

const offsiteOf = (d: string[] | null): boolean | null =>
  d === null ? null : d.length > 0;
