/**
 * Recurring items — the ONE door for a repeat rule (time plan slice 11,
 * founder 14 Dec 2026: "create the next one when due"; design proposal
 * e4268207 on session 9c36edea).
 *
 * An item carries its rule in ONE property, `repeat` ({@link REPEAT_PROPERTY}).
 * The value is a closed subset of RFC 5545 RRULE plus one Synap part:
 *
 *   FREQ=DAILY|WEEKLY|MONTHLY|YEARLY   required
 *   INTERVAL=<n>                        1..366, default 1
 *   BYDAY=MO,TU | 2TU | -1FR            weekdays; an ordinal only with MONTHLY
 *   BYMONTHDAY=<d>                      1..31 or -1 (the last day), MONTHLY/YEARLY
 *   BYMONTH=<m>                         1..12, YEARLY
 *   UNTIL=<YYYYMMDD | YYYY-MM-DD>       the last day a next item may fall on
 *   COUNT=<n>                           occurrences left, this one included
 *   X-FROM=DUE|DONE                     count from the due date (default) or
 *                                       from the day the item was closed
 *
 * Nothing is expanded ahead: {@link nextOccurrence} answers ONE next date when
 * the current item is closed or past due, and the next item is a real row.
 *
 * Pure (Intl and `../time` only): safe in the pod, the renderer bundle,
 * relay and the CLI. Every door that reads or writes `repeat` imports this.
 *
 * Choices this module makes (each named in the design):
 *  - MONTH ENDS CLAMP. "Monthly on the 31st" falls on the last day of a
 *    shorter month (RRULE would skip the month; people expect the clamp), and
 *    Feb 29 yearly falls on Feb 28 outside leap years. {@link pinRepeat} writes
 *    the day into the rule on the first next item, so a clamped date never
 *    becomes the series' new day (Jan 31 → Feb 28 → Mar 31, not Mar 28).
 *  - MISSED SLOTS ARE SKIPPED, never made: the next date is the first slot
 *    after the anchor that is not already before today in the owner's zone.
 *  - WALL-CLOCK IS KEPT across DST: 09:00 Paris stays 09:00. A local time the
 *    spring-forward gap skips (02:30) moves forward by the gap (03:30); a
 *    time the fall-back repeats takes its first instant.
 */

import { isWholeDayValue } from "../time/zone.js";

// ── Setting: what happens to a LATE item ───────────────────────────────────

/**
 * What the past-due sweep does with a repeating item that is still open after
 * its due day (founder ask `repeat-late-items` on session 9c36edea):
 *  - `keep_and_one_more` (recommended, the default): the late item stays open
 *    and ONE next item is made; no more are made while an older item of the
 *    series is still open, so a series holds at most 2 open items.
 *  - `roll_forward`: one item per series; the late item's date moves to the
 *    next slot and its misses are counted (as scheduled sessions do).
 *  - `close_missed`: the late item is closed as missed and the next is made.
 */
export const REPEAT_LATE_POLICIES = [
  "keep_and_one_more",
  "roll_forward",
  "close_missed",
] as const;
export type RepeatLatePolicy = (typeof REPEAT_LATE_POLICIES)[number];

/** THE setting: the founder's pick (14 Dec 2026, ask `repeat-late-items`). */
export const REPEAT_LATE_POLICY: RepeatLatePolicy = "keep_and_one_more";

/** `keep_and_one_more`: the most open items a series may hold. */
export const REPEAT_MAX_OPEN_PER_SERIES = 2;

// ── Vocabulary ──────────────────────────────────────────────────────────────

/** The property slug every repeating kind carries. */
export const REPEAT_PROPERTY = "repeat";

/** `entities.system_data` key stamped on a next item. */
export const REPEAT_SYSTEM_DATA_KEY = "repeat";

/** The relation slug from a next item to the item it was made from. */
export const REPEAT_RELATION = "repeats";

/** What the close reactor enqueues. */
export interface RepeatNextJob {
  entityId: string;
  reason: "closed" | "past_due";
  /** ISO instant of the close (X-FROM=DONE counts from it). */
  closedAt?: string;
}

