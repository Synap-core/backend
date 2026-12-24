import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * TRIPWIRE (exact ratchet): a day's length is said in ONE home, the
 * durations table of `@synap-core/types/time` (`DAY_MS`, `HOUR_MS`,
 * `DURATIONS`, `windowMs`; `packages/types/src/time/**`), never typed again
 * by hand (time plan c083faca, T-durations).
 *
 * Forbidden outside that home, in non-test backend source:
 *   - a day in ms typed as a number: 86400000, with or without `_`;
 *   - a day in ms multiplied out: 24 * 60 * 60 * 1000, 24 * 3600 * 1000,
 *     24 * 3600000, 24 * 60 * 60000, 1000 * 60 * 60 * 24 (any `_` spelling);
 *   - a local `const DAY_MS =`.
 * Comments are text like the rest: name the pattern in words in prose.
 *
 * The scanned set is DERIVED, as `time-day-cuts-one-home`: every
 * `.ts`/`.tsx`/`.js`/`.mjs` under `packages/<pkg>/src` and `apps/api/src`,
 * minus tests (`*.test.*`, `*.spec.*`, `__tests__`, `__fixtures__`),
 * declarations, the time home and the e2e test package.
 *
 * BASELINE (`time-durations-one-table.baseline.json`) = today's remaining
 * literals, EXACT (file -> count). RED when a count grows or a new file
 * appears, AND when a count shrinks without the baseline being lowered in
 * the same change: the list only shrinks. The groups move onto the table one
 * PR at a time (the plan's 117 constants and 48 SQL intervals come after).
 */
const BASELINE = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("./time-durations-one-table.baseline.json", import.meta.url)
    ),
    "utf8"
  )
) as Record<string, number>;

const N = String.raw`(?<![\w.])`;
const E = String.raw`(?![\w])`;
const LITERALS: Array<[string, RegExp]> = [
  ["a day in ms, typed", new RegExp(`${N}86_?400_?000${E}`, "g")],
  [
    "a day in ms, multiplied",
    new RegExp(
      String.raw`${N}24\s*\*\s*(?:60\s*\*\s*60\s*\*\s*1_?000|3_?600\s*\*\s*1_?000|3_?600_?000|60\s*\*\s*60_?000)${E}`,
      "g"
    ),
  ],
  [
    "a day in ms, multiplied",
    new RegExp(String.raw`${N}1_?000\s*\*\s*60\s*\*\s*60\s*\*\s*24${E}`, "g"),
  ],
  ["a local DAY_MS", /\bconst\s+DAY_MS\s*=/g],
];

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const TIME_HOME = "packages/types/src/time/";
const SKIPPED_PACKAGES = new Set(["test-e2e"]);
const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "__tests__",
  "__fixtures__",
]);
const SOURCE = /\.(?:[cm]?[jt]s|tsx)$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return SKIPPED_DIRS.has(name) ? [] : walk(path);
    }
    return SOURCE.test(name) && !TEST.test(name) && !name.endsWith(".d.ts")
      ? [path]
      : [];
  });
}

function scannedFiles(): string[] {
  const roots = readdirSync(join(REPO, "packages"))
    .filter((pkg) => !SKIPPED_PACKAGES.has(pkg))
    .map((pkg) => join(REPO, "packages", pkg, "src"))
    .concat(join(REPO, "apps", "api", "src"))
    .filter((dir) => existsSync(dir));
  return roots
    .flatMap(walk)
    .map((file) => relative(REPO, file).split(sep).join("/"))
    .filter((rel) => !rel.startsWith(TIME_HOME));
}

/** Hand-typed day lengths in `text`, by kind. */
function literalsIn(text: string): string[] {
  return LITERALS.flatMap(([what, re]) =>
    [...text.matchAll(re)].map(() => what)
  );
}

describe("a day's length is said in the durations table only", () => {
  it("each pattern sees a literal, in any spelling, and not the table's names", () => {
    expect(literalsIn("const x = 7 * 86_400_000;")).toEqual([
      "a day in ms, typed",
    ]);
    expect(literalsIn("Date.now() - 86400000")).toEqual(["a day in ms, typed"]);
    expect(
      literalsIn(
        "a = 24 * 60 * 60 * 1000; b = 24 * 3600 * 1000; c = 24 * 3_600_000; d = 24 * 60 * 60_000; e = 1000 * 60 * 60 * 24;"
      )
    ).toEqual([
      "a day in ms, multiplied",
      "a day in ms, multiplied",
      "a day in ms, multiplied",
      "a day in ms, multiplied",
      "a day in ms, multiplied",
    ]);
    expect(literalsIn("const DAY_MS = x;")).toEqual(["a local DAY_MS"]);
    expect(
      literalsIn(
        "import { DAY_MS } from '@synap-core/types/time'; n * DAY_MS; windowMs('hotRetention'); 186_400_000; 0.86400000; 124 * 3600000;"
      )
    ).toEqual([]);
  });

  it("the remaining literals are EXACTLY the baseline (it only shrinks)", () => {
    const files = scannedFiles();
    // The scan reaches the code it guards (a moved root reads nothing).
    expect(files.length).toBeGreaterThan(1000);
    for (const reached of [
      "packages/jobs/src/workers/hold-resume.ts",
      "packages/api/src/routers/system.ts",
      "apps/api/src/index.ts",
    ]) {
      expect(files).toContain(reached);
    }
    const found: Record<string, number> = {};
    for (const file of files) {
      const n = literalsIn(readFileSync(join(REPO, file), "utf8")).length;
      if (n > 0) found[file] = n;
    }
    // A new or grown entry: read the length from @synap-core/types/time
    // (DAY_MS, HOUR_MS, or a named window of DURATIONS). A shrunk or gone
    // entry: lower the baseline file in the same change.
    expect(found).toEqual(BASELINE);
  });
});
