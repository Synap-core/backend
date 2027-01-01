import { execFileSync } from "child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { join, relative } from "path";
import { MINUTE_MS, SECOND_MS } from "@synap-core/types/time";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

/**
 * The shared half of the "only goes DOWN" ratchets (`pglite-ddl-ratchet`,
 * `call-site-ratchet`; `old-emit-ratchet` takes its disk walk only): the ceiling is MAIN, read from git, never from a file
 * the PR can edit.
 *
 * A ratchet supplies a `Matcher` (which paths it counts, which fixed strings
 * a counted file must contain, how one stripped source is counted); this file
 * does the walk (disk and git), the merge base with origin/main, the rename
 * map, and the ceiling comparison.
 *
 * Non-vacuity that a burn-down cannot break: a `Scan` also carries `visited`,
 * the number of files the path rule accepted (matched or not), so a broken
 * walk fails on that count while a matcher that finds nothing any more (the
 * debt paid in full) still passes. The matcher itself is proved on a
 * synthetic source in each ratchet's own test.
 *
 * The merge base:
 *   - a clone that is not shallow first refreshes origin/main (best effort:
 *     offline, the ref it has is used), so a stale origin/main cannot hand
 *     out an old ceiling;
 *   - in CI's shallow clone with no merge base, main's tip is fetched and the
 *     history deepened step by step until a merge base exists; at the cap it
 *     FAILS saying so (it never falls back to main's tip, which would be a
 *     ceiling the PR may not have been cut from);
 *   - the whole resolve (refresh, deepen, merge base) runs under one `mkdir`
 *     lock in the git dir, and its answer is cached there for 10 minutes by
 *     HEAD's sha: two ratchets (or workers) in one run never race for git's
 *     `shallow.lock`, and the second reads the first's answer. Each fetch
 *     retries a transient failure (a lock, the network), never prompts, and
 *     reports git's own stderr when it fails;
 *   - a file renamed since the merge base (`git diff -M`) inherits its old
 *     path's ceiling, so a `git mv` is not a new file.
 */

export type Counts = Map<string, Record<string, number>>;
export interface Scan {
  counts: Counts;
  /** Files the path rule accepted, matched or not. */
  visited: number;
}
export interface Matcher {
  /** A repo-relative path the scan counts. */
  scannedPath(path: string): boolean;
  /** One stripped source: each form's count. */
  countForms(code: string): Record<string, number>;
  /**
   * What every counted form contains, per LINE (`git grep` keeps the other
   * files): fixed strings, or POSIX extended patterns with `regex`. A form
   * split across lines is counted on disk but never by the git side, which
   * can only make a PR's count higher than main's, never hide one.
   */
  prefilter: readonly string[];
  regex?: boolean;
  ignoreCase?: boolean;
}
export type Git = (
  args: string[],
  input?: string,
  timeoutMs?: number
) => Buffer;

export const total = (forms: Record<string, number>) =>
  Object.values(forms).reduce((a, b) => a + b, 0);

export const skippedDir = (name: string) =>
  name.startsWith(".") || name === "node_modules" || name === "dist";

