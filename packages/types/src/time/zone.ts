/**
 * TIME ZONES AND CALENDAR DAYS — the one home (`@synap-core/types/time`).
 *
 * A person's "today", "this week" and an all-day date are cut in THEIR zone
 * (`users.timezone`, set through `users.setTimeZone`), never the server's.
 * Every door that cuts a day reads these helpers; none parses a zone itself.
 *
 * Pure and dependency-free (`Intl` only for a zone's offset), so it runs in
 * the pod, the browser, Electron and React Native alike. Calendar days are
 * `YYYY-MM-DD` strings; arithmetic on them is UTC arithmetic, with no zone.
 */

/** The zone a person has until one is chosen or sent by their device. */
export const DEFAULT_TIME_ZONE = "UTC";

// ── Calendar days (UTC arithmetic on `YYYY-MM-DD`, no time zone involved) ───

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const DAY_MS = 86_400_000;

/** Days since 1970-01-01 of calendar day `date`. */
export function dayNumber(date: string): number {
  const m = DATE_RE.exec(date);
  if (!m) throw new RangeError(`not a calendar day: ${date}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS;
}

/** The calendar day `n` days after 1970-01-01. */
export function dateOfDayNumber(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** `date` moved by `delta` calendar days. */
export function addCalendarDays(date: string, delta: number): string {
  return dateOfDayNumber(dayNumber(date) + delta);
}

// ── Time zones ──────────────────────────────────────────────────────────────

/**
 * A zone NAME: letters first, `/`-separated segments. An offset ("+05:00") is
 * refused on purpose: `Intl` reads it as UTC+5, while Postgres `AT TIME ZONE`
 * reads a bare offset the POSIX way (UTC-5), so one stored value would cut
 * two different days.
 */
const ZONE_NAME_RE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

/**
 * `true` when `zone` is an IANA zone name the runtime knows ("Europe/Paris",
 * "UTC"). THE one check: the person's zone door, the window read and the
 * activity door all ask it.
 */
export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !ZONE_NAME_RE.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** `zone` when it is a zone the runtime knows, else {@link DEFAULT_TIME_ZONE}. */
export function timeZoneOr(zone: unknown): string {
  const trimmed = typeof zone === "string" ? zone.trim() : zone;
  return isTimeZone(trimmed) ? trimmed : DEFAULT_TIME_ZONE;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function wallClock(tz: string): Intl.DateTimeFormat {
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
  for (const part of wallClock(tz).formatToParts(new Date(ms))) {
    if (part.type !== "literal") p[part.type] = Number(part.value);
  }
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
}

/** The calendar day instant `ms` falls on in `tz`. */
export function calendarDayIn(ms: number, tz: string): string {
  return new Date(wallMs(ms, tz)).toISOString().slice(0, 10);
}

/**
 * The device's IANA zone. `UTC` only when the runtime reports none. A client
 * reads it to fill in a person's zone, or to cut a day for a reader that has
 * no stored zone; a server never cuts a person's day with it.
 */
export function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIME_ZONE;
}

/** Today's calendar day in `tz`. */
export function todayInTimeZone(tz: string, now: Date = new Date()): string {
  return calendarDayIn(now.getTime(), tz);
}

/**
 * The FIRST instant whose calendar day in `tz` is `date`. Usually local
 * midnight; on a day whose midnight a DST jump skips (America/Santiago) it is
 * the transition instant; on a day whose midnight repeats it is the moment the
 * date turns. Bucketing an instant with SQL `at time zone` agrees with it.
 */
export function dayStartIn(date: string, tz: string): Date {
  const guess = dayNumber(date) * DAY_MS;
  const offsets = new Set(
    [guess - DAY_MS, guess, guess + DAY_MS].map((t) => wallMs(t, tz) - t)
  );
  let best = Number.POSITIVE_INFINITY;
  for (const off of offsets) {
    const t = guess - off;
    if (calendarDayIn(t, tz) === date && t < best) best = t;
  }
  if (!Number.isFinite(best)) {
    throw new RangeError(`no instant starts ${date} in ${tz}`);
  }
  return new Date(best);
}

/** The half-open instant range `[since, until)` of calendar day `date` in `tz`. */
export function dayRangeIn(
  date: string,
  tz: string
): { since: string; until: string } {
  return {
    since: dayStartIn(date, tz).toISOString(),
    until: dayStartIn(addCalendarDays(date, 1), tz).toISOString(),
  };
}

/** The first instant of the day `now` falls on in `tz` ("today" starts here). */
export function startOfTodayIn(tz: string, now: Date = new Date()): Date {
  return dayStartIn(todayInTimeZone(tz, now), tz);
}

/**
 * The first instant of the week `now` falls in, in `tz`. Weeks start on
 * Monday (ISO 8601) unless `weekStartsOn` says otherwise (0 = Sunday).
 */
export function startOfWeekIn(
  tz: string,
  now: Date = new Date(),
  weekStartsOn: 0 | 1 = 1
): Date {
  const today = todayInTimeZone(tz, now);
  const weekday = new Date(dayNumber(today) * DAY_MS).getUTCDay();
  const back = (weekday - weekStartsOn + 7) % 7;
  return dayStartIn(addCalendarDays(today, -back), tz);
}

/** A calendar period a count is bucketed by. */
export type CalendarPeriod = "day" | "week" | "month";

/**
 * The first instant of the `period` that `at` falls in, in `tz`: its day,
 * its week (Monday first), or its month. What a "per day / week / month"
 * count keys its buckets by.
 */
export function periodStartIn(
  at: Date,
  period: CalendarPeriod,
  tz: string
): Date {
  if (period === "week") return startOfWeekIn(tz, at);
  const day = calendarDayIn(at.getTime(), tz);
  return dayStartIn(period === "month" ? `${day.slice(0, 8)}01` : day, tz);
}

/** The start of the `period` `amount` periods after the one `at` falls in, in `tz`. */
export function shiftPeriodIn(
  at: Date,
  period: CalendarPeriod,
  amount: number,
  tz: string
): Date {
  const day = calendarDayIn(periodStartIn(at, period, tz).getTime(), tz);
  if (period === "day") return dayStartIn(addCalendarDays(day, amount), tz);
  if (period === "week") {
    return dayStartIn(addCalendarDays(day, amount * 7), tz);
  }
  const months =
    Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + amount;
  const year = Math.floor(months / 12);
  const month = months - year * 12 + 1;
  return dayStartIn(
    `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`,
    tz
  );
}
