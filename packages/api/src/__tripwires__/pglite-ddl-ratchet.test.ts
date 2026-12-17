import { describe, it, expect } from "vitest";
import { execFileSync } from "child_process";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import { fileURLToPath } from "url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

/**
 * TRIPWIRE — hand-built PGlite DDL in tests only goes DOWN.
 *
 * A test that stands up tables in PGlite derives them from the Drizzle schema
 * with the shared helper (`__tests__/pglite-ddl.ts`: `pgliteAllTablesDdl`,
 * `ddlFor`), so a new column joins the fixture by existing. A hand-written
 * `CREATE TABLE`, or a local copy of `ddlFor`, is a second copy of the schema
 * that falls behind silently (a column added later fails every such test at
 * insert). New tests must not add one.
 *
 * This test counts, per test file (a `*.test.*` / `*.spec.*` file, or any
 * file under `__tests__`, `__fixtures__`, `__mocks__`, `__tripwires__`,
 * `tests`, `test-e2e`; comments stripped; the shared helper itself and this
 * file left out):
 *   - `create table` written in the source (any case), and
 *   - a local definition of `ddlFor…` (`function ddlFor…`, `const ddlFor…`).
 *
 * THE CEILING IS MAIN, read from git, never from a file the PR can edit: the
 * same scan over the tree at the merge base with origin/main (CI's shallow
 * checkout: main's tip, fetched once; a commit named but not held is fetched
 * once), the way `old-emit-ratchet` reads its ceiling. A file above its count
 * there, a file with none there, or a total above main's FAILS. A file below
 * passes and is printed. No committed baseline on purpose: an exact baseline
 * went stale whenever another PR changed main's counts first. When the merge
 * base cannot be read the ceiling check FAILS in CI and is skipped only on a
 * machine without origin/main.
 *
 * Negative control: add one hand-written `create table` to any test file and
 * the ceiling case goes red.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");
const SELF = "packages/api/src/__tripwires__/pglite-ddl-ratchet.test.ts";
const HELPER = "packages/api/src/__tests__/pglite-ddl.ts";

const FORMS: ReadonlyArray<[string, RegExp]> = [
  ["create table", /\bcreate\s+table\b/gi],
  ["ddlFor copy", /\b(?:function|const|let)\s+ddlFor\w*/g],
];

const TEST_DIRS = new Set([
  "__tests__",
  "__fixtures__",
  "__mocks__",
  "__tripwires__",
  "tests",
  "test-e2e",
]);

function countForms(code: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, re] of FORMS) {
    const n = [...code.matchAll(re)].length;
    if (n > 0) out[name] = n;
  }
  return out;
}

const total = (forms: Record<string, number>) =>
  Object.values(forms).reduce((a, b) => a + b, 0);

const skippedDir = (name: string) =>
  name.startsWith(".") || name === "node_modules" || name === "dist";

