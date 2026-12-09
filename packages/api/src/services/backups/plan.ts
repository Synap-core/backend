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

export const DEFAULT_EVERY_MINUTES: BackupEveryMinutes = 60;
export const DEFAULT_DRILL_EVERY_DAYS: DrillEveryDays = 7;

/**
 * The plan of a pod that never saved one: everything on, every place the
 * host reports, or `null` (unknown) when it has not reported.
 */
export function defaultBackupPlan(base: BackupBase | null): BackupPlan {
  const all = base ? base.destinations.map((d) => d.id) : null;
  return {
    version: 1,
    enabled: true,
    database: {
      enabled: true,
      everyMinutes: DEFAULT_EVERY_MINUTES,
      destinations: all,
    },
    files: { enabled: true, destinations: all },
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
  if (
    !bool(db.enabled) ||
    !bool(fl.enabled) ||
    dbDest === undefined ||
    flDest === undefined ||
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
    },
    files: { enabled: fl.enabled, destinations: flDest },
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
  base: BackupBase | null
): PlanProblem | null {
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
  const emptied = (a: string[] | null, b: string[] | null) =>
    a !== null && a.length > 0 && b !== null && b.length === 0;
  if (emptied(before.database.destinations, after.database.destinations))
    out.push("database_last_offsite_removed");
  if (emptied(before.files.destinations, after.files.destinations))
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
}

export function renderHostPlan(plan: BackupPlan, now: Date): HostBackupPlan {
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
  };
}

const offsiteOf = (d: string[] | null): boolean | null =>
  d === null ? null : d.length > 0;
