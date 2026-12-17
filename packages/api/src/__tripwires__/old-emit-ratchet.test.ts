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
 * tripwires skipped, comments stripped, a function's own definition skipped)
 * and holds each file to `old-emit-ratchet.baseline.txt`.
 *
 * EXACT and SHRINK-ONLY: a file above its line fails (owe the fact
 * instead); a file below it fails too, until the line is lowered (or deleted
 * at 0), so the baseline never allows debt that is gone.
 *
 * A PR could still raise the baseline in its own diff, so the baseline is
 * also compared with main's copy: this file's baseline at the merge base with
 * origin/main (CI's shallow checkout: main's tip, fetched; a commit named but
 * not held is fetched once), the way `owe-after-commit-ledger.test.ts` reads
 * its ledger. No file's line and not the total may rise above main's. When
 * main's copy cannot be read the check FAILS in CI and is skipped only on a
 * machine without origin/main; a base without the baseline binds nothing
 * beyond this file's own rules.
 *
 * Negative control: add one `emitSideEffects(` call to any non-test file (or
 * raise a line of the baseline) and a case below goes red.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");
const BASELINE_PATH = relative(
  REPO,
  join(HERE, "old-emit-ratchet.baseline.txt")
)
  .split("\\")
  .join("/");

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

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (
      /\.(ts|tsx|mts)$/.test(name) &&
      !/\.(test|spec)\.(ts|tsx|mts)$/.test(name) &&
      !name.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
}

/** Every file with an old-style emit: its count per form. */
function scan(): Map<string, Record<string, number>> {
  const files: string[] = [];
  for (const top of ["apps", "packages"]) walk(join(REPO, top), files);
  const found = new Map<string, Record<string, number>>();
  for (const file of files) {
    const forms = countForms(stripComments(readFileSync(file, "utf8"), "ts"));
    if (total(forms) > 0) {
      found.set(relative(REPO, file).split("\\").join("/"), forms);
    }
  }
  return found;
}

/** A baseline text (`<count> <path>` lines, `#` comments), or null. */
function parseBaseline(src: string): Map<string, number> | null {
  const out = new Map<string, number>();
  for (const raw of src.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const m = /^(\d+) (\S+)$/.exec(line);
    if (!m || out.has(m[2]!)) return null;
    out.set(m[2]!, Number(m[1]));
  }
  return out;
}

const sum = (m: ReadonlyMap<string, number>) =>
  [...m.values()].reduce((a, b) => a + b, 0);

/** Why `current` breaks `allowed` (exact per file, and the total), or []. */
function countViolations(
  current: ReadonlyMap<string, number>,
  allowed: ReadonlyMap<string, number>
): string[] {
  const out: string[] = [];
  for (const [file, n] of current) {
    const may = allowed.get(file) ?? 0;
    if (n > may) out.push(`${file}: ${n} old-style emits, baseline ${may}`);
  }
  for (const [file, may] of allowed) {
    const n = current.get(file) ?? 0;
    if (n < may) {
      out.push(
        `${file}: ${n} now, baseline ${may}: lower its line${n === 0 ? " (delete it)" : ""}`
      );
    }
  }
  return out;
}

/** Why this baseline rises above main's, or []. */
function baseViolations(
  baseline: ReadonlyMap<string, number>,
  main: ReadonlyMap<string, number>
): string[] {
  const out: string[] = [];
  for (const [file, n] of baseline) {
    if (n > (main.get(file) ?? 0)) {
      out.push(`${file}: ${main.get(file) ?? 0} on main -> ${n}`);
    }
  }
  if (sum(baseline) > sum(main)) {
    out.push(`total ${sum(main)} on main -> ${sum(baseline)}`);
  }
  return out;
}

/** CI must read main's copy; only a local run without origin/main skips. */
function whenBaseUnreadable(env: NodeJS.ProcessEnv): "fail" | "skip" {
  return env.CI && env.CI !== "false" ? "fail" : "skip";
}

/**
 * The baseline as main has it: at the merge base, else (CI) main's fetched
 * tip. `baseline: null` when the base has no such file.
 */
