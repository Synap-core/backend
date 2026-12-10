/**
 * The two files the backend and the backup loop share in
 * `state/backup-plan/` (a nested rw mount on the backend, like `state/kit`
 * and `state/clean`; the backup container sees it through its `./state`
 * mount):
 *   - `base.json`, written by the loop every cycle: the off-host places the
 *     host has (`.env`), never a secret;
 *   - `plan.json`, written here on every save: what the loop follows. A
 *     backup must run when the backend is down, so the loop reads a file, never
 *     the backend (design 427051bd §1.3).
 *
 * An absent base and an unreadable one are different facts: the page says
 * "this server has not reported yet" for the first and fails the read for
 * the second.
 */
import { mkdir, readFile, rename, writeFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import {
  parseBackupBase,
  renderHostPlan,
  type BackupBase,
  type BackupPlan,
  type HostRepository,
} from "./plan.js";

export const BACKUP_PLAN_DIR =
  process.env.SYNAP_BACKUP_PLAN_DIR || "/opt/synap/deploy/state/backup-plan";

export type BackupBaseRead =
  | { read: "ok"; base: BackupBase }
  | { read: "absent" }
  | { read: "unreadable"; detail: string };

function errorCode(err: unknown): string | null {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === "string" ? c : null;
}

export async function readBackupBase(
  dir: string = BACKUP_PLAN_DIR,
  read: (p: string) => Promise<string> = (p) => readFile(p, "utf8")
): Promise<BackupBaseRead> {
  let text: string;
  try {
    text = await read(join(dir, "base.json"));
  } catch (err) {
    if (errorCode(err) === "ENOENT") return { read: "absent" };
    return { read: "unreadable", detail: errorCode(err) ?? "read failed" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { read: "unreadable", detail: "not JSON" };
  }
  const base = parseBackupBase(raw);
  return base
    ? { read: "ok", base }
    : { read: "unreadable", detail: "not a version-1 base" };
}

export interface PlanFileFs {
  mkdir(p: string): Promise<void>;
  write(p: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(p: string): Promise<void>;
}

const nodeFs: PlanFileFs = {
  mkdir: async (p) => {
    await mkdir(p, { recursive: true, mode: 0o755 });
  },
  write: (p, text) => writeFile(p, text, { mode: 0o600 }),
  rename: (from, to) => rename(from, to),
  unlink: (p) => unlink(p),
};

/**
 * Writes `plan.json` (tmp + rename, 0600). Throws on failure: the caller
 * saves the plan only after the host file is in place, so a save that could
 * not reach the host says so and changes nothing.
 */
export async function writeHostPlan(
  plan: BackupPlan,
  opts: {
    dir?: string;
    fs?: PlanFileFs;
    now?: Date;
    /** The added destinations, credentials resolved (W2b). */
    repositories?: Omit<HostRepository, "files">[];
  } = {}
): Promise<void> {
  const body = renderHostPlan(plan, opts.now ?? new Date(), opts.repositories);
  await writeFileAtomic("plan.json", `${JSON.stringify(body)}\n`, opts);
}

/** tmp + rename in the backend's own dir, 0600; throws on failure. */
async function writeFileAtomic(
  name: string,
  text: string,
  opts: { dir?: string; fs?: PlanFileFs }
): Promise<void> {
  const dir = opts.dir ?? BACKUP_PLAN_DIR;
  const fs = opts.fs ?? nodeFs;
  const path = join(dir, name);
  const tmp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    await fs.mkdir(dir);
    await fs.write(tmp, text);
    await fs.rename(tmp, path);
  } catch (err) {
    await fs.unlink(tmp).catch(() => undefined);
    throw err;
  }
}

/**
 * "Make the first copy" (W2b): a request the backup loop takes within 30 s
 * (it looks for `run-now.json` while it waits for its next cycle), then
 * removes. Throws on failure, so the page never says a copy is running when
 * the request could not be written.
 */
export async function writeRunNow(
  request: { id: string; requestedBy: string; requestedAt: string },
  opts: { dir?: string; fs?: PlanFileFs } = {}
): Promise<void> {
  await writeFileAtomic("run-now.json", `${JSON.stringify(request)}\n`, opts);
}

/** One destination's last push, as the backup loop wrote it (results.json). */
export interface DestinationResult {
  at: string;
  status: "ok" | "failed";
  snapshot: string | null;
  detail: string | null;
}

export type DestinationResultsRead =
  | { read: "ok"; results: Record<string, DestinationResult> }
  | { read: "absent" }
  | { read: "unreadable"; detail: string };

/**
 * `results.json`, written by the root backup loop (mktemp in its own dir,
 * renamed into place, like base.json): each added destination's last push.
 * Absent (no push yet) and unreadable are different facts.
 */
export async function readDestinationResults(
  dir: string = BACKUP_PLAN_DIR,
  read: (p: string) => Promise<string> = (p) => readFile(p, "utf8")
): Promise<DestinationResultsRead> {
  let raw: unknown;
  try {
    raw = JSON.parse(await read(join(dir, "results.json")));
  } catch (err) {
    if (errorCode(err) === "ENOENT") return { read: "absent" };
    return { read: "unreadable", detail: errorCode(err) ?? "not JSON" };
  }
  const o = raw as { version?: unknown; destinations?: unknown } | null;
  if (
    !o ||
    o.version !== 1 ||
    !o.destinations ||
    typeof o.destinations !== "object"
  )
    return { read: "unreadable", detail: "not a version-1 result" };
  const results: Record<string, DestinationResult> = {};
  for (const [id, v] of Object.entries(
    o.destinations as Record<string, unknown>
  )) {
    const r = v as Record<string, unknown> | null;
    if (
      !r ||
      typeof r.at !== "string" ||
      (r.status !== "ok" && r.status !== "failed")
    )
      continue;
    results[id] = {
      at: r.at,
      status: r.status,
      snapshot: typeof r.snapshot === "string" ? r.snapshot : null,
      detail: typeof r.detail === "string" ? r.detail.slice(0, 500) : null,
    };
  }
  return { read: "ok", results };
}
