import { execFileSync } from "child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

/**
 * The shared half of the "only goes DOWN" ratchets (`old-emit-ratchet`,
 * `pglite-ddl-ratchet`): the ceiling is MAIN, read from git, never from a file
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
  /** Fixed strings every counted form contains (`git grep` keeps the rest). */
  prefilter: readonly string[];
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
  (args, input, timeoutMs = 120_000) =>
    execFileSync("git", args, {
      cwd,
      input,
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
      "-F",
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

const tryGit = (git: Git, args: string[], timeoutMs?: number): boolean => {
  try {
    git(args, undefined, timeoutMs);
    return true;
  } catch {
    return false;
  }
};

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
}

/** Main's tree at the merge base with origin/main (see the header). */
export function readBase(
  git: Git,
  m: Matcher,
  opts: BaseOptions = {}
): Base | { error: string } {
  const env = opts.env ?? process.env;
  const remote = opts.remote ?? "origin";
  const branch = opts.branch ?? "main";
  const tracking = `${remote}/${branch}`;
  const refspec = `+${branch}:refs/remotes/${tracking}`;
  const ci = whenBaseUnreadable(env) === "fail";
  const text = (args: string[]) => git(args).toString("utf8").trim();
  const shallow =
    tryGit(git, ["rev-parse", "--is-shallow-repository"]) &&
    text(["rev-parse", "--is-shallow-repository"]) === "true";

  // A full clone: refresh the tracking ref, so a stale one is never the
  // ceiling. Best effort (offline, the ref it has is used).
  if (!shallow) {
    tryGit(git, ["fetch", "-q", "--no-tags", remote, refspec], 60_000);
  }

  const mergeBase = (): string | { error: string } => {
    try {
      return text(["merge-base", "HEAD", tracking]);
    } catch (e) {
      return { error: String(e) };
    }
  };
  let found = mergeBase();
  if (typeof found !== "string") {
    if (!ci) {
      return { error: `no merge base with ${tracking}: ${found.error}` };
    }
    // CI: main's tip, then deepen until HEAD and main meet.
    if (
      !tryGit(
        git,
        ["fetch", "-q", "--no-tags", "--depth=1", remote, refspec],
        120_000
      )
    ) {
      return { error: `cannot fetch ${tracking}` };
    }
    const head = text(["rev-parse", "HEAD"]);
    const steps = opts.deepenSteps ?? DEEPEN_STEPS;
    let deepened = 0;
    for (const n of steps) {
      const deepen = ["fetch", "-q", "--no-tags", `--deepen=${n}`, remote];
      // Main and HEAD each deepen on their own: a boundary only moves when
      // its own commit is named, and one refused fetch must not stop the other.
      const mainOk = tryGit(git, [...deepen, refspec], 300_000);
      tryGit(git, [...deepen, head], 300_000);
      if (!mainOk)
        return { error: `cannot deepen ${tracking} by ${n} commits` };
      deepened += n;
      found = mergeBase();
      if (typeof found === "string") break;
    }
    if (typeof found !== "string") {
      return {
        error: `no merge base with ${tracking} after deepening by ${deepened} commits (cap reached): ${found.error}`,
      };
    }
  }
  const ref = found;

  const has = (spec: string) => tryGit(git, ["cat-file", "-e", spec]);
  if (!has(`${ref}^{tree}`)) {
    if (!tryGit(git, ["fetch", "-q", "--no-tags", "--depth=1", remote, ref])) {
      return { error: `cannot fetch ${ref}` };
    }
    if (!has(`${ref}^{tree}`)) {
      return { error: `${ref} is not in this clone, even after fetching it` };
    }
  }
  try {
    const renames = parseRenames(
      git([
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
    return { error: `cannot scan ${ref}: ${scanError}` };
  }
}