/** What a next item records about where it came from. */
export interface RepeatStamp {
  /** The first item of the series (the previous one's seriesId, else its id). */
  seriesId: string;
  /** The item this one was made from. Unique: never two next items. */
  previousId: string;
  /** The date this item is for (its due value). */
  slot: string;
  /** Why it was made. */
  reason: "closed" | "past_due";
}

export type RepeatFreq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
export type RepeatFrom = "DUE" | "DONE";

/** A weekday: 0 = Sunday … 6 = Saturday (JS `getUTCDay`). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface RepeatByDay {
  weekday: Weekday;
  /** MONTHLY only: 1..5 = the nth, -1 = the last. */
  ordinal?: number;
}

export interface RepeatRule {
  freq: RepeatFreq;
  interval: number;
  byDay?: RepeatByDay[];
  byMonthDay?: number;
  byMonth?: number;
  /** YYYY-MM-DD. */
  until?: string;
  count?: number;
  from: RepeatFrom;
}

export type ParseRepeatResult =
  { ok: true; rule: RepeatRule } | { ok: false; reason: string };

const DAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
const FREQS: readonly RepeatFreq[] = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];
const EXAMPLE = "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO";

/** What the door says when a value is outside the subset. */
export const REPEAT_FORMAT_HINT =
  "A repeat is FREQ=DAILY|WEEKLY|MONTHLY|YEARLY with optional INTERVAL, BYDAY (MO,TU or -1FR), BYMONTHDAY (1..31, -1), BYMONTH, UNTIL (YYYY-MM-DD) or COUNT, and X-FROM=DUE|DONE. Example: " +
  EXAMPLE;

function fail(reason: string): ParseRepeatResult {
  return { ok: false, reason: `${reason}. ${REPEAT_FORMAT_HINT}` };
}

function int(text: string): number | null {
  return /^-?\d+$/.test(text) ? Number(text) : null;
}

