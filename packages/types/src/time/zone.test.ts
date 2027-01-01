import { describe, expect, it } from "vitest";
import {
  dayRangeIn,
  dueAtIn,
  dueDayIn,
  instantIn,
  isPastDueIn,
  isTimeZone,
  isWholeDayValue,
  periodStartIn,
  shiftPeriodIn,
  startsAtIn,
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

  it("a quarter and a year start at local midnight of their first day", () => {
    // 1 Apr 2027, 00:30 in Paris: after the DST change of 28 Mar (UTC+2).
    const q2 = new Date("2027-03-31T22:30:00.000Z");
    expect(periodStartIn(q2, "quarter", tz).toISOString()).toBe(
      "2027-03-31T22:00:00.000Z"
    );
    // Still 31 Mar in Paris (23:30, UTC+2): the first quarter, which began
    // in winter time.
    expect(
      periodStartIn(
        new Date("2027-03-31T21:30:00.000Z"),
        "quarter",
        tz
      ).toISOString()
    ).toBe("2026-12-31T23:00:00.000Z");
    expect(
      periodStartIn(
        new Date("2026-11-14T12:00:00.000Z"),
        "quarter",
        tz
      ).toISOString()
    ).toBe("2026-09-30T22:00:00.000Z");
    // 31 Dec, 23:30 in Paris is still this year; 1 Jan, 00:30 is the next.
    expect(
      periodStartIn(
        new Date("2026-12-31T22:30:00.000Z"),
        "year",
        tz
      ).toISOString()
    ).toBe("2025-12-31T23:00:00.000Z");
    expect(
      periodStartIn(
        new Date("2026-12-31T23:30:00.000Z"),
        "year",
        tz
      ).toISOString()
    ).toBe("2026-12-31T23:00:00.000Z");
  });

  it("shifts by quarters and years", () => {
    expect(
      shiftPeriodIn(
        new Date("2026-11-14T12:00:00.000Z"),
        "quarter",
        1,
        tz
      ).toISOString()
    ).toBe("2026-12-31T23:00:00.000Z");
    expect(
      shiftPeriodIn(
        new Date("2026-02-14T12:00:00.000Z"),
        "quarter",
        -1,
        tz
      ).toISOString()
    ).toBe("2025-09-30T22:00:00.000Z");
    expect(
      shiftPeriodIn(
        new Date("2026-06-14T12:00:00.000Z"),
        "year",
        -1,
        tz
      ).toISOString()
    ).toBe("2024-12-31T23:00:00.000Z");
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

describe("the due rule: a date is due at the end of its day in the owner's zone", () => {
  const iso = (ms: number | null) =>
    ms === null ? null : new Date(ms).toISOString();

  it("a Paris owner's task due 20 Dec is late from Paris's 21st, not UTC's", () => {
    expect(iso(dueAtIn("2026-12-20", "Europe/Paris"))).toBe(
      "2026-12-20T23:00:00.000Z"
    );
    expect(
      isPastDueIn(
        "2026-12-20",
        "Europe/Paris",
        new Date("2026-12-20T23:30:00+01:00")
      )
    ).toBe(false);
    expect(
      isPastDueIn(
        "2026-12-20",
        "Europe/Paris",
        new Date("2026-12-21T00:30:00+01:00")
      )
    ).toBe(true);
  });

  it("a Los Angeles owner's task due 20 Dec is not late at UTC's 21st", () => {
    expect(
      isPastDueIn(
        "2026-12-20",
        "America/Los_Angeles",
        new Date("2026-12-20T16:00:00Z")
      )
    ).toBe(false);
    // 21 Dec 03:00 UTC is still 20 Dec, 19:00, in Los Angeles.
    expect(
      isPastDueIn(
        "2026-12-20",
        "America/Los_Angeles",
        new Date("2026-12-21T03:00:00Z")
      )
    ).toBe(false);
    expect(iso(dueAtIn("2026-12-20", "America/Los_Angeles"))).toBe(
      "2026-12-21T08:00:00.000Z"
    );
  });

  it("a date written as UTC midnight stays a date, never an instant", () => {
    expect(isWholeDayValue("2026-12-20T00:00:00.000Z")).toBe(true);
    expect(dueAtIn("2026-12-20T00:00:00.000Z", "Europe/Paris")).toBe(
      dueAtIn("2026-12-20", "Europe/Paris")
    );
  });

  it("a timestamp is due at its instant, whatever the zone", () => {
    const at = "2026-12-20T10:00:00.000Z";
    expect(iso(dueAtIn(at, "Europe/Paris"))).toBe(at);
    expect(iso(dueAtIn(at, "America/Los_Angeles"))).toBe(at);
    expect(isPastDueIn(at, "UTC", new Date("2026-12-20T10:00:01Z"))).toBe(true);
  });

  it("a day a DST change shortens ends at the next local midnight", () => {
    // Paris springs forward on 29 Mar 2026: 28 Mar ends at 23:00 UTC.
    expect(iso(dueAtIn("2026-03-28", "Europe/Paris"))).toBe(
      "2026-03-28T23:00:00.000Z"
    );
    // ...and 29 Mar ends at 22:00 UTC (summer time).
    expect(iso(dueAtIn("2026-03-29", "Europe/Paris"))).toBe(
      "2026-03-29T22:00:00.000Z"
    );
  });

  it("anything that is not a date has no due moment; an unknown zone reads as UTC", () => {
    for (const v of [null, undefined, "", "soon", "2026-02-31", 42, {}]) {
      expect(dueAtIn(v, "Europe/Paris")).toBeNull();
    }
    expect(iso(dueAtIn("2026-12-20", "Mars/Olympus"))).toBe(
      "2026-12-21T00:00:00.000Z"
    );
  });

  it("dueDayIn: a date is its own day; a timestamp falls on a local day", () => {
    expect(dueDayIn("2026-12-20", "America/Los_Angeles")).toBe("2026-12-20");
    expect(dueDayIn("2026-12-20T23:30:00Z", "Europe/Paris")).toBe("2026-12-21");
    expect(dueDayIn("2026-12-20T23:30:00Z", "UTC")).toBe("2026-12-20");
    expect(dueDayIn("soon")).toBeNull();
  });
});

describe("THE ONE DATE RULE: a whole day, a deadline at its end, a trigger at its start", () => {
  const at = (v: number | null) =>
    v === null ? null : new Date(v).toISOString();

  it("a whole day is the day alone, or that day at midnight with no or a zero offset; nothing looser", () => {
    for (const v of [
      "2026-12-20",
      "2026-12-20T00:00",
      "2026-12-20T00:00:00",
      "2026-12-20T00:00:00.000Z",
      "2026-12-20T00:00:00+00:00",
      " 2026-12-20 ",
    ]) {
      expect(isWholeDayValue(v), v).toBe(true);
    }
    for (const v of [
      "2026-12-20 junk",
      "2026-12-20T00:00:00+01:00",
      "2026-12-20T09:00:00Z",
      "soon",
    ]) {
      expect(isWholeDayValue(v), v).toBe(false);
    }
  });

  it("a DEADLINE falls due at the END of the owner's day; a TRIGGER fires at its START", () => {
    expect(at(dueAtIn("2026-11-24", "Pacific/Auckland"))).toBe(
      "2026-11-24T11:00:00.000Z"
    );
    expect(at(startsAtIn("2026-11-24", "Pacific/Auckland"))).toBe(
      "2026-11-23T11:00:00.000Z"
    );
    expect(at(startsAtIn("2026-11-24T00:00:00.000Z", "Pacific/Auckland"))).toBe(
      "2026-11-23T11:00:00.000Z"
    );
    expect(startsAtIn("2026-02-31", "UTC")).toBeNull();
    // An instant is that instant for both.
    const t = "2026-11-24T09:00:00+10:00";
    expect(at(startsAtIn(t, "Pacific/Auckland"))).toBe(at(dueAtIn(t, "UTC")));
  });

  it("a time with no offset is the OWNER's wall clock, never the server's", () => {
    expect(at(instantIn("2026-11-24T09:00", "Pacific/Auckland"))).toBe(
      "2026-11-23T20:00:00.000Z"
    );
    expect(at(instantIn("2026-11-24T09:00:30.250", "Europe/Paris"))).toBe(
      "2026-11-24T08:00:30.250Z"
    );
    expect(at(instantIn("2026-11-24T09:00", "Not/AZone"))).toBe(
      "2026-11-24T09:00:00.000Z"
    );
    expect(at(dueAtIn("2026-11-24T09:00", "Europe/Paris"))).toBe(
      "2026-11-24T08:00:00.000Z"
    );
    expect(instantIn("2026-11-24T25:00", "UTC")).toBeNull();
  });

  it("daylight saving (T3): a skipped time moves on by the gap, a repeated one is its first", () => {
    // Paris skips 02:00-03:00 on 29 March 2026: 02:30 is read as 03:30 CEST.
    expect(at(instantIn("2026-03-29T02:30", "Europe/Paris"))).toBe(
      "2026-03-29T01:30:00.000Z"
    );
    // Paris repeats 02:00-03:00 on 25 October 2026: 02:30 is the first (CEST).
    expect(at(instantIn("2026-10-25T02:30", "Europe/Paris"))).toBe(
      "2026-10-25T00:30:00.000Z"
    );
  });
});
