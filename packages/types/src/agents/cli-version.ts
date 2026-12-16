/**
 * The Synap CLI a computer runs (`synap waker`, `synap worker`): the oldest
 * version the pod lets start work, and where an update of it stands (plan
 * d8d386c6 §2, decision proposal 46730960).
 *
 * ONE minimum, {@link CLI_MIN_VERSION}, bumped by the backend change that
 * starts depending on a CLI behaviour, never above a released CLI (a
 * tripwire holds it at or below npm's `latest` `@synap-core/cli`). A pod
 * may only RAISE it for an emergency (`SYNAP_MIN_CLI_VERSION`, read by the
 * pod's `cliMinimumVersion`).
 *
 * Three readers, one rule: the wake rule (`cli_outdated` in
 * `AGENT_WAKE_REFUSALS`), the computer's poll and the run claim (HTTP 426
 * `{ code: "cli_outdated", minimum, current }`), and the computer page
 * ("Update needed").
 *
 * Pure: no database, no Node API.
 */

/**
 * The oldest CLI that may start work: 1.13.3, the newest stable released
 * (npm `latest`, 16 Dec 2026). It updates itself when the pod answers
 * `cli_outdated` (synap-cli#153; older ones just fail), never runs with the
 * person's GitHub login (#171), starts a run in the role it was handed
 * (#172) and fills the `{cwd}` wake placeholder (#173). Raised only once the
 * version is npm `latest`, never before.
 *
 * Written as a PRERELEASE floor, `<release>-next.<YYYYMMDD>`, so a computer
 * that follows npm `next` is not refused for being ahead: a `next` build is
 * `<release>-next.<YYYYMMDD>.<sha7>` (synap-cli `scripts/release-version.mjs`)
 * and sorts BELOW its release, so a bare "1.13.3" would refuse
 * 1.13.3-next.20261216.7cf23fc, the build that carries all four changes. The
 * date is the day the last of them merged on synap-cli main: every `next`
 * build of that day or later passes, every older one is refused, the
 * release and everything after it pass. Semver cannot order two builds of
 * one day (the sha is not an order), so a build of that same day from
 * before the last merge also passes.
 */
export const CLI_MIN_VERSION = "1.13.3-next.20261216";

/** The refusal code a computer below the minimum is answered (HTTP 426). */
export const CLI_OUTDATED = "cli_outdated" as const;

interface ParsedVersion {
  core: [number, number, number];
  pre: string[];
}

const VERSION =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseVersion(v: string | null | undefined): ParsedVersion | null {
  const m = typeof v === "string" ? VERSION.exec(v.trim()) : null;
  if (!m) return null;
  return {
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ? m[4].split(".") : [],
  };
}

function comparePre(a: string[], b: string[]): number {
  // A release is above any of its prereleases (1.13.1-beta.2 < 1.13.1).
  if (a.length === 0 || b.length === 0) return Math.sign(b.length - a.length);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const an = /^\d+$/.test(a[i]!);
    const bn = /^\d+$/.test(b[i]!);
    if (an && bn) {
      const d = Number(a[i]) - Number(b[i]);
      if (d !== 0) return Math.sign(d);
    } else if (an !== bn) {
      return an ? -1 : 1;
    } else if (a[i] !== b[i]) {
      return a[i]! < b[i]! ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Semantic-version order of two CLI versions: negative, 0 or positive; `null`
 * when either is not a version (build metadata is ignored, a prerelease is
 * below its release).
 */
export function compareCliVersions(
  a: string | null | undefined,
  b: string | null | undefined
): number | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    const d = pa.core[i]! - pb.core[i]!;
    if (d !== 0) return Math.sign(d);
  }
  return comparePre(pa.pre, pb.pre);
}

/**
 * Is a computer's CLI below `minimum`? Only a version that reads as one and
 * sorts below. An unknown version (none said, or not a version) is NOT
 * below: the doors refuse only what they can read (`cliOutdatedRefusal`
 * lets a runner that says no version through, wire contract of plan
 * d8d386c6), and the wake rule and the computer page read this same rule so
 * they never say "out of date" about a computer the door lets work.
 */
