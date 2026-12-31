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

/** A calendar period a count is bucketed by, or a goal counts over. */
export type CalendarPeriod = "day" | "week" | "month" | "quarter" | "year";

/** How many months a period of months spans. */
const PERIOD_MONTHS = { month: 1, quarter: 3, year: 12 } as const;

/**
 * The first instant of the `period` that `at` falls in, in `tz`: its day,
 * its week (Monday first), its month, its quarter (January, April, July,
 * October) or its calendar year. What a "per day / week / month" count keys
 * its buckets by, and where a goal's "this month" begins.
 */
export function periodStartIn(
  at: Date,
  period: CalendarPeriod,
  tz: string
): Date {
  if (period === "week") return startOfWeekIn(tz, at);
  const day = calendarDayIn(at.getTime(), tz);
  if (period === "day") return dayStartIn(day, tz);
  const span = PERIOD_MONTHS[period];
  const month = Number(day.slice(5, 7)) - 1;
  const first = month - (month % span) + 1;
  return dayStartIn(
    `${day.slice(0, 5)}${String(first).padStart(2, "0")}-01`,
    tz
  );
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
    Number(day.slice(0, 4)) * 12 +
    Number(day.slice(5, 7)) -
    1 +
    amount * PERIOD_MONTHS[period];
  const year = Math.floor(months / 12);
  const month = months - year * 12 + 1;
  return dayStartIn(
    `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`,
    tz
  );
}

// ── THE ONE DATE RULE: a whole day, a deadline, a trigger ──────────────────

/**
 * THE ONE DATE RULE (time plan c083faca: "a date with no time stays a date,
 * never midnight UTC"; the deadline/trigger split is the lead's default, the
 * plan being silent on it). Every reader of a stored date asks it: Waits,
 * holds, an ask's `answerBy`, the status watcher, repeating items, signals.
 *
 *  - A WHOLE DAY ({@link wholeDayOf}): `2026-12-20`, or that day written as
 *    midnight with no or a zero offset (`2026-12-20T00:00:00.000Z`, how a
 *    date picker stores a plain date). It is the OWNER's calendar day.
 *  - Anything else that parses is an INSTANT ({@link instantIn}); a time with
 *    no offset (`2026-12-20T09:00`) is a wall-clock time in the OWNER's zone,
 *    never the server's.
 *
 * On a whole day:
 *  - a DEADLINE ("answer by", "due", "late") falls due at the END of the
 *    owner's day: {@link dueAtIn};
 *  - a TRIGGER (a wake, a date Wait, a dated hold's resume) fires at the
 *    START of the owner's day: {@link startsAtIn}.
 */
const WHOLE_DAY_RE =
  /^\d{4}-\d{2}-\d{2}(?:T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?)?$/;

/** `true` for a WHOLE-DAY value (see THE ONE DATE RULE above). */
export function isWholeDayValue(value: string): boolean {
  return WHOLE_DAY_RE.test(value.trim());
}

/**
 * The calendar day a whole-day value names (`YYYY-MM-DD`), or `null` when
 * `value` is not a whole-day value or names no real day ("2026-02-31").
 */
export function wholeDayOf(value: string): string | null {
  const v = value.trim();
  if (!isWholeDayValue(v)) return null;
  const day = v.slice(0, 10);
  if (!DATE_RE.test(day)) return null;
  return dateOfDayNumber(dayNumber(day)) === day ? day : null;
}

/** A date-time with NO offset: a wall-clock reading, its zone left unsaid. */
const LOCAL_TIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/;

/**
 * The instant wall-clock reading `wall` (UTC-epoch ms of the reading) names
 * in `tz`. A reading that occurs twice (DST ends) is its FIRST occurrence; a
 * reading the clock skips (DST starts) moves forward by the gap (time plan
 * T3: the next valid time that day).
 */
function wallTimeIn(wall: number, tz: string): number {
  const ms = ((wall % 1000) + 1000) % 1000;
  const whole = wall - ms;
  const offsets = new Set(
    [whole - DAY_MS, whole, whole + DAY_MS].map((t) => wallMs(t, tz) - t)
  );
  let best = Number.POSITIVE_INFINITY;
  let skipped = Number.POSITIVE_INFINITY;
  for (const off of offsets) {
    const t = whole - off;
    const read = wallMs(t, tz);
    if (read === whole) best = Math.min(best, t);
    else if (read > whole) skipped = Math.min(skipped, t);
  }
  const at = Number.isFinite(best) ? best : skipped;
  return (Number.isFinite(at) ? at : whole - (wallMs(whole, tz) - whole)) + ms;
}

