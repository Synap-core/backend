import { describe, it, expect } from "vitest";
import { join } from "path";
import { fileURLToPath } from "url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import { OperationalEventTypes } from "@synap/events/event-types";
import {
  aboveCeiling,
  belowCeiling,
  gitIn,
  perFile,
  readBase,
  remapCeiling,
  scanCommit,
  scanDisk,
  total,
  whenBaseUnreadable,
  type Matcher,
  type Scan,
} from "./ratchet-base.js";

/**
 * TRIPWIRE — the old-style emits only go DOWN (backbone guardrails, founder
 * approval 17 Dec 2026).
 *
 * A fact is OWED now: `oweEvent(tx, fact)` in the write's own transaction,
 * delivered exactly once from `event_outbox` (events `owed-events.ts`). The
 * older forms, and every alias that reaches them, still run where nobody
 * has moved them yet (the same doors `emitted-types-catalogued` reads):
 *   - `emitSideEffects(` (fire-and-forget fan-out) and `fanOutSideEffects(` (a
 *     fan-out by hand);
 *   - `recordDomainMutation(`, `logEvent(` and the `EntityEvents.created(`
 *     wrappers: deleted from the api, still counted so none comes back;
 *   - an events row appended or inserted with no fan-out guarantee:
 *     `<…event…>.append(` (`eventRepository`, `sharedEventRepository`,
 *     `new EventRepository(sql)`, …),
 *     `.insert(events)`, `createSynapEvent(`.
 * THE LOG-ONLY DOOR (`recordLogOnly`, events `log-only.ts`) is not one of them:
 * it writes a record nobody reacts to and refuses, by its type and at run time,
 * any type somebody hears. Its own insert is skipped by name (`LOG_ONLY_DOOR`,
 * one definition in the repo, a case below). A call that names a type the
 * catalog fans out IS counted: it would silence that type's listeners.
 * New features must not add one. This test counts them per file in non-test
 * source (every `.ts` under `apps/` and `packages/`, tests, fixtures and
 * tripwires skipped, comments stripped, a function's own definition skipped).
 *
 * THE CEILING IS MAIN, read from git, never from a file the PR can edit: the
 * same scan over the tree at the merge base with origin/main (the base logic
 * is shared with `pglite-ddl-ratchet`: `ratchet-base.ts` refreshes a stale
 * origin/main, deepens CI's shallow clone until a merge base exists, and lets
 * a renamed file inherit its old path's ceiling). A file
 * above its count there, a file with none there, or a total above main's
 * FAILS (owe the fact instead). A file below passes and is printed: the
 * ceiling falls by itself once the PR lands. There is no committed baseline
 * on purpose: an exact baseline went stale whenever another PR changed main's
 * counts first, so the merge queue (main + PR) refused a correct PR.
 * When the merge base cannot be read the ceiling check FAILS in CI and is
 * skipped only on a machine without origin/main.
 *
 * Non-vacuity does not depend on main's counts (a burn-down must be able to
 * reach zero): each form is proved on a synthetic source below, and the walk
 * must have visited a sane number of source files on disk and on main.
 *
 * Negative control: add one `emitSideEffects(` call to any non-test file and
 * the ceiling case goes red; a `git mv` of a counted file stays green.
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
  // Any repository, whatever its variable is called, or built on the spot
  // (`new EventRepository(sql).append(`).
  [
    "event.append",
    /(?:\b\w*[eE]vent\w*|\bnew\s+EventRepository\s*\([^()]*\))\s*\.\s*append\s*\(/g,
  ],
  ["insert(events)", /\.insert\(\s*events\s*\)/g],
  ["createSynapEvent", /\bcreateSynapEvent\s*\(/g],
];

/** The one definition whose own insert is not an old-style emit. */
const LOG_ONLY_DOOR = /\bexport async function recordLogOnly\b/;

/** The types somebody hears: the log-only door must never be handed one. */
const HEARD: ReadonlySet<string> = new Set(
  Object.values(
    OperationalEventTypes as Record<string, { type: string; reach: string }>
  )
    .filter((e) => e.reach === "fan-out")
    .map((e) => e.type)
);