/** Parse a stored or written `repeat` value. A leading `RRULE:` is accepted. */
export function parseRepeat(value: unknown): ParseRepeatResult {
  if (typeof value !== "string" || !value.trim())
    return fail("The repeat is empty");
  const text = value.trim().replace(/^RRULE:/i, "");
  const parts = new Map<string, string>();
  for (const part of text.split(";")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq <= 0) return fail(`"${part}" is not KEY=VALUE`);
    const key = part.slice(0, eq).trim().toUpperCase();
    if (parts.has(key)) return fail(`${key} is given twice`);
    parts.set(
      key,
      part
        .slice(eq + 1)
        .trim()
        .toUpperCase()
    );
  }
  const allowed = new Set([
    "FREQ",
    "INTERVAL",
    "BYDAY",
    "BYMONTHDAY",
    "BYMONTH",
    "UNTIL",
    "COUNT",
    "X-FROM",
  ]);
  for (const key of parts.keys())
    if (!allowed.has(key)) return fail(`${key} is not supported`);

  const freq = parts.get("FREQ") as RepeatFreq | undefined;
  if (!freq || !FREQS.includes(freq)) return fail("FREQ is missing or unknown");
  const rule: RepeatRule = { freq, interval: 1, from: "DUE" };

  if (parts.has("INTERVAL")) {
    const n = int(parts.get("INTERVAL")!);
    if (n === null || n < 1 || n > 366)
      return fail("INTERVAL must be 1 to 366");
    rule.interval = n;
  }
  if (parts.has("BYDAY")) {
    const days: RepeatByDay[] = [];
    for (const raw of parts.get("BYDAY")!.split(",")) {
      const m = /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(raw);
      if (!m) return fail(`BYDAY "${raw}" is not a weekday`);
      const weekday = DAY_CODES.indexOf(m[2] as (typeof DAY_CODES)[number]);
      const day: RepeatByDay = { weekday: weekday as Weekday };
      if (m[1] !== undefined) {
        const ordinal = Number(m[1]);
        if (freq !== "MONTHLY")
          return fail("An ordinal BYDAY (like -1FR) is MONTHLY only");
        if (ordinal === 0 || ordinal < -1 || ordinal > 5)
          return fail("A BYDAY ordinal is 1 to 5, or -1 for the last");
        day.ordinal = ordinal;
      }
      if (
        days.some((d) => d.weekday === day.weekday && d.ordinal === day.ordinal)
      )
        return fail(`BYDAY repeats ${raw}`);
      days.push(day);
    }
    if (
      freq === "MONTHLY" &&
      (days.length !== 1 || days[0]!.ordinal === undefined)
    )
      return fail("A MONTHLY BYDAY is one weekday with its ordinal, like -1FR");
    if (freq === "YEARLY") return fail("BYDAY is not supported with YEARLY");
    rule.byDay = days;
  }
  if (parts.has("BYMONTHDAY")) {
    const d = int(parts.get("BYMONTHDAY")!);
    if (d === null || d === 0 || d < -1 || d > 31)
      return fail("BYMONTHDAY must be 1 to 31, or -1 for the last day");
    if (freq !== "MONTHLY" && freq !== "YEARLY")
      return fail("BYMONTHDAY is MONTHLY or YEARLY only");
    if (rule.byDay) return fail("Give BYDAY or BYMONTHDAY, not both");
    rule.byMonthDay = d;
  }
  if (parts.has("BYMONTH")) {
    const m = int(parts.get("BYMONTH")!);
    if (m === null || m < 1 || m > 12) return fail("BYMONTH must be 1 to 12");
    if (freq !== "YEARLY") return fail("BYMONTH is YEARLY only");
    rule.byMonth = m;
  }
  if (parts.has("UNTIL") && parts.has("COUNT"))
    return fail("Give UNTIL or COUNT, not both");
  if (parts.has("UNTIL")) {
    const raw = parts.get("UNTIL")!;
    const m = /^(\d{4})-?(\d{2})-?(\d{2})(T.*)?$/.exec(raw);
    if (!m) return fail("UNTIL must be a date like 2027-06-30");
    const until = `${m[1]}-${m[2]}-${m[3]}`;
    if (!isCalendarDate(until)) return fail("UNTIL is not a real date");
    rule.until = until;
  }
  if (parts.has("COUNT")) {
    const n = int(parts.get("COUNT")!);
    if (n === null || n < 1 || n > 10000)
      return fail("COUNT must be 1 to 10000");
    rule.count = n;
  }
  if (parts.has("X-FROM")) {
    const from = parts.get("X-FROM");
    if (from !== "DUE" && from !== "DONE") return fail("X-FROM is DUE or DONE");
    rule.from = from;
  }
  return { ok: true, rule };
}

/** The canonical text of a rule (what is stored). */
export function formatRepeat(rule: RepeatRule): string {
  const out = [`FREQ=${rule.freq}`];
  if (rule.interval !== 1) out.push(`INTERVAL=${rule.interval}`);
  if (rule.byDay?.length)
    out.push(
      `BYDAY=${rule.byDay
        .map((d) => `${d.ordinal ?? ""}${DAY_CODES[d.weekday]}`)
        .join(",")}`
    );
  if (rule.byMonth !== undefined) out.push(`BYMONTH=${rule.byMonth}`);
  if (rule.byMonthDay !== undefined) out.push(`BYMONTHDAY=${rule.byMonthDay}`);
  if (rule.until) out.push(`UNTIL=${rule.until}`);
  if (rule.count !== undefined) out.push(`COUNT=${rule.count}`);
  if (rule.from === "DONE") out.push("X-FROM=DONE");
  return out.join(";");
}

// ── Words ───────────────────────────────────────────────────────────────────

const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const UNIT: Record<RepeatFreq, string> = {
  DAILY: "day",
  WEEKLY: "week",
  MONTHLY: "month",
  YEARLY: "year",
};

function ordinalWord(n: number): string {
  if (n === -1) return "last";
  const words = ["", "first", "second", "third", "fourth", "fifth"];
  return words[n] ?? `${n}th`;
}

