import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  DURATIONS,
  HOUR_MS,
  MINUTE_MS,
  WEEK_MS,
  durationMs,
  windowMs,
} from "./index.js";

describe("the durations table", () => {
  it("the units", () => {
    expect(MINUTE_MS).toBe(60_000);
    expect(HOUR_MS).toBe(3_600_000);
    expect(DAY_MS).toBe(24 * HOUR_MS);
    expect(WEEK_MS).toBe(7 * DAY_MS);
  });
  it("a duration sums its units", () => {
    expect(durationMs({})).toBe(0);
    expect(durationMs({ days: 1, hours: 2, minutes: 3, seconds: 4 })).toBe(
      DAY_MS + 2 * HOUR_MS + 3 * MINUTE_MS + 4_000
    );
  });
  it("the founder's windows, by name (T5: 30 days; T6: 90 days)", () => {
    expect(DURATIONS.historyReadWindow).toEqual({ days: 30 });
    expect(windowMs("hotRetention")).toBe(90 * DAY_MS);
    expect(windowMs("holdResumeOffMaxGap")).toBe(26 * HOUR_MS);
  });
  it("the wait floor polls are slow safety nets (pollers plan Q1)", () => {
    expect(windowMs("sessionWaitFallbackPoll")).toBe(30_000);
    expect(windowMs("conversationWaitFallbackPoll")).toBe(MINUTE_MS);
  });
});
