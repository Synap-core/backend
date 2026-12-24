/**
 * PARITY TRIPWIRE: every key a plan's `create_workspace` step may carry
 * (`WORKSPACE_STEP_KEYS`, what the validator lets through) must reach the
 * workspace caller's input through `materializeCompositeGraph`. A key the
 * validator accepts but the apply drops is a plan that reads "valid" and
 * silently loses data on approval (description and relationDefs once did).
 *
 * Reachability, not shape: the real materializer runs with a recording caller.
 * The key list is the exported set; the fixture only supplies a value per key,
 * and a key with no fixture value fails loudly so a new key cannot go unchecked.
 */
import { describe, expect, it, vi } from "vitest";
import {
  materializeCompositeGraph,
  type WorkspaceCreateCaller,
} from "./materialize-composite.js";
import { WORKSPACE_STEP_KEYS } from "../services/capture-agent/capture-plan.js";

const WS = "11111111-1111-4111-8111-111111111111";

/** A non-empty value per step key (the materializer forwards only non-empty ones). */
const VALUE_FOR_KEY: Record<string, unknown> = {
  op: "create_workspace",
  ref: "ws",
  name: "Acquisitions",
  description: "Where targets are worked",
  relationDefs: [{ slug: "acquires", displayName: "Acquires" }],
};

describe("create_workspace step keys reach the workspace caller", () => {
  it("has a fixture value for every accepted key", () => {
    const missing = [...WORKSPACE_STEP_KEYS].filter(
      (k) => !(k in VALUE_FOR_KEY)
    );
    expect(missing).toEqual([]);
  });

  it("forwards every accepted key except `op` to the caller input", async () => {
    const create = vi.fn(async () => ({ id: WS, linked: false }));
    const workspaceCaller: WorkspaceCreateCaller = { create };
    const step = Object.fromEntries(
      [...WORKSPACE_STEP_KEYS].map((k) => [k, VALUE_FOR_KEY[k]])
    );
    await materializeCompositeGraph(
      [step] as unknown as Parameters<typeof materializeCompositeGraph>[0],
      { create: vi.fn() },
      { create: vi.fn() },
      undefined,
      { workspaceCaller }
    );
    expect(create).toHaveBeenCalledTimes(1);
    const input = (create.mock.calls[0] as unknown[])[0] as Record<
      string,
      unknown
    >;
    const dropped = [...WORKSPACE_STEP_KEYS].filter(
      (k) => k !== "op" && !(k in input)
    );
    expect(dropped).toEqual([]);
  });
});
