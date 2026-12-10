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
  parseAddedDestinations,
  parseBackupPlan,
  weakeningMoves,
  type BackupAddedDestination,
  type BackupAddedDestinationView,
  type BackupBase,
  type BackupPlan,
  type PlanProblem,
  type WeakeningMove,
} from "./plan.js";
import type {
  BackupBaseRead,
  DestinationResult,
  DestinationResultsRead,
} from "./plan-files.js";
import {
  repositoryOf,
  resticEnvOf,
  type DestinationInput,
} from "./destination-test.js";

export const BACKUP_PLAN_SETTINGS_KEY = "backups";
/** The added destinations (W2b), beside the plan, never inside it. */
export const BACKUP_DESTINATIONS_SETTINGS_KEY = "backupDestinations";

export interface PlanDoorDeps {
  readBase(): Promise<BackupBaseRead>;
  readStored(): Promise<unknown>;
  writeStored(plan: BackupPlan): Promise<void>;
  /** Renders plan.json, the added destinations' credentials resolved. */
  writeHostPlan(
    plan: BackupPlan,
    added: BackupAddedDestination[]
  ): Promise<void>;
  readAdded(): Promise<unknown>;
  writeAdded(list: BackupAddedDestination[]): Promise<void>;
  /** Keeps a credential in the pod's secrets vault; answers its `vault://` ref. */
  storeCredential(input: {
    name: string;
    value: string;
    userId: string;
  }): Promise<string>;
  readResults(): Promise<DestinationResultsRead>;
  writeRunNow(request: {
    id: string;
    requestedBy: string;
    requestedAt: string;
  }): Promise<void>;
  newId(): string;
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
  /** The places a pod admin added (W2b), without their credential refs. */
  added: BackupAddedDestinationView[];
  /**
   * Each added destination's last push (`results.json`); `{}` before any,
   * null when the file could not be read (said, never "no copy yet").
   */
  results: Record<string, DestinationResult> | null;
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
      | "store_write_failed"
      | "credential_failed"
      | "run_request_failed",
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

const viewOf = (d: BackupAddedDestination): BackupAddedDestinationView => ({
  id: d.id,
  kind: d.kind,
  name: d.name,
  repository: d.repository,
  addedAt: d.addedAt,
});

async function addedOf(deps: PlanDoorDeps): Promise<BackupAddedDestination[]> {
  return parseAddedDestinations(await deps.readAdded());
}

async function resultsOf(
  deps: PlanDoorDeps
): Promise<Record<string, DestinationResult> | null> {
  const r = await deps.readResults();
  return r.read === "ok" ? r.results : r.read === "absent" ? {} : null;
}

/** The plan with the added destinations it may name (an unknown id is dropped). */
function withAdded(
  plan: BackupPlan,
  added: BackupAddedDestination[]
): BackupPlan {
  const ids = new Set(added.map((d) => d.id));
  return {
    ...plan,
    database: {
      ...plan.database,
      added: plan.database.added.filter((i) => ids.has(i)),
    },
    files: { ...plan.files, added: plan.files.added.filter((i) => ids.has(i)) },
  };
}

export async function readPlan(deps: PlanDoorDeps): Promise<PlanView> {
  const [base, raw, added, results] = await Promise.all([
    baseOf(deps),
    deps.readStored(),
    addedOf(deps),
    resultsOf(deps),
  ]);
  const stored = parseBackupPlan(raw);
  const placesKnown = base !== null;
  const common = {
    base,
    placesKnown,
    added: added.map(viewOf),
    results,
  };
  return stored
    ? {
        plan: withAdded(resolveUnknown(stored, base), added),
        source: "saved",
        ...common,
      }
    : {
        plan: defaultBackupPlan(
          base,
          added.map((d) => d.id)
        ),
        source: "default",
        ...common,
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
  const added = await addedOf(deps);
  const problem = checkBackupPlan(
    next,
    current.base,
    added.map((d) => d.id)
  );
  if (problem) throw new PlanRefusal(problem);
  const moves = weakeningMoves(current.plan, next);
  // The recovery kit's rule (decision D2): a weakening move needs a sign-in
  // from the last 15 minutes. No session (a key) is never privileged.
  const privileged = !!session && sessionMarks(session, deps.now()).privileged;
  if (moves.length > 0 && !confirmed)
    throw new PlanRefusal("confirm_required", moves, !privileged);
  if (moves.length > 0 && !privileged)
    throw new PlanRefusal("reauth_required", moves, true);
  await writeBoth(next, current.plan, added, deps);
  return { ...current, plan: next, source: "saved", moves };
}

/** Host file first, then the store; the previous plan back if the store fails. */
async function writeBoth(
  next: BackupPlan,
  previous: BackupPlan,
  added: BackupAddedDestination[],
  deps: PlanDoorDeps
): Promise<void> {
  try {
    await deps.writeHostPlan(next, added);
  } catch {
    throw new PlanRefusal("host_write_failed");
  }
  try {
    await deps.writeStored(next);
  } catch {
    await deps.writeHostPlan(previous, added).catch(() => undefined);
    throw new PlanRefusal("store_write_failed");
  }
}

/**
 * Backups › Add a destination (W2b): the credential goes to the vault, the
 * destination is kept beside the plan (`backupDestinations`), and every scope
 * that is on copies to it. A strengthening move: no confirm, no fresh
 * sign-in. The name is the one Backups and Settings then show.
 */
export async function addDestination(
  input: { name: string; destination: DestinationInput },
  userId: string,
  deps: PlanDoorDeps
): Promise<PlanView & { id: string }> {
  const current = await readPlan(deps);
  const added = await addedOf(deps);
  const id = deps.newId();
  let credentialRef: string;
  try {
    credentialRef = await deps.storeCredential({
      name: `Backups: ${input.name}`,
      value: JSON.stringify(resticEnvOf(input.destination)),
      userId,
    });
  } catch {
    throw new PlanRefusal("credential_failed");
  }
  const destination: BackupAddedDestination = {
    id,
    kind: input.destination.kind,
    name: input.name,
    repository: repositoryOf(input.destination),
    credentialRef,
    addedBy: userId,
    addedAt: deps.now().toISOString(),
  };
  const nextAdded = [...added, destination];
  const plan: BackupPlan = {
    ...current.plan,
    database: {
      ...current.plan.database,
      added: current.plan.database.enabled
        ? [...current.plan.database.added, id]
        : current.plan.database.added,
    },
    files: {
      ...current.plan.files,
      added: current.plan.files.enabled
        ? [...current.plan.files.added, id]
        : current.plan.files.added,
    },
  };
  // The destination is kept first: a plan naming an id the store does not
  // hold would drop it on the next read.
  try {
    await deps.writeAdded(nextAdded);
  } catch {
    throw new PlanRefusal("store_write_failed");
  }
  try {
    await writeBoth(plan, current.plan, nextAdded, deps);
  } catch (err) {
    await deps.writeAdded(added).catch(() => undefined);
    throw err;
  }
  return {
    ...current,
    plan,
    source: "saved",
    added: nextAdded.map(viewOf),
    id,
  };
}

/** "Make the first copy": the loop takes the request within 30 s. */
export async function requestCopyNow(
  userId: string,
  deps: PlanDoorDeps
): Promise<{ requestedAt: string }> {
  const requestedAt = deps.now().toISOString();
  try {
    await deps.writeRunNow({
      id: deps.newId(),
      requestedBy: userId,
      requestedAt,
    });
  } catch {
    throw new PlanRefusal("run_request_failed");
  }
  return { requestedAt };
}