/** `recordLogOnly(…, { type: "<a heard type>", … })` calls in one source. */
function heardTypesLoggedOnly(code: string): number {
  let n = 0;
  for (const m of code.matchAll(
    /\brecordLogOnly\s*\([^;]*?\btype:\s*["'`]([A-Za-z_.]+)["'`]/g
  ))
    if (HEARD.has(m[1]!)) n++;
  return n;
}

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
  const misused = heardTypesLoggedOnly(code);
  if (misused > 0) out.recordLogOnlyHeard = misused;
  for (const [name, re] of FORMS) {
    if (name === "insert(events)" && LOG_ONLY_DOOR.test(code)) continue;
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
  "recordLogOnly",
];

const matcher: Matcher = { scannedPath, countForms, prefilter: PREFILTER };
const git = gitIn(REPO);
const NOUN = "old-style emits";

/** Source files visited by the walk: far above, so only a broken walk fails. */
const MIN_VISITED = 1000;
function expectSaneWalk(scan: Scan, what: string): void {
  expect(scan.visited, `${what}: source files visited`).toBeGreaterThan(
    MIN_VISITED
  );
}

describe("old-style emits only go down (owe the fact instead)", () => {
  const found = scanDisk(REPO, matcher);
  const current = perFile(found.counts);
  const BASE = readBase(git, matcher);

  it("the walk of this checkout visited the source files (non-vacuous)", () => {
    expectSaneWalk(found, "this checkout");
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
        "await sharedEventRepository.append(event);",
        "await new EventRepository(sql).append({ id });",
        "formData.append('x', y);",
        "await recordDomainMutation({ subjectType: 'entity' });",
        "export async function recordDomainMutation(p) {}",
        "await fanOutSideEffects(payload, skip);",
        "await ViewEvents.createRequested(userId, {});",
        "void EntityEvents.created(userId, {});",
        "await tx.insert(events).values(row);",
        "const event = createSynapEvent({ type: 'x' });",
        "await oweEvent(tx, fact);",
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
      "event.append": 5,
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

  it("the log-only door is no old-style emit, unless it is handed a type somebody hears (non-vacuous)", () => {
    expect(HEARD.size).toBeGreaterThan(50);
    const call = (type: string) =>
      `await recordLogOnly(db, { subjectType: "x", type: "${type}" });`;
    expect(countForms(call("file.sent"))).toEqual({});
    expect(countForms(call("entity.create.completed"))).toEqual({
      recordLogOnlyHeard: 1,
    });
    // Its own insert is skipped; the same insert anywhere else is counted.
    const insert = "await on.insert(events).values(row);";
    expect(
      countForms(`export async function recordLogOnly(on, r) { ${insert} }`)
    ).toEqual({});
    expect(countForms(insert)).toEqual({ "insert(events)": 1 });
    // One definition, or a second file could hide its inserts behind the name.
    const definitions = git([
      "grep",
      "-lE",
      "export async function recordLogOnly",
      "--",
      "packages",
      "apps",
    ])
      .toString("utf8")
      .split("\n")
      .filter(scannedPath);
    expect(definitions).toEqual(["packages/events/src/log-only.ts"]);
  });

  it("the api holds none but the attach announcement's two and `auditLog`'s own append", () => {
    // `FacetRepository.attach` (@synap/database) hands its announcer no
    // transaction to owe in: once it does, its line goes.
    const left = [...found.counts.entries()]
      .filter(([file]) => file.startsWith("packages/api/src/"))
      .sort(([a], [b]) => a.localeCompare(b));
    expect(left).toEqual([
      ["packages/api/src/routers/entities/helpers.ts", { emitSideEffects: 2 }],
      ["packages/api/src/utils/audit-log.ts", { "event.append": 1 }],
    ]);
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
    expect(scanCommit(git, "HEAD", matcher)).toEqual(found);
  });

  it.skipIf("error" in BASE && whenBaseUnreadable(process.env) === "skip")(
    "no file, and not the total, holds more old-style emits than main (the merge base)",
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
          `old-emit-ratchet: ${down.length} file(s) went down from main (${BASE.ref}):\n${down.join("\n")}`
        );
      }
      const why = aboveCeiling(current, ceiling, NOUN);
      const detail = why
        .map((w) => {
          const file = w.split(":")[0]!;
          return `${w} ${JSON.stringify(found.counts.get(file) ?? {})} (main ${JSON.stringify(BASE.scan.counts.get(file) ?? {})})`;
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
    expect(aboveCeiling(main, main, NOUN)).toEqual([]);
    expect(belowCeiling(main, main)).toEqual([]);
    // Lowered, and gone: passes, and both are reported as down.
    const lowered = new Map([["packages/api/src/x.ts", 1]]);
    expect(aboveCeiling(lowered, main, NOUN)).toEqual([]);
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
        main,
        NOUN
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
        main,
        NOUN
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