function readBaseBaseline():
  { ref: string; baseline: Map<string, number> | null } | { error: string } {
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: REPO,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    });
  let ref: string;
  try {
    ref = git(["merge-base", "HEAD", "origin/main"]).trim();
  } catch (mergeBaseError) {
    if (whenBaseUnreadable(process.env) === "skip") {
      return { error: `no merge base with origin/main: ${mergeBaseError}` };
    }
    try {
      git(["fetch", "-q", "--depth=1", "origin", "main"]);
      ref = git(["rev-parse", "FETCH_HEAD"]).trim();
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
  if (!has(`${ref}:${BASELINE_PATH}`)) return { ref, baseline: null };
  try {
    const parsed = parseBaseline(git(["show", `${ref}:${BASELINE_PATH}`]));
    return parsed
      ? { ref, baseline: parsed }
      : { error: `${ref}:${BASELINE_PATH} has no readable baseline` };
  } catch (showError) {
    return { error: `git show ${ref}:${BASELINE_PATH}: ${showError}` };
  }
}

describe("old-style emits only go down (owe the fact instead)", () => {
  const found = scan();
  const current = new Map(
    [...found.entries()].map(([file, forms]) => [file, total(forms)])
  );
  const BASELINE = parseBaseline(
    readFileSync(join(REPO, BASELINE_PATH), "utf8")
  );

  it("the scan and the baseline are read (non-vacuous)", () => {
    expect(BASELINE, `${BASELINE_PATH} must parse`).not.toBeNull();
    // Floors well under main's counts on 17 Dec 2026 (emitSideEffects 88,
    // recordDomainMutation 23, fanOutSideEffects 6, logEvent 36, its
    // wrappers 1, event.append 35, insert(events) 10, createSynapEvent 9,
    // in 94 files): a renamed door or a broken walk fails here.
    const byForm = (name: string) =>
      [...found.values()].reduce((a, f) => a + (f[name] ?? 0), 0);
    expect(byForm("emitSideEffects")).toBeGreaterThan(40);
    expect(byForm("recordDomainMutation")).toBeGreaterThan(10);
    expect(byForm("fanOutSideEffects")).toBeGreaterThan(2);
    expect(byForm("logEvent")).toBeGreaterThan(10);
    expect(byForm("eventHelpers")).toBeGreaterThan(0);
    expect(byForm("event.append")).toBeGreaterThan(15);
    expect(byForm("insert(events)")).toBeGreaterThan(4);
    expect(byForm("createSynapEvent")).toBeGreaterThan(4);
    expect(BASELINE!.size).toBeGreaterThan(40);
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
    expect(countForms(code)).toEqual({
      emitSideEffects: 1,
      recordDomainMutation: 1,
      fanOutSideEffects: 1,
      logEvent: 1,
      eventHelpers: 2,
      "event.append": 3,
      "insert(events)": 1,
      createSynapEvent: 1,
    });
  });

  it("no file holds more old-style emits than its baseline line, and none fewer", () => {
    const why = countViolations(current, BASELINE!);
    const detail = why
      .map((w) => {
        const file = w.split(":")[0]!;
        return `${w} ${JSON.stringify(found.get(file) ?? {})}`;
      })
      .join("\n");
    expect(
      why,
      `Old-style emits moved.\nABOVE: owe the fact instead (oweEvent(tx, fact) in the write's transaction, then dispatchOwed; skills/synap/backbone.md); never raise a line.\nBELOW: lower the file's line in ${BASELINE_PATH}.\n${detail}`
    ).toEqual([]);
    expect(sum(current)).toBeLessThanOrEqual(sum(BASELINE!));
  });

  it("the exact rule refuses a raise and a new file, and a stale line (non-vacuous)", () => {
    const allowed = new Map([["packages/api/src/x.ts", 2]]);
    expect(
      countViolations(new Map([["packages/api/src/x.ts", 2]]), allowed)
    ).toEqual([]);
    expect(
      countViolations(new Map([["packages/api/src/x.ts", 3]]), allowed)
    ).toHaveLength(1);
    expect(
      countViolations(
        new Map([
          ["packages/api/src/x.ts", 2],
          ["packages/api/src/y.ts", 1],
        ]),
        allowed
      )
    ).toEqual(["packages/api/src/y.ts: 1 old-style emits, baseline 0"]);
    expect(
      countViolations(new Map([["packages/api/src/x.ts", 1]]), allowed)
    ).toEqual([expect.stringContaining("lower its line")]);
    expect(countViolations(new Map(), allowed)).toEqual([
      expect.stringContaining("(delete it)"),
    ]);
  });

  const BASE = readBaseBaseline();
  it.skipIf("error" in BASE && whenBaseUnreadable(process.env) === "skip")(
    "the baseline never rises above main's (its copy at the merge base)",
    () => {
      if ("error" in BASE) {
        throw new Error(
          `main's baseline could not be read, and CI must compare with it: ${BASE.error}`
        );
      }
      // No such file at the base: only this file's own rules (above) bind.
      if (BASE.baseline === null) return;
      expect(
        baseViolations(BASELINE!, BASE.baseline),
        `compared with ${BASE.ref}: owe the fact instead of raising main's baseline`
      ).toEqual([]);
    }
  );

  it("the main comparison refuses a raised line, a new file and a higher total, allows a lowering (non-vacuous)", () => {
    const main = new Map([
      ["packages/api/src/x.ts", 2],
      ["packages/api/src/y.ts", 1],
    ]);
    expect(baseViolations(main, main)).toEqual([]);
    expect(
      baseViolations(new Map([["packages/api/src/x.ts", 1]]), main)
    ).toEqual([]);
    expect(
      baseViolations(
        new Map([
          ["packages/api/src/x.ts", 3],
          ["packages/api/src/y.ts", 1],
        ]),
        main
      )
    ).toEqual([
      "packages/api/src/x.ts: 2 on main -> 3",
      "total 3 on main -> 4",
    ]);
    // A new file, the total held by lowering another: still refused.
    expect(
      baseViolations(
        new Map([
          ["packages/api/src/x.ts", 1],
          ["packages/api/src/y.ts", 1],
          ["packages/api/src/z.ts", 1],
        ]),
        main
      )
    ).toEqual(["packages/api/src/z.ts: 0 on main -> 1"]);
  });

  it("an unreadable main baseline fails in CI and skips only locally; a malformed one is refused", () => {
    expect(whenBaseUnreadable({ CI: "true" })).toBe("fail");
    expect(whenBaseUnreadable({ CI: "1" })).toBe("fail");
    expect(whenBaseUnreadable({})).toBe("skip");
    expect(whenBaseUnreadable({ CI: "false" })).toBe("skip");
    expect(parseBaseline("# only a comment\n")).toEqual(new Map());
    expect(parseBaseline("two packages/api/src/x.ts")).toBeNull();
    expect(parseBaseline("1 a.ts\n2 a.ts")).toBeNull();
  });
});