export const gitIn =
  (cwd: string): Git =>
  (args, input, timeoutMs = 2 * MINUTE_MS) =>
    execFileSync("git", args, {
      cwd,
      input,
      // Never prompt, never block on a credential or a host key.
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
      },
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      timeout: timeoutMs,
      maxBuffer: 512 * 1024 * 1024,
    });

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (skippedDir(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
}

function addFile(counts: Counts, m: Matcher, path: string, source: string) {
  const forms = m.countForms(stripComments(source, "ts"));
  if (total(forms) > 0) counts.set(path, forms);
}

/** This checkout, from disk. */
export function scanDisk(repo: string, m: Matcher): Scan {
  const files: string[] = [];
  for (const top of ["apps", "packages"]) {
    if (existsSync(join(repo, top))) walk(join(repo, top), files);
  }
  const counts: Counts = new Map();
  let visited = 0;
  for (const file of files) {
    const rel = relative(repo, file).split("\\").join("/");
    if (!m.scannedPath(rel)) continue;
    visited++;
    addFile(counts, m, rel, readFileSync(file, "utf8"));
  }
  return { counts, visited };
}

/** The same scan over the tree of commit `ref`, read from git. */
export function scanCommit(git: Git, ref: string, m: Matcher): Scan {
  const visited = git([
    "ls-tree",
    "-r",
    "--name-only",
    "-z",
    ref,
    "--",
    "apps",
    "packages",
  ])
    .toString("utf8")
    .split("\0")
    .filter((p) => p !== "" && m.scannedPath(p)).length;
  const counts: Counts = new Map();
  let listed: string;
  try {
    listed = git([
      "grep",
      "-l",
      ...(m.ignoreCase ? ["-i"] : []),
      m.regex ? "-E" : "-F",
      ...m.prefilter.flatMap((p) => ["-e", p]),
      ref,
      "--",
      "apps",
      "packages",
    ]).toString("utf8");
  } catch (e) {
    // Exit 1 = no file matched; anything else is a real failure.
    if ((e as { status?: number }).status === 1) return { counts, visited };
    throw e;
  }
  const paths = listed
    .split("\n")
    .filter((l) => l.startsWith(`${ref}:`))
    .map((l) => l.slice(ref.length + 1))
    .filter(m.scannedPath);
  if (paths.length === 0) return { counts, visited };
  // One `cat-file --batch` for every blob: `<sha> blob <size>\n<bytes>\n`.
  const out = git(
    ["cat-file", "--batch"],
    paths.map((p) => `${ref}:${p}\n`).join("")
  );
  let at = 0;
  for (const path of paths) {
    const nl = out.indexOf(0x0a, at);
    const head = out.subarray(at, nl).toString("utf8");
    const hit = /^[0-9a-f]+ blob (\d+)$/.exec(head);
    if (!hit) throw new Error(`git cat-file ${ref}:${path}: ${head}`);
    const size = Number(hit[1]);
    addFile(
      counts,
      m,
      path,
      out.subarray(nl + 1, nl + 1 + size).toString("utf8")
    );
    at = nl + 1 + size + 1;
  }
  return { counts, visited };
}

export const perFile = (counts: Counts) =>
  new Map([...counts.entries()].map(([file, forms]) => [file, total(forms)]));

const sum = (m: ReadonlyMap<string, number>) =>
  [...m.values()].reduce((a, b) => a + b, 0);

/** Why `current` rises above `ceiling` (per file, and the total), or []. */
export function aboveCeiling(
  current: ReadonlyMap<string, number>,
  ceiling: ReadonlyMap<string, number>,
  noun: string
): string[] {
  const out: string[] = [];
  for (const [file, n] of current) {
    const may = ceiling.get(file) ?? 0;
    if (n > may) out.push(`${file}: ${n} ${noun}, main has ${may}`);
  }
  if (sum(current) > sum(ceiling)) {
    out.push(`total ${sum(current)}, main has ${sum(ceiling)}`);
  }
  return out;
}

/** The files that went down from the ceiling (informative, never a failure). */
export function belowCeiling(
  current: ReadonlyMap<string, number>,
  ceiling: ReadonlyMap<string, number>
): string[] {
  const out: string[] = [];
  for (const [file, may] of ceiling) {
    const n = current.get(file) ?? 0;
    if (n < may) out.push(`${file}: ${may} on main -> ${n}`);
  }
  return out;
}

/** The ceiling with each renamed file under its new path (`old -> new`). */
export function remapCeiling(
  ceiling: ReadonlyMap<string, number>,
  renames: ReadonlyMap<string, string>
): Map<string, number> {
  const out = new Map<string, number>();
  for (const [file, n] of ceiling) {
    const to = renames.get(file) ?? file;
    out.set(to, (out.get(to) ?? 0) + n);
  }
  return out;
}

/** `git diff -M --name-status -z` output: renamed `old -> new` paths. */
export function parseRenames(nameStatusZ: string): Map<string, string> {
  const out = new Map<string, string>();
  const t = nameStatusZ.split("\0");
  for (let i = 0; i < t.length;) {
    const status = t[i++]!;
    if (status === "") continue;
    if (status[0] === "R" || status[0] === "C") {
      const from = t[i++]!;
      const to = t[i++]!;
      if (status[0] === "R") out.set(from, to);
    } else i++;
  }
  return out;
}

/** CI must read main's tree; only a local run without origin/main skips. */
export function whenBaseUnreadable(env: NodeJS.ProcessEnv): "fail" | "skip" {
  return env.CI && env.CI !== "false" ? "fail" : "skip";
}

/** Commits to deepen by, in turn, until HEAD and origin/main meet. */
export const DEEPEN_STEPS = [50, 200, 800, 3200];

export const LOCK_WAIT_MS = 2 * MINUTE_MS;
export const LOCK_STALE_MS = 5 * MINUTE_MS;
export const CACHE_TTL_MS = 10 * MINUTE_MS;
const RENAME_LIMIT = 20_000;

export const sleepSync = (ms: number) =>
  void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const errText = (e: unknown): string => {
  const x = e as { stderr?: Buffer | string; message?: string };
  const text = (x.stderr ? x.stderr.toString() : "").trim();
  return (text || String(x.message ?? e)).replace(/\s+/g, " ").slice(0, 300);
};

/** A lock held by another git, or the network: worth one more try. */
const TRANSIENT =
  /\.lock|Unable to create|File exists|Could not resolve|Connection (?:reset|refused|timed out)|timed out|ETIMEDOUT|early EOF|RPC failed|unable to access|Temporary failure|\b50[234]\b/i;

type Ran = { ok: true } | { ok: false; err: string };

/** Runs git; a transient failure (a lock, the network) is retried with backoff. */
export function run(
  git: Git,
  args: string[],
  timeoutMs?: number,
  attempts = 3,
  pause: (ms: number) => void = sleepSync
): Ran {
  let err = "";
  for (let i = 0; i < attempts; i++) {
    try {
      git(args, undefined, timeoutMs);
      return { ok: true };
    } catch (e) {
      err = errText(e);
      if (!TRANSIENT.test(err) || i === attempts - 1) break;
      pause(500 * 2 ** i);
    }
  }
  return { ok: false, err };
}

/**
 * Runs `fn` while holding an atomic cross-process lock (`mkdir`): two vitest
 * workers resolving the base in one clone would otherwise race for git's own
 * `shallow.lock`. Waits with backoff, breaks a lock older than `staleMs`,
 * always releases.
 */
export function withLock<T>(
  lockDir: string,
  fn: () => T,
  o: { waitMs?: number; staleMs?: number } = {}
): T {
  const waitMs = o.waitMs ?? LOCK_WAIT_MS;
  const staleMs = o.staleMs ?? LOCK_STALE_MS;
  const start = Date.now();
  let pause = 50;
  for (;;) {
    try {
      mkdirSync(lockDir);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > staleMs) {
          rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue; // released between the mkdir and the stat
      }
      if (Date.now() - start > waitMs) {
        throw new Error(`waited ${waitMs}ms for the lock ${lockDir}`);
      }
      sleepSync(pause);
      pause = Math.min(pause * 2, SECOND_MS);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}

export interface Base {
  ref: string;
  scan: Scan;
  /** Paths renamed since the base: old -> new. */
  renames: Map<string, string>;
}

export interface BaseOptions {
  env?: NodeJS.ProcessEnv;
  remote?: string;
  branch?: string;
  deepenSteps?: readonly number[];
  lock?: { waitMs?: number; staleMs?: number };
  /** Tries per git call (default 3). A test sets 1 to see a lock, not hide it. */
  attempts?: number;
  /** Test seam: the retry pause. */
  pause?: (ms: number) => void;
}

interface Resolve {
  remote: string;
  branch: string;
  ci: boolean;
  steps: readonly number[];
  pause: (ms: number) => void;
  attempts: number;
}

/** The merge base of HEAD and the remote's main, fetched and deepened as needed. */
function resolveRef(git: Git, o: Resolve): string | { error: string } {
  const tracking = `${o.remote}/${o.branch}`;
  const refspec = `+${o.branch}:refs/remotes/${tracking}`;
  const text = (args: string[]) => git(args).toString("utf8").trim();
  const mergeBase = (): string | { error: string } => {
    try {
      return text(["merge-base", "HEAD", tracking]);
    } catch (e) {
      return { error: errText(e) };
    }
  };
  const fetchMain = (extra: string[], ms: number) =>
    run(
      git,
      ["fetch", "-q", "--no-tags", ...extra, o.remote, refspec],
      ms,
      o.attempts,
      o.pause
    );
  const stale = (why: string) =>
    console.warn(
      `ratchet-base: could not refresh ${tracking} (${why}); the ceiling it gives may be stale`
    );

  let shallow = false;
  try {
    shallow = text(["rev-parse", "--is-shallow-repository"]) === "true";
  } catch {
    // an old git: treat as a full clone
  }

  if (!shallow) {
    // Refresh, so a stale tracking ref is never the ceiling. Offline: say so.
    const r = fetchMain([], MINUTE_MS);
    if (!r.ok) stale(r.err);
    const found = mergeBase();
    return typeof found === "string"
      ? found
      : { error: `no merge base with ${tracking}: ${found.error}` };
  }

  // A shallow clone: main's tip, then deepen until HEAD and main meet.
  const fresh = fetchMain(["--depth=1"], 2 * MINUTE_MS);
  if (!fresh.ok) {
    if (o.ci) return { error: `cannot fetch ${tracking}: ${fresh.err}` };
    stale(fresh.err);
  }
  const head = text(["rev-parse", "HEAD"]);
  const commitsOf = (ref: string) => Number(text(["rev-list", "--count", ref]));
  let found = mergeBase();
  let headErr = "";
  let deepened = 0;
  for (const n of o.steps) {
    if (typeof found === "string") break;
    const deepen = ["fetch", "-q", "--no-tags", `--deepen=${n}`, o.remote];
    // Main and HEAD each deepen on their own: a boundary only moves when its
    // own commit is named, and one refused fetch must not stop the other.
    const m = fetchMain([`--deepen=${n}`], 5 * MINUTE_MS);
    if (!m.ok) {
      return { error: `cannot deepen ${tracking} by ${n} commits: ${m.err}` };
    }
    const known = commitsOf(head);
    let h = run(git, [...deepen, head], 5 * MINUTE_MS, o.attempts, o.pause);
    found = mergeBase();
    if (h.ok && typeof found !== "string" && commitsOf(head) === known) {
      // A pull request's merge commit that GitHub replaced while the run
      // waited (main moved) is named by no ref: GitHub still serves it, but
      // answers `--deepen` with nothing, and no error. `--depth` it honours;
      // counted from what is known, it never cuts history already here.
      h = run(
        git,
        ["fetch", "-q", "--no-tags", `--depth=${known + n}`, o.remote, head],
        5 * MINUTE_MS,
        o.attempts,
        o.pause
      );
    }
    if (!h.ok) headErr = h.err;
    deepened += n;
    found = mergeBase();
  }
  if (typeof found === "string") return found;
  return {
    error:
      `no merge base with ${tracking} after deepening by ${deepened} commits (cap reached)` +
      (headErr
        ? `; deepening HEAD ${head.slice(0, 10)} failed: ${headErr}`
        : "") +
      `: ${found.error}`,
  };
}

/**
 * The merge base with origin/main, present in this clone. THE ONE DOOR to
 * main for a tripwire: it fetches under the shared lock, so a tripwire that
 * fetched on its own would lose git's `shallow.lock` race against it.
 */
export function resolveBase(
  git: Git,
  opts: BaseOptions = {}
): { ref: string } | { error: string } {
  const env = opts.env ?? process.env;
  const remote = opts.remote ?? "origin";
  const branch = opts.branch ?? "main";
  const tracking = `${remote}/${branch}`;
  const pause = opts.pause ?? sleepSync;
  const o: Resolve = {
    remote,
    branch,
    ci: whenBaseUnreadable(env) === "fail",
    steps: opts.deepenSteps ?? DEEPEN_STEPS,
    pause,
    attempts: opts.attempts ?? 3,
  };
  const has = (spec: string) =>
    run(git, ["cat-file", "-e", spec], undefined, 1).ok;

  let dir: string | null = null;
  try {
    dir = git(["rev-parse", "--path-format=absolute", "--git-common-dir"])
      .toString("utf8")
      .trim();
  } catch {
    // no common dir to lock in: resolve unlocked
  }
  let head = "";
  try {
    head = git(["rev-parse", "HEAD"]).toString("utf8").trim();
  } catch (e) {
    return { error: `no HEAD: ${errText(e)}` };
  }

  // One resolve at a time per clone, and its answer shared: the second
  // ratchet of a run (or another worker) reuses it without fetching.
  const cachePath = dir ? join(dir, "ratchet-base.cache.json") : null;
  const resolve = (): string | { error: string } => {
    if (cachePath && existsSync(cachePath)) {
      try {
        const c = JSON.parse(readFileSync(cachePath, "utf8")) as {
          head: string;
          tracking: string;
          ref: string;
          at: number;
        };
        if (
          c.head === head &&
          c.tracking === tracking &&
          Date.now() - c.at < CACHE_TTL_MS &&
          has(`${c.ref}^{tree}`)
        ) {
          return c.ref;
        }
      } catch {
        // unreadable cache: resolve again
      }
    }
    const r = resolveRef(git, o);
    if (typeof r !== "string") return r;
    // A shallow clone can name a commit it does not hold: fetch it once. It
    // writes `.git/shallow` too, so it stays under the lock.
    if (!has(`${r}^{tree}`)) {
      const f = run(
        git,
        ["fetch", "-q", "--no-tags", "--depth=1", remote, r],
        undefined,
        o.attempts,
        pause
      );
      if (!f.ok) return { error: `cannot fetch ${r}: ${f.err}` };
      if (!has(`${r}^{tree}`)) {
        return { error: `${r} is not in this clone, even after fetching it` };
      }
    }
    if (cachePath) {
      try {
        writeFileSync(
          cachePath,
          JSON.stringify({ head, tracking, ref: r, at: Date.now() })
        );
      } catch {
        // a read-only git dir: no cache, still correct
      }
    }
    return r;
  };
  let found: string | { error: string };
  try {
    found = dir
      ? withLock(join(dir, "ratchet-base.lock"), resolve, opts.lock)
      : resolve();
  } catch (e) {
    return { error: `ratchet base: ${errText(e)}` };
  }
  return typeof found === "string" ? { ref: found } : found;
}

/** Main's tree at the merge base with origin/main (see the header). */
export function readBase(
  git: Git,
  m: Matcher,
  opts: BaseOptions = {}
): Base | { error: string } {
  const base = resolveBase(git, opts);
  if ("error" in base) return base;
  const { ref } = base;

  try {
    const renames = parseRenames(
      git([
        "-c",
        `diff.renameLimit=${RENAME_LIMIT}`,
        "diff",
        "-M",
        "--name-status",
        "-z",
        ref,
        "--",
        "apps",
        "packages",
      ]).toString("utf8")
    );
    return { ref, scan: scanCommit(git, ref, m), renames };
  } catch (scanError) {
    return { error: `cannot scan ${ref}: ${errText(scanError)}` };
  }
}
