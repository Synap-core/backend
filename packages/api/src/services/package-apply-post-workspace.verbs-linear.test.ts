/**
 * Reading a flow refusal for the tools it names takes one pass over the
 * message, however long a node id in it is, and still tells a refusal for
 * missing tools alone from any other.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("./capabilities/create-from-definition.js", () => ({
  assertPackageKeysAllowed: async () => undefined,
  loadCapabilityTemplate: vi.fn(),
  createCapabilityFromDefinition: vi.fn(),
}));
vi.mock("./loops/create-from-definition.js", () => ({
  createLoopFromDefinition: vi.fn(),
}));
vi.mock("../routers/automations.js", () => ({
  automationsRouter: { createCaller: () => ({}) },
}));
vi.mock("../routers/hub-protocol/utils.js", () => ({
  createHubProtocolCallerContext: vi.fn(async () => ({})),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return { ...actual, db: {} };
});

import { refusedOnlyForVerbs } from "./package-apply-post-workspace.js";

// Generous for a cold CI runner.
const BUDGET_MS = 1000;

describe("a flow refusal is read in linear time", () => {
  it("reads a node id of 200,000 brackets within the budget", () => {
    const message = `Invalid automation flow: [${"[".repeat(200_000)} Capability node "x" references verb "v"`;
    const started = performance.now();
    expect(refusedOnlyForVerbs(message, ["v"])).toBe(false);
    expect(performance.now() - started).toBeLessThan(BUDGET_MS);
  });

  it("still names a refusal for missing tools alone", () => {
    const only =
      'Invalid automation flow: [list] Capability node "list" references verb "a_tool", which is not in the capability catalog.';
    expect(refusedOnlyForVerbs(only, ["a_tool"])).toBe(true);
    expect(refusedOnlyForVerbs(only, ["other"])).toBe(false);
    expect(refusedOnlyForVerbs(`${only} [x] something else`, ["a_tool"])).toBe(
      false
    );
  });
});
