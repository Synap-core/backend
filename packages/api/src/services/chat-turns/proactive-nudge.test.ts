import { describe, expect, it } from "vitest";
import { resolveNudgeDensity } from "./proactive-nudge.js";

describe("resolveNudgeDensity", () => {
  it("maps the pod's low/medium/high to the hub's minimal/balanced/proactive", () => {
    expect(resolveNudgeDensity(undefined, "low")).toBe("minimal");
    expect(resolveNudgeDensity(undefined, "medium")).toBe("balanced");
    expect(resolveNudgeDensity(undefined, "high")).toBe("proactive");
  });
  it("the workspace value wins over the pod value", () => {
    expect(resolveNudgeDensity("minimal", "high")).toBe("minimal");
  });
  it("ignores unknown values", () => {
    expect(resolveNudgeDensity("weird", "nope")).toBeUndefined();
    expect(resolveNudgeDensity(undefined, undefined)).toBeUndefined();
  });
});