export function cliVersionBelow(
  version: string | null | undefined,
  minimum: string
): boolean {
  const order = compareCliVersions(version, minimum);
  return order !== null && order < 0;
}

/**
 * The minimum a pod enforces: `base` raised by `override` when it is a
 * higher version. Lower, equal, or not a version: `base` (raise-only).
 */
export function raiseCliMinimum(
  base: string,
  override: string | null | undefined
): string {
  const order = compareCliVersions(override, base);
  return order !== null && order > 0 ? override!.trim() : base;
}

/**
 * "Update automatically", read off a computer's `agentMetadata.autoUpdate`:
 * on only when set `true` (absent = off: a computer connected before the
 * switch existed waits for its person; the setup flow turns it on).
 */
export function computerAutoUpdateOf(meta: unknown): boolean {
  return (
    !!meta &&
    typeof meta === "object" &&
    (meta as { autoUpdate?: unknown }).autoUpdate === true
  );
}

// ─── Where an update of a computer's CLI stands ─────────────────────────────

/**
 * needed       — below the minimum, no update asked lately;
 * updating     — an update was asked (`cli_update`): it waits for the
 *                computer's running work ({@link CLI_UPDATE_WAIT_MS} at most,
 *                counted from when its runner took it, else from when it was
 *                asked), or it finished less than {@link CLI_UPDATE_TAKES_MS}
 *                ago;
 * did_not_take — the update failed, or the computer still runs an old
 *                version past those windows.
 */
export const CLI_UPDATE_STATES = [
  "needed",
  "updating",
  "did_not_take",
] as const;
export type CliUpdateState = (typeof CLI_UPDATE_STATES)[number];

/**
 * The longest an update waits for the work running on the computer before
 * it installs (wire contract of plan d8d386c6: "Update now caps at 30 min").
 */
export const CLI_UPDATE_WAIT_MS = 30 * 60_000;

/** How long an installed update has to show up in the computer's next polls. */
export const CLI_UPDATE_TAKES_MS = 10 * 60_000;

/**
 * How long an update asked counts for this computer: an older one (a
 * minimum raised weeks later) says nothing about the update needed now.
 */
export const CLI_UPDATE_COUNTS_MS = 24 * 60 * 60_000;

/** The newest `cli_update` job of a computer, as its state reads it. */
interface CliUpdateJobLike {
  status: string;
  queuedAt: Date | string;
  /** When the computer's runner took it; null/absent while nobody has. */
  leasedAt?: Date | string | null;
  /** When it ended; null/absent while it is open. */
  finishedAt?: Date | string | null;
}

const OPEN_JOB = new Set(["queued", "leased", "running"]);

/**
 * Where an update of a computer's CLI stands, from the version its waker
 * last said, the minimum and its newest `cli_update` job. `null` = nothing
 * to update (at or above the minimum).
 */
export function cliUpdateStateOf(p: {
  version: string | null | undefined;
  minimum: string;
  lastJob: CliUpdateJobLike | null | undefined;
  now: Date;
}): CliUpdateState | null {
  if (!cliVersionBelow(p.version, p.minimum)) return null;
  const job = p.lastJob;
  const now = p.now.getTime();
  const queuedAt = job ? new Date(job.queuedAt).getTime() : NaN;
  if (!job || Number.isNaN(queuedAt) || now - queuedAt > CLI_UPDATE_COUNTS_MS)
    return "needed";
  if (OPEN_JOB.has(job.status)) {
    // The wait cap runs from when the runner took it (it waits there for
    // the running work), never from the click: an update queued while the
    // computer slept and taken late is updating for its whole window.
    const leasedAt = job.leasedAt ? new Date(job.leasedAt).getTime() : NaN;
    const from = Number.isNaN(leasedAt) ? queuedAt : leasedAt;
    return now - from < CLI_UPDATE_WAIT_MS + CLI_UPDATE_TAKES_MS
      ? "updating"
      : "did_not_take";
  }
  if (job.status !== "done") return "did_not_take";
  const endedAt = job.finishedAt ? new Date(job.finishedAt).getTime() : NaN;
  const since = now - (Number.isNaN(endedAt) ? queuedAt : endedAt);
  return since < CLI_UPDATE_TAKES_MS ? "updating" : "did_not_take";
}
