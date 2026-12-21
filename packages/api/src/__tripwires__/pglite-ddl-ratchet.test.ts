import { describe, it, expect } from "vitest";
import { join } from "path";
import { fileURLToPath } from "url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import {
  aboveCeiling,
  belowCeiling,
  gitIn,
  perFile,
  readBase,
  remapCeiling,
  scanCommit,
  scanDisk,
  skippedDir,
  total,
  whenBaseUnreadable,
  type Matcher,
  type Scan,
} from "./ratchet-base.js";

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
 * file left out; folders named `testing` and `test-utils` are NOT counted, by
 * the path rule: DDL kept there is outside this ratchet):
 *   - `create table` written in the source (any case), and
 *   - a local definition of `ddlFor…` (`function ddlFor…`, `const ddlFor…`).
 *
 * THE CEILING IS MAIN, read from git, never from a file the PR can edit: the
 * same scan over the tree at the merge base with origin/main (the base logic
 * is shared with `old-emit-ratchet`: `ratchet-base.ts` refreshes a stale
 * origin/main, deepens CI's shallow clone until a merge base exists, and lets
 * a renamed file inherit its old path's ceiling). A file above its count
 * there, a file with none there, or a total above main's FAILS. A file below
 * passes and is printed. No committed baseline on purpose: an exact baseline
 * went stale whenever another PR changed main's counts first. When the merge
 * base cannot be read the ceiling check FAILS in CI and is skipped only on a
 * machine without origin/main.
 *
 * Non-vacuity does not depend on main's counts (a burn-down must be able to
 * reach zero): the matcher is proved on a synthetic source below, and the
 * walk must have visited a sane number of test files on disk and on main.
 *
 * Negative control: add one hand-written `create table` to any test file and
 * the ceiling case goes red; a `git mv` of a counted file stays green.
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

const matcher: Matcher = {
  scannedPath,
  countForms,
  // Per line, as the regex's `\s+` reads it (a tab or two spaces too).
  prefilter: ["create[[:space:]]+table", "ddlFor"],
  regex: true,
  ignoreCase: true,
};

/** Test files visited by the walk: far above, so only a broken walk fails. */
const MIN_VISITED = 1000;
function expectSaneWalk(scan: Scan, what: string): void {
  expect(scan.visited, `${what}: test files visited`).toBeGreaterThan(
    MIN_VISITED
  );
}

const git = gitIn(REPO);
const NOUN = "hand-built DDL";

describe("hand-built PGlite DDL in tests only goes down (use pglite-ddl.ts)", () => {
  const found = scanDisk(REPO, matcher);
  const current = perFile(found.counts);
  const BASE = readBase(git, matcher);

  it("the walk of this checkout visited the test files (non-vacuous)", () => {
    expectSaneWalk(found, "this checkout");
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
        "let ddlForLater = () => '';",
        "await client.exec(`create   \ttable spaced (id int)`);",
        "import { ddlFor } from './pglite-ddl';",
        "await client.exec(ddlFor(table));",
      ].join("\n"),
      "ts"
    );
    expect(countForms(code)).toEqual({ "create table": 3, "ddlFor copy": 3 });
    expect(total(countForms(code))).toBe(6);
    // Every counted line holds the git prefilter's pattern (as the regex
    // reads it), so the git route cannot miss a line the disk route counts.
    const prefilter = new RegExp(
      matcher.prefilter.map((p) => p.replace("[[:space:]]", "\\s")).join("|"),
      "i"
    );
    for (const line of code.split("\n")) {
      if (total(countForms(line)) === 0) continue;
      expect(prefilter.test(line), line).toBe(true);
    }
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
    expect(scanCommit(git, "HEAD", matcher)).toEqual(found);
  });

  it.skipIf("error" in BASE && whenBaseUnreadable(process.env) === "skip")(
    "no file, and not the total, holds more hand-built DDL than main (the merge base)",
    () => {
      if ("error" in BASE) {
        throw new Error(
          `main's tree could not be scanned, and CI must compare with it: ${BASE.error}`
        );
      }
      expectSaneWalk(BASE.scan, `main at ${BASE.ref}`);
      const ceiling = remapCeiling(perFile(BASE.scan.counts), BASE.renames);
      const down = belowCeiling(current, ceiling);
      if (down.length > 0) {
        console.info(
          `pglite-ddl-ratchet: ${down.length} file(s) went down from main (${BASE.ref}):\n${down.slice(0, 50).join("\n")}`
        );
      }
      const why = aboveCeiling(current, ceiling, NOUN);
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
    expect(aboveCeiling(main, main, NOUN)).toEqual([]);
    expect(belowCeiling(main, main)).toEqual([]);
    const lowered = new Map([["packages/api/src/x.test.ts", 1]]);
    expect(aboveCeiling(lowered, main, NOUN)).toEqual([]);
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
        main,
        NOUN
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
        main,
        NOUN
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
