import { describe, expect, it } from "vitest";
import {
  OUTPUT_RETIRED_REASON_LABELS,
  resolveRetiredReasonLabel,
} from "./index.js";

describe("resolveRetiredReasonLabel", () => {
  it("labels every retire reason", () => {
    expect(resolveRetiredReasonLabel("session_cancelled")).toBe(
      "Session cancelled"
    );
    expect(resolveRetiredReasonLabel("decision_resolved")).toBe(
      "Decided elsewhere"
    );
    expect(resolveRetiredReasonLabel("withdrawn")).toBe("Withdrawn");
    expect(resolveRetiredReasonLabel("session_ended")).toBe("Session ended");
    expect(resolveRetiredReasonLabel("not_asked")).toBe("Not asked by anyone");
    expect(resolveRetiredReasonLabel("param_supplied")).toBe(
      "Value already given"
    );
    // The question's own ends (plan b4e8769a §11.4).
    expect(resolveRetiredReasonLabel("lapsed")).toBe("No answer in time");
    expect(resolveRetiredReasonLabel("resolved")).toBe("Closed by itself");
    expect(resolveRetiredReasonLabel("merged")).toBe(
      "Merged into another question"
    );
    expect(resolveRetiredReasonLabel("answered_elsewhere")).toBe(
      "Answered elsewhere"
    );
    expect(resolveRetiredReasonLabel("dropped")).toBe("Dropped");
  });

  it("humanizes an unknown value instead of leaking it, and blanks absence", () => {
    expect(resolveRetiredReasonLabel("budget_exhausted")).toBe(
      "Budget exhausted"
    );
    expect(resolveRetiredReasonLabel(null)).toBe("");
    expect(Object.keys(OUTPUT_RETIRED_REASON_LABELS).length).toBeGreaterThan(0);
  });
});
