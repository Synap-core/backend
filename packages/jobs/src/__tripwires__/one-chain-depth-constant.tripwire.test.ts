/**
 * TRIPWIRE — ONE chain-depth cap (reactions plan R1, goal "One automation
 * model"): `MAX_AUTOMATION_CHAIN_DEPTH` (`@synap-core/types/automations`).
 *
 * Three copies of "3" used to cap one chain: the reactions engine
 * (`MAX_REACTION_DEPTH = 3`), the automation matcher (`MAX_CHAIN_DEPTH = 3`)
 * and, one link inside them, the agent wake (`AGENT_WAKE_MAX_CHAIN_DEPTH = 2`).
 * Raise one and a chain stops at a different depth depending on which engine
 * carries it. Each now derives from the one constant.
 *
 * Scans every non-test source file of the jobs and events packages (derived,
 * not hand-listed), comments stripped, for a NUMERIC depth cap: a name with
 * `depth` in it given a positive number (`const MAX_X_DEPTH = 3`,
 * `maxDepth: 4`), or a depth compared with a positive number
 * (`chainDepth >= 2`, `3 <= depth`). Zero is not a cap: a fresh chain starts
 * at `chainDepth: 0`.
 *
 * WHAT IT DOES NOT SEE: a cap held under a name without `depth` in it
 * (`const HOPS = 3`), or an expression that does not begin with a number
 * (`(2) + 1`). It sees the shape every copy so far had, the sub-automation
 * nesting cap (`currentChainDepth >= 5`, the executor) included.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" ||
        name === "dist" ||
        name === "__tests__" ||
        name === "__tripwires__"
        ? []
        : sources(path);
    }
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

const DEPTH = String.raw`\w*(?:[Dd]epth|DEPTH)\w*`;
const POSITIVE = String.raw`[1-9]\d*`;
/** A depth-named binding or key given a positive number. */
const ASSIGNED = new RegExp(
  String.raw`\b${DEPTH}\s*(?::\s*number\s*)?[=:]\s*${POSITIVE}\b`
);
/** A depth compared with a positive number, either side. */
const COMPARED = new RegExp(
  String.raw`(?:\b${DEPTH}\s*(?:>=|<=|===|!==|==|!=|>|<)\s*${POSITIVE}\b)|(?:\b${POSITIVE}\s*(?:>=|<=|===|!==|==|!=|>|<)\s*[\w.?]*(?:[Dd]epth|DEPTH))`
);
const isCap = (line: string) => ASSIGNED.test(line) || COMPARED.test(line);

describe("one chain-depth cap (reactions plan R1)", () => {
  it("SELF-CHECK: the patterns see every shape a copy has had, and only those", () => {
    // The three copies this PR removed.
    expect(isCap("export const MAX_REACTION_DEPTH = 3;")).toBe(true);
    expect(isCap("const MAX_CHAIN_DEPTH = 3;")).toBe(true);
    expect(isCap("export const AGENT_WAKE_MAX_CHAIN_DEPTH = 2;")).toBe(true);
    // A cap hidden in a comparison or a config key.
    expect(isCap("if (chain.chainDepth >= 2) {")).toBe(true);
    expect(isCap("if (3 <= cause.depth) return;")).toBe(true);
    expect(isCap("const opts = { maxDepth: 4 };")).toBe(true);
    expect(isCap("              if (currentChainDepth >= 5) {")).toBe(true);
    expect(isCap("const SUB_DEPTH = 3 + 2;")).toBe(true);
    // What is NOT a cap.
    expect(isCap("const MAX_CHAIN_DEPTH = MAX_AUTOMATION_CHAIN_DEPTH;")).toBe(
      false
    );
    expect(
      isCap(
        "export const AGENT_WAKE_MAX_CHAIN_DEPTH = MAX_AUTOMATION_CHAIN_DEPTH - 1;"
      )
    ).toBe(false);
    expect(isCap("          chainDepth: 0,")).toBe(false);
    expect(isCap("        chainDepth: currentDepth + 1,")).toBe(false);
    expect(isCap("    depth: (source.cause?.depth ?? 0) + 1,")).toBe(false);
    expect(isCap("  if (currentDepth >= MAX_CHAIN_DEPTH) {")).toBe(false);
    expect(
      isCap(
        "const SUB_AUTOMATION_MAX_CHAIN_DEPTH = MAX_AUTOMATION_CHAIN_DEPTH + 2;"
      )
    ).toBe(false);
  });

  const files = ["jobs/src", "events/src"].flatMap((d) =>
    sources(join(PACKAGES, d))
  );

  it("NON-VACUITY: the scan reads both packages and the three former copies", () => {
    expect(files.length).toBeGreaterThan(100);
    const rel = files.map((f) => relative(PACKAGES, f));
    expect(rel).toContain("jobs/src/utils/reactions.ts");
    expect(rel).toContain("jobs/src/workers/automation-trigger-matcher.ts");
    expect(rel).toContain("jobs/src/utils/agent-wake.ts");
    expect(rel).toContain("events/src/side-effects.ts");
  });

  it("no numeric chain-depth cap outside MAX_AUTOMATION_CHAIN_DEPTH", () => {
    const caps = files.flatMap((f) =>
      stripComments(readFileSync(f, "utf8"), "ts")
        .split("\n")
        .flatMap((line, i) =>
          isCap(line)
            ? [`${relative(PACKAGES, f)}:${i + 1}: ${line.trim()}`]
            : []
        )
    );
    expect(
      caps,
      "A second numeric depth cap lets one chain stop at different depths depending on which engine carries it. Import MAX_AUTOMATION_CHAIN_DEPTH (@synap-core/types/automations), or define a stricter bound relative to it (AGENT_WAKE_MAX_CHAIN_DEPTH)."
    ).toEqual([]);
  });

  it("the three bounds derive from the one constant (values, not text)", async () => {
    const { MAX_AUTOMATION_CHAIN_DEPTH } =
      await import("@synap-core/types/automations");
    const { MAX_REACTION_DEPTH } = await import("../utils/reactions.js");
    const { AGENT_WAKE_MAX_CHAIN_DEPTH } =
      await import("../utils/agent-wake.js");
    expect(MAX_REACTION_DEPTH).toBe(MAX_AUTOMATION_CHAIN_DEPTH);
    expect(AGENT_WAKE_MAX_CHAIN_DEPTH).toBe(MAX_AUTOMATION_CHAIN_DEPTH - 1);
  });
});
