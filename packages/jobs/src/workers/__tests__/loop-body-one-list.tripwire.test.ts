/**
 * TRIPWIRE — what a `loop` runs per item is ONE list
 * (`LOOP_BODY_NODE_TYPES`, `@synap-core/types/automations`), and both of its
 * readers keep to it (L-loop, plan df4792f8):
 *
 *  1. the executor's per-item `switch (childNode.type)` (the one whose default
 *     throws "is not supported inside a loop") has a `case` for EVERY member,
 *     and none for a type the list does not hold: a member with no case would
 *     be owned by the loop and then throw at run time; a case with no member
 *     would never be reached (the body walk stops at it);
 *  2. the save door's validator (`validate-flow.ts`, @synap/api) imports the
 *     list and declares no copy of its own (it once said "keep this array in
 *     sync with the executor by hand", and nothing held it).
 *
 * Source scans, with both ends pinned: the switch is the text between the
 * loop's `switch (childNode.type) {` and its "is not supported inside a loop"
 * default. What it cannot see: a case label built from a variable, and a
 * second per-item switch elsewhere (there is none today).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LOOP_BODY_NODE_TYPES } from "@synap-core/types/automations";

const EXECUTOR = fileURLToPath(
  new URL("../automation-executor.ts", import.meta.url)
);
const VALIDATOR = fileURLToPath(
  new URL(
    "../../../../api/src/services/automations/validate-flow.ts",
    import.meta.url
  )
);

/** The `case "<type>":` labels of the loop's per-item switch. */
export function loopSwitchCases(source: string): string[] {
  const start = source.indexOf("switch (childNode.type) {");
  const end = source.indexOf("is not supported inside a loop", start);
  if (start < 0 || end < 0) return [];
  return [...source.slice(start, end).matchAll(/case "([a-z_]+)":/g)].map(
    (m) => m[1]!
  );
}

describe("a loop's body is one list", () => {
  it("self-check: the scan reads a literal switch, and nothing outside it", () => {
    expect(
      loopSwitchCases(
        'case "early": x;\nswitch (childNode.type) {\n case "a": 1;\n case "b_c": {\n default: throw new Error("is not supported inside a loop");\n case "late":'
      )
    ).toEqual(["a", "b_c"]);
  });

  it("the executor has a case for every member of the list, and no other", () => {
    const cases = loopSwitchCases(readFileSync(EXECUTOR, "utf8"));
    // Non-vacuity: the switch is found and holds the long-standing members.
    expect(cases.length).toBeGreaterThanOrEqual(12);
    expect(cases).toContain("transform");
    expect([...new Set(cases)].sort()).toEqual(
      [...LOOP_BODY_NODE_TYPES].sort()
    );
  });

  it("the validator reads the list and keeps no copy", () => {
    const source = readFileSync(VALIDATOR, "utf8");
    expect(source).toMatch(
      /import \{[^}]*\bLOOP_BODY_NODE_TYPES\b[^}]*\} from "@synap-core\/types\/automations"/
    );
    expect(source).not.toMatch(/LOOP_BODY_NODE_TYPES\s*=\s*\[/);
  });
});
