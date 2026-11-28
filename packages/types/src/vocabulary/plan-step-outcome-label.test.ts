import { describe, it, expect } from "vitest";
import { resolvePlanStepOutcomeLabel } from "./index.js";

describe("resolvePlanStepOutcomeLabel — a step of Approve the plan", () => {
  it("names a step the pod refused, in English and French", () => {
    expect(resolvePlanStepOutcomeLabel("failed")).toBe("Not approved");
    expect(resolvePlanStepOutcomeLabel("failed", { locale: "fr" })).toBe(
      "Non approuvée"
    );
  });

  it("humanizes any other outcome, never leaks it; none is empty", () => {
    expect(resolvePlanStepOutcomeLabel("not_attempted")).toBe("Not attempted");
    expect(resolvePlanStepOutcomeLabel(null)).toBe("");
  });
});
