import { describe, expect, it } from "vitest";
import {
  isTimeRangePreset,
  onThisDayRanges,
  rangeEndIn,
  resolveRange,
  TIME_RANGE_PRESETS,
} from "./index.js";

const iso = (r: { from: Date; to: Date }) => [
  r.from.toISOString(),
  r.to.toISOString(),
];

describe("resolveRange: named ranges cut in the reader's zone", () => {
  // 14 Dec 2026, 00:30 in Paris = 13 Dec 23:30 UTC: the UTC day is still the 13th.
  const now = new Date("2026-12-13T23:30:00Z");

  it("today is the reader's day, not the server's", () => {
    expect(iso(resolveRange("today", "Europe/Paris", now))).toEqual([
      "2026-12-13T23:00:00.000Z",
      "2026-12-14T23:00:00.000Z",
    ]);
    expect(iso(resolveRange("today", "UTC", now))).toEqual([
      "2026-12-13T00:00:00.000Z",
      "2026-12-14T00:00:00.000Z",
    ]);
  });

  it("yesterday ends where today starts; the last N days count today", () => {
    const today = resolveRange("today", "Europe/Paris", now);
    const yesterday = resolveRange("yesterday", "Europe/Paris", now);
    expect(yesterday.to).toEqual(today.from);
    expect(iso(yesterday)[0]).toBe("2026-12-12T23:00:00.000Z");
    expect(iso(resolveRange("last-7-days", "Europe/Paris", now))).toEqual([
      "2026-12-07T23:00:00.000Z",
      "2026-12-14T23:00:00.000Z",
    ]);
    const last30 = resolveRange("last-30-days", "Europe/Paris", now);
    expect((last30.to.getTime() - last30.from.getTime()) / 86_400_000).toBe(30);
  });

  it("this week starts on Monday, this month on the 1st, in the zone", () => {
    // 14 Dec 2026 is a Monday in Paris (still Sunday the 13th in UTC).
    expect(iso(resolveRange("this-week", "Europe/Paris", now))[0]).toBe(
      "2026-12-13T23:00:00.000Z"
    );
    expect(iso(resolveRange("this-week", "UTC", now))[0]).toBe(
      "2026-12-07T00:00:00.000Z"
    );
    expect(iso(resolveRange("this-month", "Europe/Paris", now))[0]).toBe(
      "2026-11-30T23:00:00.000Z"
    );
  });

  it("a day across a DST change is that day, 23 or 25 hours", () => {
    const spring = new Date("2026-03-29T12:00:00Z");
    const r = resolveRange("today", "Europe/Paris", spring);
    expect((r.to.getTime() - r.from.getTime()) / 3_600_000).toBe(23);
  });

  it("every preset is at most 31 days wide (the wide happened cap)", () => {
    for (const p of TIME_RANGE_PRESETS) {
      const r = resolveRange(
        p,
        "Pacific/Kiritimati",
        new Date("2027-01-31T12:00:00Z")
      );
      expect(r.to.getTime() - r.from.getTime()).toBeLessThanOrEqual(
        31 * 86_400_000
      );
      expect(r.from.getTime()).toBeLessThan(r.to.getTime());
    }
  });

  it("knows its names and nothing else", () => {
    expect(isTimeRangePreset("last-7-days")).toBe(true);
    expect(isTimeRangePreset("on-this-day")).toBe(false);
    expect(isTimeRangePreset("forever")).toBe(false);
  });
});

describe("rangeEndIn: what a caller wrote, read in the zone", () => {
  it("a day as from starts it; a day as to includes it", () => {
    expect(
      rangeEndIn("2026-10-01", "from", "Europe/Paris")?.toISOString()
    ).toBe("2026-09-30T22:00:00.000Z");
    expect(rangeEndIn("2026-10-31", "to", "Europe/Paris")?.toISOString()).toBe(
      "2026-10-31T23:00:00.000Z"
    );
  });

  it("an instant stays as is; anything else is null", () => {
    expect(
      rangeEndIn("2026-10-01T08:00:00Z", "from", "Europe/Paris")?.toISOString()
    ).toBe("2026-10-01T08:00:00.000Z");
    expect(rangeEndIn("last tuesday", "from", "UTC")).toBeNull();
    expect(rangeEndIn("2026-13-45", "from", "UTC")).toBeNull();
  });
});

describe("onThisDayRanges: the same day in earlier months and years", () => {
  it("nearest first: 11 months, then 5 years, each one day in the zone", () => {
    const days = onThisDayRanges(
      "Europe/Paris",
      new Date("2026-12-14T09:00:00Z")
    );
    expect(days.map((d) => d.day)).toEqual([
      "2026-11-14",
      "2026-10-14",
      "2026-09-14",
      "2026-08-14",
      "2026-07-14",
      "2026-06-14",
      "2026-05-14",
      "2026-04-14",
      "2026-03-14",
      "2026-02-14",
      "2026-01-14",
      "2025-12-14",
      "2024-12-14",
      "2023-12-14",
      "2022-12-14",
      "2021-12-14",
    ]);
    expect(days[0]!.ago).toEqual({ unit: "month", n: 1 });
    expect(days[11]!.ago).toEqual({ unit: "year", n: 1 });
    expect(iso(days[0]!.range)).toEqual([
      "2026-11-13T23:00:00.000Z",
      "2026-11-14T23:00:00.000Z",
    ]);
  });

  it("a month with no such day is left out, never moved", () => {
    const days = onThisDayRanges("UTC", new Date("2026-03-31T09:00:00Z"), {
      months: 3,
      years: 0,
    });
    // February has no 31st; January does; December does.
    expect(days.map((d) => d.day)).toEqual(["2026-01-31", "2025-12-31"]);
    const leap = onThisDayRanges("UTC", new Date("2028-02-29T09:00:00Z"), {
      months: 0,
      years: 4,
    });
    expect(leap.map((d) => d.day)).toEqual(["2024-02-29"]);
  });
});
