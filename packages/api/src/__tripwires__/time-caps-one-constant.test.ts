import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * TRIPWIRE: a time door's window cap is THE time caps (`TIME_READ_CAPS` in
 * `@synap-core/types/cell-bridge`, the founder's ladder, 14 Dec 2026), never a
 * number of its own.
 *
 * Before (research map, session 9c36edea): ten caps written in ten places
 * (93 days in the window, its Hub text and its MCP text; 366 in each kind's
 * board and flow `windowDays`, five copies), so a change of the ladder moved
 * some doors and not others.
 *
 * The scanned set is DERIVED: every non-test source of `packages/api/src` and
 * `packages/types/src`. A window cap is seen as a ladder value (31, 93, 366)
 * written as a `windowDays` bound, a `days` input's `.max(...)`, or a refusal
 * text "at most N days" / "spans at most N". Not seen: other ledgers' caps
 * (key lifetimes, the 53-week heat grid, throughput bucket counts), which are
 * not a time window's width.
 */
const ROOTS = ["..", "../../../types/src"].map((rel) =>
  fileURLToPath(new URL(rel, import.meta.url))
);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" || name === "__fixtures__"
        ? []
        : sources(path);
    }
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const LADDER = "(?:31|93|366)";
const PATTERNS: Array<[string, RegExp]> = [
  ["windowDays bound", new RegExp(`windowDays[^\\n]*\\b${LADDER}\\b`)],
  [
    "days input .max",
    new RegExp(
      `days: z\\.(?:coerce\\.)?number\\(\\)[^\\n]*\\.max\\(${LADDER}\\)`
    ),
  ],
  ["refusal text", new RegExp(`at most ${LADDER} days`)],
  ["refusal text", /spans at most \d/],
];

describe("every time door reads its cap from TIME_READ_CAPS", () => {
  it("no source writes a window cap of its own", () => {
    const files = ROOTS.flatMap(sources);
    // The scan reaches the doors it guards (a moved root reads nothing).
    expect(
      files.some((f) => f.endsWith("time-window/read-time-window.ts"))
    ).toBe(true);
    expect(files.some((f) => f.endsWith("cell-bridge/time-reads.ts"))).toBe(
      true
    );
    const hits = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, i) =>
          PATTERNS.filter(([, re]) => re.test(line)).map(
            ([what]) => `${file}:${i + 1} (${what}): ${line.trim()}`
          )
        )
    );
    expect(hits).toEqual([]);
  });
});