function dayOfMonth(n: number): string {
  if (n === -1) return "the last day";
  const s =
    n % 100 >= 11 && n % 100 <= 13
      ? "th"
      : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `the ${n}${s}`;
}

function listWords(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const WEEKDAYS_SET = "1,2,3,4,5";

/** "Every 2 weeks on Monday", "Every month on the last Friday", … */
export function repeatSentence(rule: RepeatRule): string {
  const days = rule.byDay ?? [];
  const plain = days.every((d) => d.ordinal === undefined);
  const daySet = days
    .map((d) => d.weekday)
    .sort((a, b) => a - b)
    .join(",");
  let head: string;
  if (
    rule.interval === 1 &&
    (rule.freq === "WEEKLY" || rule.freq === "DAILY") &&
    plain &&
    daySet === WEEKDAYS_SET
  ) {
    head = "Every weekday";
  } else {
    const unit = UNIT[rule.freq];
    head =
      rule.interval === 1 ? `Every ${unit}` : `Every ${rule.interval} ${unit}s`;
    if (days.length && plain)
      head += ` on ${listWords(
        [...days]
          .sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7))
          .map((d) => DAY_NAMES[d.weekday]!)
      )}`;
    else if (days.length)
      head += ` on the ${ordinalWord(days[0]!.ordinal!)} ${DAY_NAMES[days[0]!.weekday]}`;
    else if (rule.freq === "YEARLY" && rule.byMonth && rule.byMonthDay)
      head += ` on ${rule.byMonthDay === -1 ? "the last day of" : rule.byMonthDay} ${MONTH_NAMES[rule.byMonth - 1]}`;
    else if (rule.byMonthDay !== undefined)
      head += ` on ${dayOfMonth(rule.byMonthDay)}`;
  }
  if (rule.from === "DONE") head += ", counted from when it is done";
  if (rule.until) head += `, until ${rule.until}`;
  if (rule.count !== undefined)
    head +=
      rule.count === 1 ? ", this is the last one" : `, ${rule.count} times`;
  return head;
}

// ── Calendar arithmetic (day numbers, UTC-epoch based, zone-free) ───────────

const DAY_MS = 86_400_000;

function isCalendarDate(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.toISOString().slice(0, 10) === date;
}

function dayNum(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Math.floor(Date.UTC(y!, m! - 1, d!) / DAY_MS);
}

function dateOf(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

function ymd(date: string): { y: number; m: number; d: number } {
  const [y, m, d] = date.split("-").map(Number);
  return { y: y!, m: m!, d: d! };
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** The date in month (y, m) for day `d` (−1 = last), clamped to the month. */
function clampedDate(y: number, m: number, d: number): string {
  const last = daysInMonth(y, m);
  const day = d === -1 ? last : Math.min(d, last);
  return dateOf(Math.floor(Date.UTC(y, m - 1, day) / DAY_MS));
}

/** Month arithmetic: (y, m) plus `k` months. */
function addMonths(y: number, m: number, k: number): { y: number; m: number } {
  const t = y * 12 + (m - 1) + k;
  return { y: Math.floor(t / 12), m: (t % 12) + 1 };
}

function weekdayOf(date: string): Weekday {
  return new Date(dayNum(date) * DAY_MS).getUTCDay() as Weekday;
}

/** The nth (−1 = last) `weekday` of month (y, m), or null when it has none. */
function nthWeekday(
  y: number,
  m: number,
  weekday: Weekday,
  ordinal: number
): string | null {
  const last = daysInMonth(y, m);
  const matches: string[] = [];
  for (let d = 1; d <= last; d++) {
    const date = clampedDate(y, m, d);
    if (weekdayOf(date) === weekday) matches.push(date);
  }
  return ordinal === -1
    ? (matches[matches.length - 1] ?? null)
    : (matches[ordinal - 1] ?? null);
}

/** The slots of period `k` (k = 0 is the base date's period), in order. */
function periodSlots(rule: RepeatRule, base: string, k: number): string[] {
  const { y, m, d } = ymd(base);
  switch (rule.freq) {
    case "DAILY": {
      const date = dateOf(dayNum(base) + k * rule.interval);
      const days = rule.byDay?.map((b) => b.weekday);
      return !days || days.includes(weekdayOf(date)) ? [date] : [];
    }
    case "WEEKLY": {
      // Weeks start on Monday (ISO); the base date's week is period 0.
      const monday = dayNum(base) - ((weekdayOf(base) + 6) % 7);
      const weekStart = monday + k * rule.interval * 7;
      if (!rule.byDay?.length)
        return [dateOf(dayNum(base) + k * rule.interval * 7)];
      return [...rule.byDay]
        .map((b) => weekStart + ((b.weekday + 6) % 7))
        .sort((a, b) => a - b)
        .map(dateOf);
    }
    case "MONTHLY": {
      const at = addMonths(y, m, k * rule.interval);
      const byDay = rule.byDay?.[0];
      if (byDay?.ordinal !== undefined) {
        const date = nthWeekday(at.y, at.m, byDay.weekday, byDay.ordinal);
        return date ? [date] : [];
      }
      return [clampedDate(at.y, at.m, rule.byMonthDay ?? d)];
    }
    case "YEARLY": {
      const year = y + k * rule.interval;
      return [clampedDate(year, rule.byMonth ?? m, rule.byMonthDay ?? d)];
    }
  }
}

/**
 * The date-only rule a series keeps: the day (and month) it falls on is
 * written into the rule from the first due date, so a clamped date (Feb 28
 * for "the 31st") never becomes the series' new day.
 */
export function pinRepeat(rule: RepeatRule, due: string): RepeatRule {
  const { m, d } = ymd(due);
  if (rule.freq === "MONTHLY" && !rule.byDay && rule.byMonthDay === undefined)
    return { ...rule, byMonthDay: d };
  if (rule.freq === "YEARLY")
    return {
      ...rule,
      byMonth: rule.byMonth ?? m,
      byMonthDay: rule.byMonthDay ?? d,
    };
  return rule;
}

// ── Zones (Intl only) ───────────────────────────────────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat>();
function wallFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** The wall-clock reading of instant `ms` in `tz`, as UTC-epoch ms. */
function wallMs(ms: number, tz: string): number {
  const p: Record<string, number> = {};
  for (const part of wallFormatter(tz).formatToParts(new Date(ms)))
    if (part.type !== "literal") p[part.type] = Number(part.value);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
}

/** True when `tz` is an IANA zone this runtime knows. */
export function isRepeatTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz) return false;
  try {
    wallFormatter(tz);
    return true;
  } catch {
    return false;
  }
}

/**
 * The instant whose wall clock in `tz` reads `wall` (UTC-epoch ms of the
 * local date and time). Ambiguous (fall back): the FIRST instant. Skipped
 * (spring forward): moved forward by the gap.
 */
function instantOfWall(wall: number, tz: string): number {
  const offsets = [wall - DAY_MS, wall + DAY_MS].map((t) => wallMs(t, tz) - t);
  const valid = offsets
    .map((o) => wall - o)
    .filter((t) => wallMs(t, tz) === wall)
    .sort((a, b) => a - b);
  if (valid.length) return valid[0]!;
  // In the gap: read the wall time with the offset in force BEFORE the jump.
  return wall - Math.min(...offsets);
}

/** The local date and time-of-day (ms since local midnight) of `ms` in `tz`. */
function localParts(ms: number, tz: string): { date: string; timeMs: number } {
  const wall = wallMs(ms, tz);
  const date = new Date(wall).toISOString().slice(0, 10);
  return { date, timeMs: wall - dayNum(date) * DAY_MS };
}

/** The calendar day of instant `at` in `tz`. */
export function dayInZone(at: Date, tz: string): string {
  return localParts(at.getTime(), tz).date;
}

// ── The next date ───────────────────────────────────────────────────────────

/**
 * A due value: whole-day (a calendar date) or an instant. THE check of
 * `@synap-core/types/time` ({@link isWholeDayValue}), so the repeat rule and
 * the due rule (`dueAtIn`) never read one value two ways.
 */
export function isAllDayValue(value: string): boolean {
  return isWholeDayValue(value);
}

/** Write date `date` in the SAME shape as `like` (a plain date or UTC midnight). */
function sameShape(date: string, like: string): string {
  return like.includes("T") ? `${date}T00:00:00.000Z` : date;
}

export interface NextOccurrenceInput {
  rule: RepeatRule;
  /** The current item's due value (its `due` role, else `start`). */
  due: string;
  /** The owner's IANA zone; UTC when unknown. */
  timeZone: string;
  /** Now. */
  now: Date;
  /** When the item was closed (for X-FROM=DONE); absent = now. */
  closedAt?: Date;
}

export type NextOccurrence =
  | {
      status: "next";
      /** The next item's due value, in the same shape as `due`. */
      due: string;
      /** Its local calendar date. */
      day: string;
      /** Whole days from the current due's local date (to move start/end). */
      dayShift: number;
      /** The rule the next item carries (pinned, COUNT counted down). */
      rule: RepeatRule;
    }
  | { status: "ended"; reason: "count" | "until" }
  | { status: "invalid"; reason: string };

const MAX_PERIODS = 5000;

/**
 * The next item's date. The first slot after the anchor (the current due day,
 * or the close day with X-FROM=DONE) that is not before today in `timeZone`.
 */
export function nextOccurrence(input: NextOccurrenceInput): NextOccurrence {
  const tz = isRepeatTimeZone(input.timeZone) ? input.timeZone : "UTC";
  const allDay = isAllDayValue(input.due);
  const dueMs = Date.parse(allDay ? input.due.slice(0, 10) : input.due);
  if (!Number.isFinite(dueMs))
    return {
      status: "invalid",
      reason: `The due value "${input.due}" is not a date`,
    };

  if (input.rule.count !== undefined && input.rule.count <= 1)
    return { status: "ended", reason: "count" };

  const current = allDay
    ? { date: input.due.slice(0, 10), timeMs: 0 }
    : localParts(dueMs, tz);
  const today = dayInZone(input.now, tz);
  const fromDone = input.rule.from === "DONE";
  // DUE keeps the series' day (pinned from the due date); DONE counts from the
  // close day, so its own day is the base and nothing is pinned.
  const rule = fromDone ? input.rule : pinRepeat(input.rule, current.date);
  const base = fromDone
    ? dayInZone(input.closedAt ?? input.now, tz)
    : current.date;
  const after = dayNum(base);
  const floor = Math.max(after + 1, dayNum(today));

  let found: string | null = null;
  for (let k = fromDone ? 1 : 0; k < MAX_PERIODS && !found; k++) {
    for (const slot of periodSlots(rule, base, k)) {
      // DONE counts whole periods from the close day; then the first matching
      // day on or after it. DUE takes the first slot after the due day.
      if (dayNum(slot) >= floor) {
        found = slot;
        break;
      }
    }
  }
  if (!found) return { status: "invalid", reason: "No next date within reach" };
  if (rule.until && found > rule.until)
    return { status: "ended", reason: "until" };

  const next: RepeatRule =
    rule.count !== undefined ? { ...rule, count: rule.count - 1 } : rule;
  const dayShift = dayNum(found) - dayNum(current.date);
  const due = allDay
    ? sameShape(found, input.due)
    : new Date(
        instantOfWall(dayNum(found) * DAY_MS + current.timeMs, tz)
      ).toISOString();
  return { status: "next", due, day: found, dayShift, rule: next };
}

/**
 * Move another date value of the item (its start or end) by `days` calendar
 * days in `tz`, keeping its wall-clock time and its shape.
 */
export function shiftDateValue(
  value: string,
  days: number,
  tz: string
): string | null {
  const zone = isRepeatTimeZone(tz) ? tz : "UTC";
  if (isAllDayValue(value)) {
    const date = value.slice(0, 10);
    if (!isCalendarDate(date)) return null;
    return sameShape(dateOf(dayNum(date) + days), value);
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const local = localParts(ms, zone);
  return new Date(
    instantOfWall((dayNum(local.date) + days) * DAY_MS + local.timeMs, zone)
  ).toISOString();
}
