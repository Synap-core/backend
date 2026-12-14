import { describe, expect, it } from "vitest";
import {
  dayRangeIn,
  isTimeZone,
  periodStartIn,
  shiftPeriodIn,
  startOfTodayIn,
  startOfWeekIn,
  timeZoneOr,
  todayInTimeZone,
} from "./index.js";

describe("isTimeZone: the one zone check", () => {
  it("takes IANA names", () => {
    for (const z of [
      "UTC",
      "Europe/Paris",
      "America/New_York",
      "America/Argentina/Buenos_Aires",
      "Etc/GMT+5",
      "Pacific/Honolulu",
    ]) {
      expect(isTimeZone(z), z).toBe(true);
    }
  });

  it("refuses an offset, an unknown name, a blank, a non-string", () => {
    // An offset reads as UTC+5 in Intl and UTC-5 in Postgres AT TIME ZONE.
    for (const z of ["+05:00", "-03:00", "Mars/Olympus", "", " ", "local"]) {
      expect(isTimeZone(z), JSON.stringify(z)).toBe(false);
    }
    expect(isTimeZone(null)).toBe(false);
    expect(isTimeZone(42)).toBe(false);
  });

  it("timeZoneOr falls back to UTC for what it refuses", () => {
    expect(timeZoneOr(" Europe/Paris ")).toBe("Europe/Paris");
    expect(timeZoneOr("+05:00")).toBe("UTC");
    expect(timeZoneOr(null)).toBe("UTC");
  });
});

describe("a Paris user's today at 23:30 local", () => {
  // 14 Dec 2026, 23:30 in Paris (UTC+1) = 22:30 UTC.
  const now = new Date("2026-12-14T22:30:00.000Z");

  it("is still 14 Dec in Paris, and starts at Paris midnight", () => {
    expect(todayInTimeZone("Europe/Paris", now)).toBe("2026-12-14");
    expect(startOfTodayIn("Europe/Paris", now).toISOString()).toBe(
      "2026-12-13T23:00:00.000Z"
    );
  });

  it("an hour later it is 15 Dec in Paris while UTC still says 14 Dec", () => {
    const later = new Date("2026-12-14T23:30:00.000Z");
    expect(todayInTimeZone("Europe/Paris", later)).toBe("2026-12-15");
    expect(todayInTimeZone("UTC", later)).toBe("2026-12-14");
    expect(startOfTodayIn("Europe/Paris", later).toISOString()).toBe(
      "2026-12-14T23:00:00.000Z"
    );
  });

  it("the week starts on Monday, Paris midnight", () => {
    // Monday 14 Dec 2026.
    expect(startOfWeekIn("Europe/Paris", now).toISOString()).toBe(
      "2026-12-13T23:00:00.000Z"
    );
    // Sunday 20 Dec, 23:30 Paris: still the week of Monday 14 Dec.
    expect(
      startOfWeekIn(
        "Europe/Paris",
        new Date("2026-12-20T22:30:00.000Z")
      ).toISOString()
    ).toBe("2026-12-13T23:00:00.000Z");
  });
});

describe("an all-day date west of UTC", () => {
  it("12 Dec in New York is [12-12T05:00Z, 12-13T05:00Z)", () => {
    expect(dayRangeIn("2026-12-12", "America/New_York")).toEqual({
      since: "2026-12-12T05:00:00.000Z",
      until: "2026-12-13T05:00:00.000Z",
    });
  });

  it("a Honolulu evening is the previous UTC calendar day's tail", () => {
    // 12 Dec 22:00 in Honolulu (UTC-10) = 13 Dec 08:00 UTC.
    const evening = new Date("2026-12-13T08:00:00.000Z");
    expect(todayInTimeZone("Pacific/Honolulu", evening)).toBe("2026-12-12");
    expect(startOfTodayIn("Pacific/Honolulu", evening).toISOString()).toBe(
      "2026-12-12T10:00:00.000Z"
    );
  });
});

describe("periods cut in a zone", () => {
  const tz = "Europe/Paris";

  it("a day, a week and a month start at local midnight", () => {
    const at = new Date("2026-12-14T22:30:00.000Z");
    expect(periodStartIn(at, "day", tz).toISOString()).toBe(
      "2026-12-13T23:00:00.000Z"
    );
    expect(periodStartIn(at, "week", tz).toISOString()).toBe(
      "2026-12-13T23:00:00.000Z"
    );
    expect(periodStartIn(at, "month", tz).toISOString()).toBe(
      "2026-11-30T23:00:00.000Z"
    );
  });

  it("shifts across a DST change and a year end", () => {
    // 29 Mar 2026: Paris moves from UTC+1 to UTC+2.
    expect(
      shiftPeriodIn(
        new Date("2026-03-28T12:00:00.000Z"),
        "day",
        1,
        tz
      ).toISOString()
    ).toBe("2026-03-28T23:00:00.000Z");
    expect(
      shiftPeriodIn(
        new Date("2026-03-29T12:00:00.000Z"),
        "day",
        1,
        tz
      ).toISOString()
    ).toBe("2026-03-29T22:00:00.000Z");
    expect(
      shiftPeriodIn(
        new Date("2026-12-14T12:00:00.000Z"),
        "month",
        1,
        tz
      ).toISOString()
    ).toBe("2026-12-31T23:00:00.000Z");
    expect(
      shiftPeriodIn(
        new Date("2026-01-10T12:00:00.000Z"),
        "month",
        -1,
        tz
      ).toISOString()
    ).toBe("2025-11-30T23:00:00.000Z");
    expect(
      shiftPeriodIn(
        new Date("2026-12-14T12:00:00.000Z"),
        "week",
        -1,
        tz
      ).toISOString()
    ).toBe("2026-12-06T23:00:00.000Z");
  });
});
