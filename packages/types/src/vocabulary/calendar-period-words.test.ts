/** A calendar period's name, as the New goal form offers it, EN and FR. */
import { describe, expect, it } from "vitest";
import { CALENDAR_PERIOD_LABELS, resolveCalendarPeriodLabel } from "./index.js";

describe("resolveCalendarPeriodLabel", () => {
  it("names every period, in English and in French", () => {
    for (const [period, label] of Object.entries(CALENDAR_PERIOD_LABELS)) {
      expect(resolveCalendarPeriodLabel(period, { locale: "en" })).toBe(label);
    }
    expect(resolveCalendarPeriodLabel("month", { locale: "fr" })).toBe("Mois");
    expect(resolveCalendarPeriodLabel("quarter", { locale: "fr" })).toBe(
      "Trimestre"
    );
  });

  it("humanizes a token it does not know, and says nothing of none", () => {
    expect(resolveCalendarPeriodLabel("fortnight")).toBe("Fortnight");
    expect(resolveCalendarPeriodLabel(null)).toBe("");
  });
});
