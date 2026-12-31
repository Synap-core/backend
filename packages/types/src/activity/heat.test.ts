import { describe, expect, it } from "vitest";
import {
  ACTIVITY_DAILY_MAX_DAYS,
  ACTIVITY_MONTH_MIN_WEEKS,
  ACTIVITY_RAMP_FLOOR,
  type ActivityScope,
  activityScopeFilter,
  checkActivityRamp,
  encodeActivityScope,
  parseActivityScope,
  resolveActivityRamp,
  activityCellLabel,
  activityCountLabel,
  activityDayHeading,
  activityDayWords,
  activityMonthWord,
  activityDayRange,
  activityHeatSummary,
  activityLevel,
  activityThresholds,
  activityWindow,
  buildActivityHeat,
  calendarDayIn,
  isValidTimeZone,
  todayInTimeZone,
} from "./index.js";

const ms = (iso: string) => Date.parse(iso);

describe("activityDayRange — a day's instants in the viewer's zone", () => {
  it("is local midnight to local midnight (Pacific/Auckland, +13 in October)", () => {
    expect(activityDayRange("2026-10-03", "Pacific/Auckland")).toEqual({
      since: "2026-10-02T11:00:00.000Z",
      until: "2026-10-03T11:00:00.000Z",
    });
  });

  it("puts 23:30 on the day and 00:30 on the next (Auckland)", () => {
    const day = activityDayRange("2026-10-03", "Pacific/Auckland");
    const lateNight = ms("2026-10-03T10:30:00Z"); // 23:30 NZDT, Oct 3
    const pastMidnight = ms("2026-10-03T11:30:00Z"); // 00:30 NZDT, Oct 4
    expect(lateNight >= ms(day.since) && lateNight < ms(day.until)).toBe(true);
    expect(pastMidnight < ms(day.until)).toBe(false);
    expect(calendarDayIn(lateNight, "Pacific/Auckland")).toBe("2026-10-03");
    expect(calendarDayIn(pastMidnight, "Pacific/Auckland")).toBe("2026-10-04");
  });

  it("a spring-forward day is 23 hours (Europe/Paris, 2026-03-29)", () => {
    const r = activityDayRange("2026-03-29", "Europe/Paris");
    expect(r.since).toBe("2026-03-28T23:00:00.000Z");
    expect(r.until).toBe("2026-03-29T22:00:00.000Z");
    expect(ms(r.until) - ms(r.since)).toBe(23 * 3600_000);
  });

  it("a fall-back day is 25 hours (America/New_York, 2026-11-01)", () => {
    const r = activityDayRange("2026-11-01", "America/New_York");
    expect(ms(r.until) - ms(r.since)).toBe(25 * 3600_000);
  });

  it("a day whose midnight DST skips starts at the jump (America/Santiago, 2026-09-06)", () => {
    const r = activityDayRange("2026-09-06", "America/Santiago");
    // 00:00 -04 never happens: the clock reads 01:00 -03 at 04:00Z.
    expect(r.since).toBe("2026-09-06T04:00:00.000Z");
    expect(calendarDayIn(ms(r.since), "America/Santiago")).toBe("2026-09-06");
    expect(calendarDayIn(ms(r.since) - 1, "America/Santiago")).toBe(
      "2026-09-05"
    );
  });

  it("consecutive days tile with no gap and no overlap", () => {
    for (const tz of [
      "UTC",
      "Europe/Paris",
      "America/Santiago",
      "Asia/Kolkata",
    ]) {
      let d = "2026-03-20";
      for (let i = 0; i < 200; i++) {
        const next = new Date(ms(`${d}T12:00:00Z`) + 86_400_000)
          .toISOString()
          .slice(0, 10);
        expect(activityDayRange(d, tz).until).toBe(
          activityDayRange(next, tz).since
        );
        d = next;
      }
    }
  });

  it("today is the zone's calendar day, not UTC's", () => {
    const now = new Date("2026-10-03T23:30:00Z");
    expect(todayInTimeZone("UTC", now)).toBe("2026-10-03");
    expect(todayInTimeZone("Pacific/Auckland", now)).toBe("2026-10-04");
    expect(todayInTimeZone("America/Los_Angeles", now)).toBe("2026-10-03");
  });

  it("rejects an unknown zone", () => {
    expect(isValidTimeZone("Europe/Paris")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
});

describe("activityWindow", () => {
  it("clamps to 371 days and to at least one", () => {
    expect(activityWindow("2026-10-03", 9999).from).toBe("2025-09-28");
    expect(ACTIVITY_DAILY_MAX_DAYS).toBe(371);
    expect(activityWindow("2026-10-03", 0)).toEqual({
      from: "2026-10-03",
      to: "2026-10-03",
    });
  });
});

describe("levels — quantiles of the non-zero days (D3)", () => {
  it("zero is level 0, always", () => {
    expect(activityLevel(0, [1, 2, 3])).toBe(0);
    expect(activityThresholds([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it("the busiest day is always level 4, even with few active days", () => {
    const t = activityThresholds([0, 1, 4, 12]);
    expect([1, 4, 12].map((c) => activityLevel(c, t))).toEqual([2, 3, 4]);
    // Every active day ties: all are the busiest.
    const flat = activityThresholds([0, 1, 0, 1, 1]);
    expect(activityLevel(1, flat)).toBe(4);
  });

  it("one 200-act day does not flatten the year (vs quartiles of max)", () => {
    const counts = [1, 2, 2, 3, 4, 5, 6, 200];
    const t = activityThresholds(counts);
    expect(t).toEqual([1, 3, 5]);
    expect(activityLevel(6, t)).toBe(4);
    expect(activityLevel(4, t)).toBe(3);
    expect(activityLevel(3, t)).toBe(2);
    expect(activityLevel(2, t)).toBe(2);
    expect(activityLevel(1, t)).toBe(1);
    expect(activityLevel(200, t)).toBe(4);
  });

  it("zero days do not drag the quantiles down", () => {
    expect(activityThresholds([0, 0, 0, 0, 0, 0, 10, 20, 30, 40])).toEqual([
      10, 20, 30,
    ]);
  });
});

describe("buildActivityHeat — the grid", () => {
  // 2026-10-03 is a Saturday.
  it("ends on `to`, newest week last, week starting Sunday", () => {
    const m = buildActivityHeat([], { to: "2026-10-03", weeks: 2 });
    expect(m.weeks).toBe(2);
    expect(m.cells).toHaveLength(14);
    expect(m.cells[0]).toMatchObject({
      date: "2026-09-20",
      week: 0,
      weekday: 0,
    });
    expect(m.cells[13]).toMatchObject({
      date: "2026-10-03",
      week: 1,
      weekday: 6,
    });
  });

  it("days after `to` in the last week are empty slots, not cells", () => {
    // 2026-10-01 is a Thursday: Fri + Sat of the last week are null.
    const m = buildActivityHeat([], { to: "2026-10-01", weeks: 1 });
    expect(m.cells.map((c) => c.date)).toEqual([
      "2026-09-27",
      "2026-09-28",
      "2026-09-29",
      "2026-09-30",
      "2026-10-01",
    ]);
    expect(m.rows[5]![0]).toBeNull();
    expect(m.rows[6]![0]).toBeNull();
    expect(m.rows[4]![0]!.date).toBe("2026-10-01");
  });

  it("week starting Monday shifts the lead offset", () => {
    const m = buildActivityHeat([], {
      to: "2026-10-03",
      weeks: 1,
      weekStartsOn: 1,
    });
    expect(m.cells[0]!.date).toBe("2026-09-28");
    expect(m.cells[0]!.weekday).toBe(0);
  });

  it("missing days count 0; totals, active days and busiest day", () => {
    const m = buildActivityHeat(
      [
        { date: "2026-10-01", count: 3 },
        { date: "2026-10-03", count: 9 },
        { date: "2025-01-01", count: 500 }, // outside the grid: ignored
      ],
      { to: "2026-10-03", weeks: 1 }
    );
    expect(m.total).toBe(12);
    expect(m.activeDays).toBe(2);
    expect(m.busiest).toEqual({ date: "2026-10-03", count: 9 });
    expect(m.cells.find((c) => c.date === "2026-10-02")).toMatchObject({
      count: 0,
      level: 0,
    });
  });

  it("names each month once, in the week it starts", () => {
    const m = buildActivityHeat([], { to: "2026-10-03", weeks: 8 });
    expect(m.months.map((x) => x.month)).toEqual([7, 8, 9]);
    const oct = m.months.find((x) => x.month === 9)!;
    expect(m.cells.find((c) => c.date === "2026-10-01")!.week).toBe(oct.week);
  });

  it("clamps the window to 53 weeks", () => {
    expect(buildActivityHeat([], { to: "2026-10-03", weeks: 400 }).weeks).toBe(
      53
    );
  });
});

describe("words (D5: the unit is 'activity')", () => {
  it("counts", () => {
    expect(activityCountLabel(0)).toBe("No activity");
    expect(activityCountLabel(1)).toBe("1 activity");
    expect(activityCountLabel(1200)).toBe("1,200 activities");
  });

  it("a cell reads count + day, the day never shifted by the runtime zone", () => {
    expect(
      activityCellLabel({ date: "2026-10-03", count: 12 }, "short", "en-US")
    ).toBe("12 activities on Sat 3 Oct");
    expect(
      activityCellLabel({ date: "2026-10-03", count: 1 }, "long", "en-US")
    ).toBe("1 activity on Saturday 3 October 2026");
  });

  it("a day reads the date ladder's words, whatever locale is passed — never ICU's 'Sept'", () => {
    // en-GB ICU says "Thu 17 Sept"; the ladder says "Sep" (critique L P1-4).
    for (const locale of [undefined, "en-GB", "en-US", "fr-FR"]) {
      expect(activityDayWords("2026-09-17", "short", locale)).toBe(
        "Thu 17 Sep"
      );
      expect(activityDayWords("2026-09-17", "long", locale)).toBe(
        "Thursday 17 September 2026"
      );
      expect(activityMonthWord(8, 2026, locale)).toBe("Sep");
    }
    // Year and month edges.
    expect(activityDayWords("2027-01-01")).toBe("Fri 1 Jan");
    expect(activityDayWords("2026-12-31", "long")).toBe(
      "Thursday 31 December 2026"
    );
    expect(activityMonthWord(0, 2026)).toBe("Jan");
    expect(activityMonthWord(11, 2026)).toBe("Dec");
  });

  it("a day group's ONE heading: Today / Yesterday / Tomorrow, else the day's words", () => {
    expect(activityDayHeading("2026-10-19", "2026-10-19")).toBe("Today");
    expect(activityDayHeading("2026-10-18", "2026-10-19")).toBe("Yesterday");
    expect(activityDayHeading("2026-10-20", "2026-10-19")).toBe("Tomorrow");
    expect(activityDayHeading("2026-10-17", "2026-10-19")).toBe("Sat 17 Oct");
    // Across a month and a year boundary.
    expect(activityDayHeading("2026-12-31", "2027-01-01")).toBe("Yesterday");
    expect(activityDayHeading("2026-11-01", "2026-10-31")).toBe("Tomorrow");
  });

  it("summary", () => {
    expect(activityHeatSummary({ total: 0, activeDays: 0 })).toBe(
      "No activity"
    );
    expect(activityHeatSummary({ total: 14, activeDays: 1 })).toBe(
      "14 activities · active 1 day"
    );
  });
});

describe("month marks never collide", () => {
  it("drops the window's leading partial month when the next starts < 3 columns later", () => {
    // 2026-10-03 is a Saturday; 23 weeks back starts Sun Apr 26 → "Apr" at
    // week 0, "May" (May 1, the same Sunday-week) at week 0 too; 24 weeks back
    // starts Apr 19 → May at week 1. Both must name May only.
    for (const weeks of [23, 24, 25]) {
      const m = buildActivityHeat([], { to: "2026-10-03", weeks });
      expect(m.months[0]!.month).toBe(4); // May
      const gaps = m.months.slice(1).map((x, i) => x.week - m.months[i]!.week);
      expect(gaps.every((g) => g >= ACTIVITY_MONTH_MIN_WEEKS)).toBe(true);
    }
  });

  it("keeps the leading month when it has room", () => {
    // 26 weeks back starts Sun Apr 5 → May 1 is in week 3.
    const m = buildActivityHeat([], { to: "2026-10-03", weeks: 26 });
    expect(m.months.slice(0, 2).map((x) => [x.month, x.week])).toEqual([
      [3, 0],
      [4, 3],
    ]);
  });
});

describe("scope travels in the address", () => {
  it("round-trips every scope through one token", () => {
    const scopes: ActivityScope[] = [
      { kind: "pod" },
      { kind: "project", projectId: "p-1" },
      { kind: "workspace", workspaceId: "w:2" },
      { kind: "track", trackId: "t-3" },
      { kind: "session", sessionId: "s-4" },
    ];
    for (const s of scopes) {
      expect(parseActivityScope(encodeActivityScope(s))).toEqual(s);
    }
  });

  it("an unreadable token is no override", () => {
    for (const t of [undefined, null, "", "project:", ":x", "team:1", 3]) {
      expect(parseActivityScope(t)).toBeUndefined();
    }
  });

  it("pod is the WHOLE floor (no lens); a scope narrows by its own key", () => {
    expect(activityScopeFilter({ kind: "pod" })).toEqual({});
    expect(activityScopeFilter({ kind: "project", projectId: "p" })).toEqual({
      projectId: "p",
    });
    expect(
      activityScopeFilter({ kind: "workspace", workspaceId: "w" })
    ).toEqual({ workspaceId: "w" });
    expect(activityScopeFilter({ kind: "track", trackId: "t" })).toEqual({
      trackId: "t",
    });
    expect(activityScopeFilter({ kind: "session", sessionId: "s" })).toEqual({
      sessionId: "s",
    });
  });
});

describe("the ramp meets the dataviz ordinal floors", () => {
  // The two modes' opaque page ground, ink and primary (synap-tokens.css),
  // where primary is ink, then a hue primary as a theme override. The charts
  // test re-derives the default from the CSS itself; here they pin the
  // recipe's arithmetic.
  const light = { ground: "#f3f0e9", ink: "#1d1c19", primary: "#1d1c19" };
  const dark = { ground: "#1b1a17", ink: "#f3f0e9", primary: "#f3f0e9" };
  const THEMES = {
    light,
    dark,
    "light, hue primary": { ...light, primary: "#a86e2e" },
    "dark, hue primary": { ...dark, primary: "#c28a4a" },
  };

  for (const [mode, colors] of Object.entries(THEMES)) {
    it(`${mode}: monotone, steps ≥ 0.06 L, faintest level ≥ 2:1, empty day visible`, () => {
      const ramp = resolveActivityRamp(colors);
      const report = checkActivityRamp(ramp, colors.ground);
      expect(report.ok).toBe(true);
      expect(Math.min(...report.stepL)).toBeGreaterThanOrEqual(
        ACTIVITY_RAMP_FLOOR.stepL
      );
      expect(report.faintestContrast).toBeGreaterThanOrEqual(2);
      // A visible grid, not a hole (the old translucent base read 1.10:1).
      expect(report.emptyContrast).toBeGreaterThanOrEqual(1.2);
    });
  }

  it("the checker rejects a ramp too faint at its light end (the old 30% recipe)", () => {
    // Old light recipe, opaque: level 1 at 1.60:1.
    const old = ["#ddd5c5", "#ceb699", "#c29d76", "#b48552", "#a86e2e"];
    expect(checkActivityRamp(old, "#f0e8d6").ok).toBe(false);
  });

  it("the checker rejects a non-monotone ramp", () => {
    const ramp = resolveActivityRamp(THEMES.light);
    const swapped = [ramp[0]!, ramp[2]!, ramp[1]!, ramp[3]!, ramp[4]!];
    expect(checkActivityRamp(swapped, THEMES.light.ground).ok).toBe(false);
  });
});
