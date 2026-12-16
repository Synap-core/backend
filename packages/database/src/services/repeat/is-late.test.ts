/**
 * ONE due rule (time plan T-clock-adopt): a repeating item is "past due" in
 * exactly the moments the status watcher calls the same thing "late". Both ask
 * `isPastDueIn` (`@synap-core/types/time`): a date at the end of its day in
 * the owner's zone, a timestamp at its instant. DB-free.
 */
import { describe, expect, it } from "vitest";
import { dateSignalOf } from "@synap-core/types/lifecycle";
import { isLate } from "./create-next-occurrence.js";

const CASES: Array<[due: string, zone: string, now: string]> = [
  ["2026-12-20", "Europe/Paris", "2026-12-20T23:30:00+01:00"],
  ["2026-12-20", "Europe/Paris", "2026-12-21T00:30:00+01:00"],
  ["2026-12-20", "America/Los_Angeles", "2026-12-20T16:00:00Z"],
  ["2026-12-20", "America/Los_Angeles", "2026-12-21T03:00:00Z"],
  ["2026-12-20", "America/Los_Angeles", "2026-12-21T08:00:00Z"],
  ["2026-12-20T00:00:00.000Z", "Europe/Paris", "2026-12-20T23:30:00Z"],
  ["2026-12-20T10:00:00.000Z", "UTC", "2026-12-20T09:00:00Z"],
  ["2026-12-20T10:00:00.000Z", "UTC", "2026-12-20T12:00:00Z"],
  ["2026-12-20T10:00:00.000Z", "Asia/Tokyo", "2026-12-20T12:00:00Z"],
];

describe("isLate (repeat) and the watcher's late: one rule", () => {
  it.each(CASES)("%s in %s at %s", (due, zone, now) => {
    const at = new Date(now);
    const watcherLate =
      dateSignalOf(due, at.getTime(), zone)?.signal === "late";
    expect(isLate(due, zone, at)).toBe(watcherLate);
  });

  it("a Paris owner's item due 20 Dec is past due only after Paris's 20th", () => {
    expect(
      isLate(
        "2026-12-20",
        "Europe/Paris",
        new Date("2026-12-20T23:30:00+01:00")
      )
    ).toBe(false);
    expect(
      isLate(
        "2026-12-20",
        "Europe/Paris",
        new Date("2026-12-21T00:30:00+01:00")
      )
    ).toBe(true);
  });

  it("a timed item is past due once its instant passed, not at the end of its day", () => {
    expect(
      isLate(
        "2026-12-20T10:00:00.000Z",
        "UTC",
        new Date("2026-12-20T12:00:00Z")
      )
    ).toBe(true);
  });
});
