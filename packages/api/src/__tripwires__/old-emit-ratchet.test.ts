import { describe, it, expect } from "vitest";
import { execFileSync } from "child_process";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import { fileURLToPath } from "url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

/**
 * TRIPWIRE — the old-style emits only go DOWN (backbone guardrails, founder
 * approval 17 Dec 2026).
 *
 * A fact is OWED now: `oweEvent(tx, fact)` in the write's own transaction,
 * delivered exactly once from `event_outbox` (events `owed-events.ts`). The
 * older forms, and every alias that reaches them, still run where nobody
 * has moved them yet (the same doors `emitted-types-catalogued` reads):
 *   - `emitSideEffects(` (fire-and-forget fan-out) and its aliases
 *     `recordDomainMutation(` (logEvent + emitSideEffects,
 *     `domain-mutation.ts`) and `fanOutSideEffects(` (a fan-out by hand);
 *   - `logEvent(` (an events row written beside the write) and its wrappers
 *     in `lib/event-helpers.ts` (`EntityEvents.created(`, `ViewEvents.…(`);
 *   - an events row appended or inserted with no fan-out guarantee:
 *     `<event…>.append(` (`eventRepository`, `eventRepo`, …),
 *     `.insert(events)`, `createSynapEvent(`.
 * New features must not add one. This test counts them per file in non-test
 * source (every `.ts` under `apps/` and `packages/`, tests, fixtures and
 * tripwires skipped, comments stripped, a function's own definition skipped).
 *
 * THE CEILING IS MAIN, read from git, never from a file the PR can edit: the
 * same scan over the tree at the merge base with origin/main (CI's shallow
 * checkout: main's tip, fetched; a commit named but not held is fetched
 * once), the way `owe-after-commit-ledger.test.ts` reads its ledger. A file
 * above its count there, a file with none there, or a total above main's
 * FAILS (owe the fact instead). A file below passes and is printed: the
 * ceiling falls by itself once the PR lands. There is no committed baseline
 * on purpose: an exact baseline went stale whenever another PR changed main's
 * counts first, so the merge queue (main + PR) refused a correct PR.
 * When the merge base cannot be read the ceiling check FAILS in CI and is
 * skipped only on a machine without origin/main.
 *
 * Negative control: add one `emitSideEffects(` call to any non-test file and
 * the ceiling case goes red.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");

/** The older call forms and their aliases, by name. */
const FORMS: ReadonlyArray<[string, RegExp]> = [
  ["emitSideEffects", /\bemitSideEffects\s*\(/g],
  ["recordDomainMutation", /\brecordDomainMutation\s*\(/g],
  ["fanOutSideEffects", /\bfanOutSideEffects\s*\(/g],
  ["logEvent", /\blogEvent\s*\(/g],
  // The `logEvent` wrappers of `lib/event-helpers.ts`, called by method.
  [
    "eventHelpers",
    /\b(?:Workspace|WorkspaceMember|View|UserPreferences|Entity|Relation)Events\s*\.\s*\w+\s*\(/g,
  ],
  // `emitted-types-catalogued`'s `[eE]vent\w*.append(` door: any repository.
  ["event.append", /\b[eE]vent\w*\s*\.\s*append\s*\(/g],
  ["insert(events)", /\.insert\(\s*events\s*\)/g],
  ["createSynapEvent", /\bcreateSynapEvent\s*\(/g],
];

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "__tests__",
  "__fixtures__",
  "__tripwires__",
  "__mocks__",
  "tests",
  "test-e2e",
]);

/** Each form's call sites in one stripped source (a definition is not one). */
function countForms(code: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, re] of FORMS) {
    let n = 0;
    for (const m of code.matchAll(re)) {
      const before = code.slice(Math.max(0, m.index! - 40), m.index!);
      if (/\bfunction\s*\*?\s*$/.test(before)) continue;
      n++;
    }
    if (n > 0) out[name] = n;
  }
  return out;
}

const total = (forms: Record<string, number>) =>
  Object.values(forms).reduce((a, b) => a + b, 0);

/** A directory the scan enters (the same rule for the disk and for git). */
const scannedDir = (name: string) =>
  !name.startsWith(".") && !SKIP_DIRS.has(name);

/** A source file the scan counts. */
const scannedFile = (name: string) =>
  !name.startsWith(".") &&
  /\.(ts|tsx|mts)$/.test(name) &&
  !/\.(test|spec)\.(ts|tsx|mts)$/.test(name) &&
  !name.endsWith(".d.ts");

/** A repo-relative path the scan counts (every directory and the file). */
function scannedPath(path: string): boolean {
  const parts = path.split("/");
  const file = parts.pop()!;
  return (
    (parts[0] === "apps" || parts[0] === "packages") &&
    parts.every(scannedDir) &&
    scannedFile(file)
  );
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (scannedDir(name)) walk(full, out);
    } else if (scannedFile(name)) {
      out.push(full);
    }
  }
}

type Scan = Map<string, Record<string, number>>;

function addFile(found: Scan, path: string, source: string): void {
  const forms = countForms(stripComments(source, "ts"));
  if (total(forms) > 0) found.set(path, forms);
}

/** Every file of this checkout with an old-style emit: its count per form. */
function scanDisk(): Scan {
  const files: string[] = [];
  for (const top of ["apps", "packages"]) walk(join(REPO, top), files);
  const found: Scan = new Map();
  for (const file of files) {
    addFile(
      found,
      relative(REPO, file).split("\\").join("/"),
      readFileSync(file, "utf8")
    );
  }
  return found;
}

/**
 * Fixed strings that every form contains: `git grep` keeps only the files
 * that may hold one, then the same matchers count them.
 */
const PREFILTER = [
  "emitSideEffects",
  "recordDomainMutation",
  "fanOutSideEffects",
  "logEvent",
  "Events",
  "append",
  ".insert",
  "createSynapEvent",
];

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
      "-F",
      ...PREFILTER.flatMap((p) => ["-e", p]),
      ref,
      "--",
      "apps",
      "packages",
    ]).toString("utf8");
  } catch (e) {
    // Exit 1 = no file matched; anything else is a real failure.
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
  // One `cat-file --batch` for every blob: `<sha> blob <size>\n<bytes>\n`.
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

/** Why `current` rises above `ceiling` (per file, and the total), or []. */
function aboveCeiling(
  current: ReadonlyMap<string, number>,
  ceiling: ReadonlyMap<string, number>
): string[] {
  const out: string[] = [];
  for (const [file, n] of current) {
    const may = ceiling.get(file) ?? 0;
    if (n > may) out.push(`${file}: ${n} old-style emits, main has ${may}`);
  }
  if (sum(current) > sum(ceiling)) {
    out.push(`total ${sum(current)}, main has ${sum(ceiling)}`);
  }
  return out;
}

/** The files that went down from the ceiling (informative, never a failure). */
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

/**
 * Main's tree: the merge base, else (CI) main's fetched tip. In a merge
 * group that is main's tip, exactly the ceiling the PR must not rise above.
 */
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
  // A shallow clone can name a commit it does not hold: fetch it once.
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

/** Each form's total over a scan. */
const byForm = (found: Scan, name: string) =>
  [...found.values()].reduce((a, f) => a + (f[name] ?? 0), 0);

/**
 * Floors well under main's counts on 17 Dec 2026 (emitSideEffects 88,
 * recordDomainMutation 23, fanOutSideEffects 6, logEvent 36, its wrappers 1,
 * event.append 35, insert(events) 10, createSynapEvent 9, in 94 files): a
 * renamed door or a broken walk fails here. As doors move to owing their
 * facts the counts fall (emitSideEffects 39 on 19 Dec 2026, after E-γ, E-δ1
 * and E-β2): lower a floor with them, never below what a broken walk finds.
 */
function expectNonVacuous(found: Scan, what: string): void {
  const floors: Record<string, number> = {
    emitSideEffects: 20,
    recordDomainMutation: 10,
    fanOutSideEffects: 2,
    logEvent: 10,
    eventHelpers: 0,
    "event.append": 15,
    "insert(events)": 4,
    createSynapEvent: 4,
  };
  for (const [name, floor] of Object.entries(floors)) {
    expect(byForm(found, name), `${what}: ${name}`).toBeGreaterThan(floor);
  }
  expect(found.size, `${what}: files`).toBeGreaterThan(40);
}

describe("old-style emits only go down (owe the fact instead)", () => {
  const found = scanDisk();
  const current = perFile(found);
  const BASE = readBase();

  it("the scan of this checkout is read (non-vacuous)", () => {
    expectNonVacuous(found, "this checkout");
  });

  it("counts each form, never a comment or a definition (non-vacuous)", () => {
    const code = stripComments(
      [
        "export async function emitSideEffects(p) {}",
        "export function logEvent(u, t) {}",
        "// emitSideEffects({ a }) in prose",
        "/* logEvent(userId, 'x') */",
        "await emitSideEffects({ subjectType: 'x' });",
        "void logEvent(userId, 'entity.create.completed', {});",
        "await this.eventRepository.append(event);",
        "await eventRepository .append(event);",
        "await ctx.eventRepo.append(event);",
        "await recordDomainMutation({ subjectType: 'entity' });",
        "export async function recordDomainMutation(p) {}",
        "await fanOutSideEffects(payload, skip);",
        "await ViewEvents.createRequested(userId, {});",
        "void EntityEvents.created(userId, {});",
        "await tx.insert(events).values(row);",
        "const event = createSynapEvent({ type: 'x' });",
        "await oweEvent(tx, fact);",
        "await oweAndDispatch(fact);",
      ].join("\n"),
      "ts"
    );
    const counted = countForms(code);
    expect(counted).toEqual({
      emitSideEffects: 1,
      recordDomainMutation: 1,
      fanOutSideEffects: 1,
      logEvent: 1,
      eventHelpers: 2,
      "event.append": 3,
      "insert(events)": 1,
      createSynapEvent: 1,
    });
    // Every form's call holds one of the git prefilter's strings.
    for (const [name] of FORMS) {
      expect(counted[name], name).toBeGreaterThan(0);
    }
    for (const line of code.split("\n").filter((l) => /\w\s*\(/.test(l))) {
      if (total(countForms(line)) === 0) continue;
      expect(
        PREFILTER.some((p) => line.includes(p)),
        line
      ).toBe(true);
    }
  });

  it("the git scan reads what the disk scan reads (non-vacuous)", () => {
    expect(scannedPath("packages/api/src/routers/capture.ts")).toBe(true);
    expect(scannedPath("apps/api/src/webhooks/kratos.ts")).toBe(true);
    expect(scannedPath("packages/api/src/__tests__/x.ts")).toBe(false);
    expect(scannedPath("packages/api/src/x.test.ts")).toBe(false);
    expect(scannedPath("packages/api/src/x.d.ts")).toBe(false);
    expect(scannedPath("packages/api/node_modules/x/y.ts")).toBe(false);
    expect(scannedPath("packages/.cache/y.ts")).toBe(false);
    expect(scannedPath("scripts/x.ts")).toBe(false);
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
    "no file, and not the total, holds more old-style emits than main (the merge base)",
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
          `old-emit-ratchet: ${down.length} file(s) went down from main (${BASE.ref}):\n${down.join("\n")}`
        );
      }
      const why = aboveCeiling(current, ceiling);
      const detail = why
        .map((w) => {
          const file = w.split(":")[0]!;
          return `${w} ${JSON.stringify(found.get(file) ?? {})} (main ${JSON.stringify(BASE.found.get(file) ?? {})})`;
        })
        .join("\n");
      expect(
        why,
        `Old-style emits rose above main (${BASE.ref}). Owe the fact instead: oweEvent(tx, fact) in the write's transaction, then dispatchOwed (skills/synap/backbone.md).\n${detail}`
      ).toEqual([]);
    }
  );

  it("the ceiling refuses a raise, a new file and a higher total, and allows a lowering (non-vacuous)", () => {
    const main = new Map([
      ["packages/api/src/x.ts", 2],
      ["packages/api/src/y.ts", 1],
    ]);
    expect(aboveCeiling(main, main)).toEqual([]);
    expect(belowCeiling(main, main)).toEqual([]);
    // Lowered, and gone: passes, and both are reported as down.
    const lowered = new Map([["packages/api/src/x.ts", 1]]);
    expect(aboveCeiling(lowered, main)).toEqual([]);
    expect(belowCeiling(lowered, main)).toEqual([
      "packages/api/src/x.ts: 2 on main -> 1",
      "packages/api/src/y.ts: 1 on main -> 0",
    ]);
    expect(
      aboveCeiling(
        new Map([
          ["packages/api/src/x.ts", 3],
          ["packages/api/src/y.ts", 1],
        ]),
        main
      )
    ).toEqual([
      "packages/api/src/x.ts: 3 old-style emits, main has 2",
      "total 4, main has 3",
    ]);
    // A new file, the total held by lowering another: still refused.
    expect(
      aboveCeiling(
        new Map([
          ["packages/api/src/x.ts", 1],
          ["packages/api/src/y.ts", 1],
          ["packages/api/src/z.ts", 1],
        ]),
        main
      )
    ).toEqual(["packages/api/src/z.ts: 1 old-style emits, main has 0"]);
  });

  it("an unreadable merge base fails in CI and skips only locally", () => {
    expect(whenBaseUnreadable({ CI: "true" })).toBe("fail");
    expect(whenBaseUnreadable({ CI: "1" })).toBe("fail");
    expect(whenBaseUnreadable({})).toBe("skip");
    expect(whenBaseUnreadable({ CI: "false" })).toBe("skip");
  });
});
