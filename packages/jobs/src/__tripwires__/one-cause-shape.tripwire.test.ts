/**
 * TRIPWIRE — ONE cause shape (reactions plan R1, goal "One automation
 * model"): why a move or a run happened is `TransitionCause`
 * (`@synap-core/types/lifecycle`). An automation's hop is the same record; on
 * the wire it keeps its older names, declared ONCE as `AutomationChainCause`
 * beside it and read as a cause through `causeOfAutomationChain`.
 *
 * Before: the automation chain (`automationRunId, automationId, chainDepth,
 * rootRunId, chainAutomationIds`) was declared inline eleven times across
 * types, events, jobs and api, each a free-standing copy a change could miss.
 *
 * Scans every non-test source file of every package and app folder (derived,
 * not hand-listed), comments stripped, for a TYPE that declares `chainDepth`
 * (`chainDepth: number`, `chainDepth?: number`) and expects exactly the cause
 * record's file. A new chain type composes the record
 * (`AutomationChainCause & { … }`, `Required<AutomationChainCause>`) instead.
 *
 * WHAT IT DOES NOT SEE: a runtime validator (`chainDepth: z.number()`, the
 * facet doors' `AUTOMATION_CONTEXT_INPUT`): that one is pinned to the record
 * both ways at compile time in `api/src/routers/entities/helpers.ts`. Nor a
 * cause copied under other names (`hops: number`).
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" ||
        name === "dist" ||
        name === ".next" ||
        name === "__tests__" ||
        name === "__tripwires__" ||
        name === "__fixtures__"
        ? []
        : sources(path);
    }
    return /\.tsx?$/.test(name) &&
      !/\.d\.ts$/.test(name) &&
      !/\.(test|spec)\.tsx?$/.test(name) &&
      !/\.fixtures?\.ts$/.test(name)
      ? [path]
      : [];
  });
}

/** Every package and app folder, derived from the folders that exist. */
function sourceRoots(): string[] {
  return ["packages", "apps"].flatMap((top) =>
    readdirSync(join(ROOT, top))
      .map((name) => join(ROOT, top, name))
      .filter((dir) => statSync(dir).isDirectory())
  );
}

/** A type member `chainDepth` (optional or not) typed as a number. */
const DECLARES_CHAIN_DEPTH = /\bchainDepth\??\s*:\s*number\b/;

const RECORD = "packages/types/src/lifecycle/index.ts";

describe("one cause shape (reactions plan R1)", () => {
  it("SELF-CHECK: the pattern sees a declared chainDepth, and no value or validator", () => {
    expect(DECLARES_CHAIN_DEPTH.test("    chainDepth: number;")).toBe(true);
    expect(DECLARES_CHAIN_DEPTH.test("          chainDepth?: number;")).toBe(
      true
    );
    // A value written into a payload is not a type.
    expect(DECLARES_CHAIN_DEPTH.test("          chainDepth: 0,")).toBe(false);
    expect(
      DECLARES_CHAIN_DEPTH.test("        chainDepth: currentDepth + 1,")
    ).toBe(false);
    // The validator is pinned at compile time instead (see the header).
    expect(DECLARES_CHAIN_DEPTH.test("    chainDepth: z.number(),")).toBe(
      false
    );
  });

  const roots = sourceRoots();
  const files = roots.flatMap(sources);

  it("NON-VACUITY: the scan reads every package and app, the record included", () => {
    const rel = roots.map((r) => relative(ROOT, r));
    for (const pkg of [
      "packages/types",
      "packages/events",
      "packages/jobs",
      "packages/api",
      "packages/database",
      "apps/api",
      "apps/pod-admin",
    ]) {
      expect(rel).toContain(pkg);
    }
    expect(existsSync(join(ROOT, RECORD))).toBe(true);
    expect(files.length).toBeGreaterThan(1000);
    expect(files.map((f) => relative(ROOT, f))).toContain(RECORD);
  });

  it("only the cause record declares chainDepth", () => {
    const declaring = files
      .filter((f) =>
        DECLARES_CHAIN_DEPTH.test(stripComments(readFileSync(f, "utf8"), "ts"))
      )
      .map((f) => relative(ROOT, f));
    expect(
      declaring,
      "A second chain type is a second cause shape. Compose the record instead: AutomationChainCause (`Required<AutomationChainCause> & { … }`), read as a TransitionCause through causeOfAutomationChain (@synap-core/types/lifecycle)."
    ).toEqual([RECORD]);
  });
});
