/**
 * Every step type the executor runs is classified for the dry run: either it
 * is PREVIEWED (it writes, waits, starts something or reaches outside) or it
 * RUNS (it only reads or computes). A step type in neither set would run for
 * real inside a dry run, so a new type added to the executor without a
 * classification fails here.
 *
 * The set is DERIVED twice, never typed out: from the node-type lists the
 * AI-dispatch guardrails classify (`@synap-core/types/automations`, itself
 * compile-time exhaustive over the node union) and from the `case` labels of
 * the executor's own dispatch switch (read from its source).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  AI_DISPATCH_NODE_TYPES,
  NON_AI_DISPATCH_NODE_TYPES,
} from "@synap-core/types/automations";
import {
  PREVIEWED_NODE_TYPES,
  READ_ONLY_NODE_TYPES,
} from "../automation-dry-run.js";

const EXECUTOR = fileURLToPath(
  new URL("../automation-executor.ts", import.meta.url)
);

/** The `case "x":` labels of the executor's main `switch (node.type)`. */
function executorCaseLabels(): string[] {
  const src = readFileSync(EXECUTOR, "utf8");
  const start = src.indexOf("switch (node.type) {");
  const end = src.indexOf("// Step succeeded", start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const body = src.slice(start, end);
  // Loop-body labels sit in the same span; they are a subset of node types.
  return [...body.matchAll(/case "([a-z_]+)":/g)].map((m) => m[1]!);
}

describe("every step type is classified for the dry run", () => {
  const classified = new Set([
    ...PREVIEWED_NODE_TYPES,
    ...READ_ONLY_NODE_TYPES,
  ]);

  it("the two sets do not overlap", () => {
    for (const t of PREVIEWED_NODE_TYPES) {
      expect(READ_ONLY_NODE_TYPES.has(t), t).toBe(false);
    }
  });

  it("covers every node type of the flow contract", () => {
    const all = [...AI_DISPATCH_NODE_TYPES, ...NON_AI_DISPATCH_NODE_TYPES];
    expect(all.length).toBeGreaterThan(20);
    for (const t of all) expect(classified.has(t), t).toBe(true);
    // …and names none that the contract lacks.
    for (const t of classified) expect(all, t).toContain(t);
  });

  it("covers every case of the executor's dispatch switch", () => {
    const labels = executorCaseLabels();
    expect(labels.length).toBeGreaterThan(15);
    for (const t of labels) expect(classified.has(t), t).toBe(true);
  });

  it("previews every AI dispatch and every step that reaches outside", () => {
    for (const t of AI_DISPATCH_NODE_TYPES) {
      expect(PREVIEWED_NODE_TYPES.has(t), t).toBe(true);
    }
    for (const t of ["fetch", "output", "skill", "capability", "delay"]) {
      expect(PREVIEWED_NODE_TYPES.has(t), t).toBe(true);
    }
  });
});
