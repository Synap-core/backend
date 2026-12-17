/**
 * The stored automation "A merged PR closes the findings it names" (founder
 * decision a74280cf; jobs `workers/__fixtures__/fixes-finding-automation.ts`)
 * passes the author-time flow gate the automation door runs, so storing it is
 * a proposal, never a refusal. Its `move_named` config is read by the ONE
 * reader the step uses; an unreadable one is refused here.
 */
import { describe, it, expect } from "vitest";
import { validateFlowDefinition } from "../../automations/validate-flow.js";
import { FIXES_FINDING_AUTOMATION } from "../../../../../jobs/src/workers/__fixtures__/fixes-finding-automation.js";

describe("the Fixes-finding automation card", () => {
  it("passes the author-time flow gate", () => {
    const r = validateFlowDefinition(FIXES_FINDING_AUTOMATION.flowDefinition);
    expect(r.errors).toEqual([]);
    expect(r.valid).toBe(true);
  });

  it("refuses a move_named step whose config cannot be read", () => {
    const broken = structuredClone(FIXES_FINDING_AUTOMATION.flowDefinition);
    const close = broken.nodes.find((n) => n.id === "close")!;
    (close.data as { config: Record<string, unknown> }).config.max = 500;
    (close.data as { config: Record<string, unknown> }).config.kinds = [];
    const r = validateFlowDefinition(broken);
    expect(r.valid).toBe(false);
    expect(r.errors).toEqual([
      expect.objectContaining({
        nodeId: "close",
        code: "move_named_bad_config",
        message: expect.stringMatching(/kinds.*max|max.*kinds/s),
      }),
    ]);
  });
});
