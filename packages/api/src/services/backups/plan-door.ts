/**
 * Read and save the backup plan (the `backups.getPlan` / `backups.setPlan`
 * doors). Dependencies come in as functions so every refusal is tested without
 * a database or a host.
 *
 * A weakening move (decision D2) is never applied on the first ask: the door
 * answers `confirm_required` with the moves (and whether a sign-in is due), so
 * the page states the consequence; the confirmed ask then needs a sign-in from
 * the last 15 minutes (`reauth_required` otherwise). The page never derives
 * which moves weaken: the door says.
 *
 * Save order: the host file first, then the stored plan. A save whose host
 * file could not be written changes nothing; one whose stored write fails puts
 * the previous plan back in the host file, so the loop never follows a plan
 * the page does not show.
 */
import {
  sessionMarks,
  type DeviceSessionLike,
  type KratosSessionLike,
} from "../../account-recovery/session-marks.js";
import {
  checkBackupPlan,
  defaultBackupPlan,
  parseBackupPlan,
  weakeningMoves,
  type BackupBase,
  type BackupPlan,
  type PlanProblem,
  type WeakeningMove,
} from "./plan.js";
import type { BackupBaseRead } from "./plan-files.js";

export const BACKUP_PLAN_SETTINGS_KEY = "backups";

export interface PlanDoorDeps {
  readBase(): Promise<BackupBaseRead>;
  readStored(): Promise<unknown>;
  writeStored(plan: BackupPlan): Promise<void>;
  writeHostPlan(plan: BackupPlan): Promise<void>;
  now(): Date;
}

export interface PlanView {
  plan: BackupPlan;
  /** `default`: nothing saved yet, this is what the host does by default. */
  source: "saved" | "default";
  /**
   * null when the backup loop has not said where its off-site copies go (a
   * fresh pod, or base.json unreadable): the places are then unknown, never
   * "none" (finding cfb51850).
   */
  base: BackupBase | null;
  /** false with `base: null`: the page says the places are not known yet. */
  placesKnown: boolean;
}

/** A refusal the page turns into words by its code. */
export class PlanRefusal extends Error {
  constructor(
    readonly code:
      | PlanProblem
      | "base_unreadable"
      | "confirm_required"
      | "reauth_required"
      | "host_write_failed"
      | "store_write_failed",
    readonly moves: WeakeningMove[] = [],
    /** With `confirm_required`: the confirmed ask will need a sign-in. */
    readonly reauth = false
  ) {
    super(code);
    this.name = "PlanRefusal";
  }
}

async function baseOf(deps: PlanDoorDeps): Promise<BackupBase | null> {
  const r = await deps.readBase();
  if (r.read === "unreadable") throw new PlanRefusal("base_unreadable");
  return r.read === "ok" ? r.base : null;
}

/** Places the host now reports, for a scope saved while they were unknown. */
function resolveUnknown(plan: BackupPlan, base: BackupBase | null): BackupPlan {
  if (!base) return plan;
  const all = base.destinations.map((d) => d.id);
  return {
    ...plan,
    database: {
      ...plan.database,
      destinations: plan.database.destinations ?? all,
    },
    files: { ...plan.files, destinations: plan.files.destinations ?? all },
  };
}

export async function readPlan(deps: PlanDoorDeps): Promise<PlanView> {
  const base = await baseOf(deps);
  const stored = parseBackupPlan(await deps.readStored());
  const placesKnown = base !== null;
  return stored
    ? { plan: resolveUnknown(stored, base), source: "saved", base, placesKnown }
    : {
        plan: defaultBackupPlan(base),
        source: "default",
        base,
        placesKnown,
      };
}

export async function savePlan(
  next: BackupPlan,
  confirmed: boolean,
  session: (KratosSessionLike & DeviceSessionLike) | null | undefined,
  deps: PlanDoorDeps
): Promise<PlanView & { moves: WeakeningMove[] }> {
  const current = await readPlan(deps);
  // Places unknown (finding cfb51850): the save keeps the current places,
  // whatever it was sent; no weakening move is ever built on an unknown.
  if (!current.placesKnown)
    next = {
      ...next,
      database: {
        ...next.database,
        destinations: current.plan.database.destinations,
      },
      files: { ...next.files, destinations: current.plan.files.destinations },
    };
  const problem = checkBackupPlan(next, current.base);
  if (problem) throw new PlanRefusal(problem);
  const moves = weakeningMoves(current.plan, next);
  // The recovery kit's rule (decision D2): a weakening move needs a sign-in
  // from the last 15 minutes. No session (a key) is never privileged.
  const privileged = !!session && sessionMarks(session, deps.now()).privileged;
  if (moves.length > 0 && !confirmed)
    throw new PlanRefusal("confirm_required", moves, !privileged);
  if (moves.length > 0 && !privileged)
    throw new PlanRefusal("reauth_required", moves, true);
  try {
    await deps.writeHostPlan(next);
  } catch {
    throw new PlanRefusal("host_write_failed");
  }
  try {
    await deps.writeStored(next);
  } catch {
    await deps.writeHostPlan(current.plan).catch(() => undefined);
    throw new PlanRefusal("store_write_failed");
  }
  return {
    plan: next,
    source: "saved",
    base: current.base,
    placesKnown: current.placesKnown,
    moves,
  };
}