/** A repo-relative path the scan counts. */
function scannedPath(path: string): boolean {
  if (path === SELF || path === HELPER) return false;
  const parts = path.split("/");
  const file = parts.pop()!;
  if (parts[0] !== "apps" && parts[0] !== "packages") return false;
  if (parts.some(skippedDir)) return false;
  if (file.startsWith(".")) return false;
  if (!/\.(ts|tsx|mts)$/.test(file) || file.endsWith(".d.ts")) return false;
  return (
    /\.(test|spec)\.(ts|tsx|mts)$/.test(file) ||
    parts.some((p) => TEST_DIRS.has(p))
  );
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (skippedDir(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
}

type Scan = Map<string, Record<string, number>>;

function addFile(found: Scan, path: string, source: string): void {
  const forms = countForms(stripComments(source, "ts"));
  if (total(forms) > 0) found.set(path, forms);
}

function scanDisk(): Scan {
  const files: string[] = [];
  for (const top of ["apps", "packages"]) walk(join(REPO, top), files);
  const found: Scan = new Map();
  for (const file of files) {
    const rel = relative(REPO, file).split("\\").join("/");
    if (scannedPath(rel)) addFile(found, rel, readFileSync(file, "utf8"));
  }
  return found;
}

const git = (args: string[], input?: string) =>
  execFileSync("git", args, {
    cwd: REPO,
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    timeout: 120_000,
    maxBuffer: 512 * 1024 * 1024,
  });

/** The same scan over the tree of commit `ref`, read from git. */
function scanCommit(ref: string): Scan {
  let listed: string;
  try {
    listed = git([
      "grep",
      "-l",
      "-i",
      "-F",
      "-e",
      "create table",
      "-e",
      "ddlFor",
      ref,
      "--",
      "apps",
      "packages",
    ]).toString("utf8");
  } catch (e) {
    if ((e as { status?: number }).status === 1) return new Map();
    throw e;
  }
  const paths = listed
    .split("\n")
    .filter((l) => l.startsWith(`${ref}:`))
    .map((l) => l.slice(ref.length + 1))
    .filter(scannedPath);
  const found: Scan = new Map();
  if (paths.length === 0) return found;
  const out = git(
    ["cat-file", "--batch"],
    paths.map((p) => `${ref}:${p}\n`).join("")
  );
  let at = 0;
  for (const path of paths) {
    const nl = out.indexOf(0x0a, at);
    const head = out.subarray(at, nl).toString("utf8");
    const m = /^[0-9a-f]+ blob (\d+)$/.exec(head);
    if (!m) throw new Error(`git cat-file ${ref}:${path}: ${head}`);
    const size = Number(m[1]);
    addFile(found, path, out.subarray(nl + 1, nl + 1 + size).toString("utf8"));
    at = nl + 1 + size + 1;
  }
  return found;
}

const perFile = (found: Scan) =>
  new Map([...found.entries()].map(([file, forms]) => [file, total(forms)]));

const sum = (m: ReadonlyMap<string, number>) =>
  [...m.values()].reduce((a, b) => a + b, 0);

function aboveCeiling(
  current: ReadonlyMap<string, number>,
  ceiling: ReadonlyMap<string, number>
): string[] {
  const out: string[] = [];
  for (const [file, n] of current) {
    const may = ceiling.get(file) ?? 0;
    if (n > may) out.push(`${file}: ${n} hand-built DDL, main has ${may}`);
  }
  if (sum(current) > sum(ceiling)) {
    out.push(`total ${sum(current)}, main has ${sum(ceiling)}`);
  }
  return out;
}

function belowCeiling(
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

/** CI must read main's tree; only a local run without origin/main skips. */
function whenBaseUnreadable(env: NodeJS.ProcessEnv): "fail" | "skip" {
  return env.CI && env.CI !== "false" ? "fail" : "skip";
}

/** Main's tree: the merge base, else (CI) main's fetched tip. */
function readBase(): { ref: string; found: Scan } | { error: string } {
  const text = (args: string[]) => git(args).toString("utf8").trim();
  let ref: string;
  try {
    ref = text(["merge-base", "HEAD", "origin/main"]);
  } catch (mergeBaseError) {
    if (whenBaseUnreadable(process.env) === "skip") {
      return { error: `no merge base with origin/main: ${mergeBaseError}` };
    }
    try {
      git(["fetch", "-q", "--depth=1", "origin", "main"]);
      ref = text(["rev-parse", "FETCH_HEAD"]);
    } catch (fetchError) {
      return { error: `cannot fetch origin/main: ${fetchError}` };
    }
  }
  const has = (spec: string) => {
    try {
      git(["cat-file", "-e", spec]);
      return true;
    } catch {
      return false;
    }
  };
  if (!has(`${ref}^{tree}`)) {
    try {
      git(["fetch", "-q", "--no-tags", "--depth=1", "origin", ref]);
    } catch (fetchError) {
      return { error: `cannot fetch ${ref}: ${fetchError}` };
    }
    if (!has(`${ref}^{tree}`)) {
      return { error: `${ref} is not in this clone, even after fetching it` };
    }
  }
  try {
    return { ref, found: scanCommit(ref) };
  } catch (scanError) {
    return { error: `cannot scan ${ref}: ${scanError}` };
  }
}

const byForm = (found: Scan, name: string) =>
  [...found.values()].reduce((a, f) => a + (f[name] ?? 0), 0);

/**
 * Floors well under main's counts on 18 Dec 2026 (about 1700 `create table`
 * and 870 `ddlFor` copies, in about 1100 files): a renamed door or a broken
 * walk fails here.
 */
function expectNonVacuous(found: Scan, what: string): void {
  expect(
    byForm(found, "create table"),
    `${what}: create table`
  ).toBeGreaterThan(500);
  expect(byForm(found, "ddlFor copy"), `${what}: ddlFor copy`).toBeGreaterThan(
    300
  );
  expect(found.size, `${what}: files`).toBeGreaterThan(400);
}

describe("hand-built PGlite DDL in tests only goes down (use pglite-ddl.ts)", () => {
  const found = scanDisk();
  const current = perFile(found);
  const BASE = readBase();

  it("the scan of this checkout is read (non-vacuous)", () => {
    expectNonVacuous(found, "this checkout");
  });

  it("counts each form, never a comment or the shared import (non-vacuous)", () => {
    const code = stripComments(
      [
        "// create table in prose",
        "/* function ddlFor(t) {} */",
        "await client.exec(`create table docs (id uuid)`);",
        "await client.exec(`CREATE TABLE IF NOT EXISTS x (id int)`);",
        "function ddlFor(table) { return ''; }",
        "const ddlForSkills = () => '';",
        "import { ddlFor } from './pglite-ddl';",
        "await client.exec(ddlFor(table));",
      ].join("\n"),
      "ts"
    );
    expect(countForms(code)).toEqual({ "create table": 2, "ddlFor copy": 2 });
  });

  it("the path rule keeps tests and leaves the shared helper out (non-vacuous)", () => {
    expect(scannedPath("packages/api/src/x.pglite.test.ts")).toBe(true);
    expect(scannedPath("apps/api/src/y.spec.ts")).toBe(true);
    expect(scannedPath("packages/api/src/__tests__/seed.ts")).toBe(true);
    expect(scannedPath(HELPER)).toBe(false);
    expect(scannedPath(SELF)).toBe(false);
    expect(scannedPath("packages/api/src/service.ts")).toBe(false);
    expect(scannedPath("packages/database/migrations/0001.sql")).toBe(false);
    expect(scannedPath("packages/api/node_modules/x/a.test.ts")).toBe(false);
    expect(scannedPath("scripts/x.test.ts")).toBe(false);
    // On a clean checkout (CI, the devbox) HEAD's tree IS the disk: the git
    // route (prefilter, path rule, cat-file) must find exactly the same.
    const dirty = git([
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--",
      "apps",
      "packages",
    ])
      .toString("utf8")
      .trim();
    if (dirty !== "") return;
    expect(scanCommit("HEAD")).toEqual(found);
  });

  it.skipIf("error" in BASE && whenBaseUnreadable(process.env) === "skip")(
    "no file, and not the total, holds more hand-built DDL than main (the merge base)",
    () => {
      if ("error" in BASE) {
        throw new Error(
          `main's tree could not be scanned, and CI must compare with it: ${BASE.error}`
        );
      }
      expectNonVacuous(BASE.found, `main at ${BASE.ref}`);
      const ceiling = perFile(BASE.found);
      const down = belowCeiling(current, ceiling);
      if (down.length > 0) {
        console.info(
          `pglite-ddl-ratchet: ${down.length} file(s) went down from main (${BASE.ref}):\n${down.slice(0, 50).join("\n")}`
        );
      }
      const why = aboveCeiling(current, ceiling);
      expect(
        why,
        `Hand-built PGlite DDL rose above main (${BASE.ref}). Derive the tables from the schema: pgliteAllTablesDdl / ddlFor in packages/api/src/__tests__/pglite-ddl.ts.`
      ).toEqual([]);
    }
  );

  it("the ceiling refuses a raise, a new file and a higher total, and allows a lowering (non-vacuous)", () => {
    const main = new Map([
      ["packages/api/src/x.test.ts", 2],
      ["packages/api/src/y.test.ts", 1],
    ]);
    expect(aboveCeiling(main, main)).toEqual([]);
    expect(belowCeiling(main, main)).toEqual([]);
    const lowered = new Map([["packages/api/src/x.test.ts", 1]]);
    expect(aboveCeiling(lowered, main)).toEqual([]);
    expect(belowCeiling(lowered, main)).toEqual([
      "packages/api/src/x.test.ts: 2 on main -> 1",
      "packages/api/src/y.test.ts: 1 on main -> 0",
    ]);
    expect(
      aboveCeiling(
        new Map([
          ["packages/api/src/x.test.ts", 3],
          ["packages/api/src/y.test.ts", 1],
        ]),
        main
      )
    ).toEqual([
      "packages/api/src/x.test.ts: 3 hand-built DDL, main has 2",
      "total 4, main has 3",
    ]);
    expect(
      aboveCeiling(
        new Map([
          ["packages/api/src/x.test.ts", 1],
          ["packages/api/src/y.test.ts", 1],
          ["packages/api/src/z.test.ts", 1],
        ]),
        main
      )
    ).toEqual(["packages/api/src/z.test.ts: 1 hand-built DDL, main has 0"]);
  });

  it("an unreadable merge base fails in CI and skips only locally", () => {
    expect(whenBaseUnreadable({ CI: "true" })).toBe("fail");
    expect(whenBaseUnreadable({ CI: "1" })).toBe("fail");
    expect(whenBaseUnreadable({})).toBe("skip");
    expect(whenBaseUnreadable({ CI: "false" })).toBe("skip");
  });
});
