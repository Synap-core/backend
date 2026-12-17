/**
 * TIME RANGES — the named ranges a person or an AI asks "what happened" over
 * (time plan 298c8e20 §1: "today, yesterday, this week, last 7 days, this
 * month, last 30 days, plus [from, to)"), each snapped to the calendar in the
 * reader's zone. Every range is half-open `[from, to)` and ends at the start
 * of a calendar day, so consecutive ranges tile and a range read twice in one
 * day is the same range.
 *
 * "On this day" is not one range: it is the same calendar day in earlier
 * months and years ({@link onThisDayRanges}), each a one-day range.
 *
 * Pure (`Intl` only, through `zone.ts`), like the rest of this folder.
 */

import {
  addCalendarDays,
  dayStartIn,
  todayInTimeZone,
  startOfWeekIn,
} from "./zone.js";

/** A half-open instant range `[from, to)`. */
export interface TimeRange {
  from: Date;
  to: Date;
}

/** The named ranges, in the order a menu offers them. */
export const TIME_RANGE_PRESETS = [
  "today",
  "yesterday",
  "last-7-days",
  "this-week",
  "this-month",
  "last-30-days",
] as const;
export type TimeRangePreset = (typeof TIME_RANGE_PRESETS)[number];

export function isTimeRangePreset(v: unknown): v is TimeRangePreset {
  return (
    typeof v === "string" &&
    (TIME_RANGE_PRESETS as readonly string[]).includes(v)
  );
}

/**
 * The range a preset names, in `tz`, as of `now`. Every preset that holds
 * today runs to the start of tomorrow (today counts whole); `last-7-days` and
 * `last-30-days` are that many calendar days, today included. The widest is
 * 31 days (`this-month`), inside the wide `happened` cap.
 */
export function resolveRange(
  preset: TimeRangePreset,
  tz: string,
  now: Date = new Date()
): TimeRange {
  const today = todayInTimeZone(tz, now);
  const day = (offset: number) =>
    dayStartIn(addCalendarDays(today, offset), tz);
  const tomorrow = day(1);
  switch (preset) {
    case "today":
      return { from: day(0), to: tomorrow };
    case "yesterday":
      return { from: day(-1), to: day(0) };
    case "last-7-days":
      return { from: day(-6), to: tomorrow };
    case "this-week":
      return { from: startOfWeekIn(tz, now), to: tomorrow };
    case "this-month":
      return { from: dayStartIn(`${today.slice(0, 8)}01`, tz), to: tomorrow };
    case "last-30-days":
      return { from: day(-29), to: tomorrow };
  }
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * One end of a range a caller wrote: an ISO instant as is, or a calendar day
 * (`YYYY-MM-DD`) read in `tz`. A day as `from` starts at that day; a day as
 * `to` INCLUDES that day ("from 1 to 31 October" reads all of the 31st), so
 * it ends at the start of the next. Null when it is neither.
 */
export function rangeEndIn(
  value: string,
  end: "from" | "to",
  tz: string
): Date | null {
  if (DATE_ONLY.test(value)) {
    try {
      return dayStartIn(end === "to" ? addCalendarDays(value, 1) : value, tz);
    } catch {
      return null;
    }
  }
  const at = new Date(value);
  return Number.isFinite(at.getTime()) ? at : null;
}

/** How far back one "on this day" day is: `n` months or `n` years. */
export interface OnThisDayAgo {
  unit: "month" | "year";
  n: number;
}

/** The same calendar day `ago` before `today`, or null when that month has no such day (the 31st, 29 February). */
function sameDayBefore(today: string, ago: OnThisDayAgo): string | null {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;
  const dayOfMonth = Number(today.slice(8, 10));
  const months = year * 12 + month - (ago.unit === "year" ? ago.n * 12 : ago.n);
  const y = Math.floor(months / 12);
  const m = months - y * 12;
  const d = new Date(Date.UTC(y, m, dayOfMonth));
  if (d.getUTCMonth() !== m) return null;
  return d.toISOString().slice(0, 10);
}

/** The most months and years "on this day" looks back by default. */
export const ON_THIS_DAY_DEPTH = Object.freeze({ months: 11, years: 5 });

/**
 * "On this day": today's calendar day in each of the last `months` months,
 * then in each of the last `years` years, nearest first, each a one-day range
 * in `tz`. A month with no such day (the 31st in a 30-day month, 29 February
 * in a common year) is left out, never moved to a neighbouring day.
 */
export function onThisDayRanges(
  tz: string,
  now: Date = new Date(),
  depth: { months: number; years: number } = ON_THIS_DAY_DEPTH
): Array<{ ago: OnThisDayAgo; day: string; range: TimeRange }> {
  const today = todayInTimeZone(tz, now);
  const agos: OnThisDayAgo[] = [
    ...Array.from({ length: depth.months }, (_, i) => ({
      unit: "month" as const,
      n: i + 1,
    })),
    ...Array.from({ length: depth.years }, (_, i) => ({
      unit: "year" as const,
      n: i + 1,
    })),
  ];
  return agos.flatMap((ago) => {
    const day = sameDayBefore(today, ago);
    if (!day) return [];
    return [
      {
        ago,
        day,
        range: {
          from: dayStartIn(day, tz),
          to: dayStartIn(addCalendarDays(day, 1), tz),
        },
      },
    ];
  });
}