/**
 * The instant (epoch ms) a date-time names for an owner in `tz`: with an
 * offset, that instant; with none (`2026-12-20T09:00`), that wall-clock time
 * in `tz` (UTC when unknown), never the server's. `null` when it is no date.
 * A whole day is not an instant: ask {@link dueAtIn} or {@link startsAtIn}.
 */
export function instantIn(
  value: string,
  tz: string = DEFAULT_TIME_ZONE
): number | null {
  const v = value.trim();
  const m = LOCAL_TIME_RE.exec(v);
  if (m) {
    const [y, mo, d, h, mi, sec, frac] = m.slice(1).map((x) => x ?? "0");
    const day = v.slice(0, 10);
    if (dateOfDayNumber(dayNumber(day)) !== day) return null;
    if (Number(h) > 23 || Number(mi) > 59 || Number(sec) > 59) return null;
    const wall = Date.UTC(
      Number(y),
      Number(mo) - 1,
      Number(d),
      Number(h),
      Number(mi),
      Number(sec),
      Math.floor(Number(`0.${frac}`) * 1000)
    );
    return wallTimeIn(wall, timeZoneOr(tz));
  }
  const at = Date.parse(v);
  return Number.isFinite(at) ? at : null;
}

/**
 * `true` when reading `value` needs its owner's zone: a whole day, or a
 * date-time with no offset. An instant with its offset needs none.
 */
export function dateNeedsZone(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const v = value.trim();
  return wholeDayOf(v) !== null || LOCAL_TIME_RE.test(v);
}

/**
 * THE DEADLINE rule: the instant (epoch ms) a due value falls due for an
 * owner whose zone is `tz`.
 *   - a whole-day value: the END of that calendar day in `tz` (the first
 *     instant of the next day there), so a thing due on the 20th is late from
 *     the 21st in its owner's day, never from UTC's 21st;
 *   - a date-time: its instant ({@link instantIn}).
 * `null` when the value is not a date. `tz` defaults to UTC; an unknown zone
 * reads as UTC ({@link timeZoneOr}). The status watcher's "late", the
 * repeating items' "past due" and an ask's `answerBy` all ask this.
 */
export function dueAtIn(
  value: unknown,
  tz: string = DEFAULT_TIME_ZONE
): number | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v === "") return null;
  if (isWholeDayValue(v)) {
    const day = wholeDayOf(v);
    if (day === null) return null;
    return dayStartIn(addCalendarDays(day, 1), timeZoneOr(tz)).getTime();
  }
  return instantIn(v, tz);
}

/**
 * THE TRIGGER rule: the instant (epoch ms) a date fires for an owner whose
 * zone is `tz`: a whole-day value at the START of that calendar day in `tz`;
 * a date-time at its instant ({@link instantIn}). `null` when it is no date.
 * A date Wait, a wake and a dated hold's resume all ask this.
 */
export function startsAtIn(
  value: unknown,
  tz: string = DEFAULT_TIME_ZONE
): number | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v === "") return null;
  if (isWholeDayValue(v)) {
    const day = wholeDayOf(v);
    return day === null ? null : dayStartIn(day, timeZoneOr(tz)).getTime();
  }
  return instantIn(v, tz);
}

/** `true` once `value` has fallen due at `now` in `tz` ({@link dueAtIn}). */
export function isPastDueIn(
  value: unknown,
  tz: string,
  now: Date | number = Date.now()
): boolean {
  const due = dueAtIn(value, tz);
  return due !== null && due <= (typeof now === "number" ? now : now.getTime());
}

/**
 * The calendar day in `tz` a due value falls on: a whole-day value's own day
 * (whatever the zone), a timestamp's local day in `tz`. `null` when it is not
 * a date. What "due today / tomorrow / in 3 days" counts from.
 */
export function dueDayIn(
  value: unknown,
  tz: string = DEFAULT_TIME_ZONE
): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v === "") return null;
  if (isWholeDayValue(v)) return wholeDayOf(v);
  const at = instantIn(v, tz);
  return at !== null ? calendarDayIn(at, timeZoneOr(tz)) : null;
}
