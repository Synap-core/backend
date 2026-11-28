import { describe, it, expect } from "vitest";
import { resolvePlanStepOutcomeLabel } from "./index.js";

describe("resolvePlanStepOutcomeLabel — a step of Approve the plan", () => {
  it("names a step the pod refused, in English and French", () => {
    expect(resolvePlanStepOutcomeLabel("failed")).toBe("Not approved");
    expect(resolvePlanStepOutcomeLabel("failed", { locale: "fr" })).toBe(
      "Non approuvée"
    );
  });

  it("gives no step word to the outcomes the surfaces count themselves", () => {
    // A word here would be a second one beside the surfaces' own sentences.
    for (const outcome of ["applied", "queued", "not_attempted"] as const) {
      expect(resolvePlanStepOutcomeLabel(outcome), outcome).toBeNull();
    }
  });
});
