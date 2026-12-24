/**
 * The TIME reads a frame may ask for (frame contract 33): what happened in a
 * window (`events.window`) and what is dated in it (`entities.window`). Each
 * answer is an ALLOWLIST over the row its procedure returns, like
 * `relationsFromAnswer`: a column added to a table later reaches no frame
 * until it is named here. An answer without its list was not that read: it
 * throws, so the frame gets an error, never an empty window.
 *
 * Both windows are `[from, to)` and at most {@link TIME_READ_MAX_DAYS} wide:
 * a read of time is always bounded, so the `events` hypertable plans and scans
 * only the chunks of the window.
 */
import { DURATIONS } from "../time/durations.js";

const recordOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const textOrNull = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
function listOf(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} could not be read.`);
  return value;
}

/**
 * THE time caps (founder, 14 Dec 2026: "the time limit should possibly be
 * extended ... only if we filter to one or a few objects; and a 1-year cap
 * would be interesting for certain use cases"): how wide one time read may
 * be scales with how narrow its scope is. ONE constant: every time read and
 * the time-architecture plan (research session 9c36edea) read and extend it,
 * never a second number.
 *
 *  - `happened` (`events.window`): `wideDays` for a space or the pod,
 *    `narrowedDays` for one session or named event types, `namedDays` for at
 *    most `namedMax` named subjects of named subject types (the subject index
 *    is then probed on its leading column).
 *  - `dated` (`entities.window`, a kind's board and flow `windowDays`):
 *    `wideDays` for a space or a project, `narrowedDays` for a read narrowed
 *    to one kind or named things.
 *  - `priorSettledRunDays`: how far before its cursor the change feed looks
 *    for an earlier settled run of the same key (decision 7d2c2899).
 *
 * MEASURED on the founder's pod (14 Dec 2026, read-only, 101-row pages under
 * the events floor): pod-wide 31 d plans in 2-10 ms and runs in 78-82 ms, 93 d
 * 72-76 ms (the floor's cost, not the range's); one subject (13,534 events a
 * year) over 366 d 4-8 ms, the 50 busiest subjects over 366 d 1.7-2.0 ms; a
 * subject with ONE event over 366 d 92-125 ms without its subject type and
 * 3-4 ms with it; one type (dev.pr_merged) over 93 d 1.1-1.5 ms; one session
 * whose events sit in compressed chunks over 93 d 205-354 ms.
 */
export const TIME_READ_CAPS = Object.freeze({
  happened: Object.freeze({
    wideDays: DURATIONS.readCapMonth.days,
    narrowedDays: DURATIONS.readCapQuarter.days,
    namedDays: DURATIONS.readCapYear.days,
    namedMax: 50,
  }),
  dated: Object.freeze({
    wideDays: DURATIONS.readCapQuarter.days,
    narrowedDays: DURATIONS.readCapYear.days,
  }),
  priorSettledRunDays: 7,
});

/**
 * The widest window a read of what is DATED may ask for without naming
 * things: `TIME_READ_CAPS.dated.wideDays` (frame contract 33's flat cap).
 */
export const TIME_READ_MAX_DAYS = TIME_READ_CAPS.dated.wideDays;

/**
 * The lower bound a BROAD read of what happened takes when its caller names
 * no start (`events.read`, `events.search`, `events.count`, the system event
 * reads): {@link TIME_READ_CAPS}`.happened.narrowedDays` before its upper
 * bound (or now). A constant computed here, so the events hypertable plans
 * only the chunks it covers.
 *
 * Only a BROAD read (no session, app, subject, actor or correlation) takes
 * it. A read narrowed by an identity is a history (a thing's history, an
 * app's activity, a session's whole lens): its callers page it to the start
 * (browser ThingHistory and AppActivityPage, relay ThingStatus, the session
 * lens), and its identity index keeps it cheap without a bound (a thing's
 * history, founder's pod: 10 ms warm planning + 2 ms, against 7-13 + 1 ms
 * bounded to a year), so it keeps no default.
 */
export function happenedDefaultSince(until: Date = new Date()): Date {
  return new Date(
    until.getTime() - TIME_READ_CAPS.happened.narrowedDays * DAY_MS
  );
}

/** How narrow an `events.window` read is: what it names. */
export interface HappenedWindowScope {
  /** How many subjects it names (`subjectIds`). */
  subjectIds?: number;
  /** Whether it names their subject types (`subjectTypes`). */
  subjectTypes?: boolean;
  /** Whether it reads one session (`sessionId`). */
  sessionId?: boolean;
  /** Whether it names exact event types (`types`). */
  types?: boolean;
  /**
   * Whether it reads one PROJECT (`projectId`: its filed records and its
   * sessions). A project is a BROAD scope: it never widens the window by
   * itself; named types or subjects inside it still do.
   */
  projectId?: boolean;
}

/**
 * The widest window an `events.window` read of this scope may ask for
 * ({@link TIME_READ_CAPS}`.happened`): named subjects of named subject types
 * (at most `namedMax`) a year, one session or named event types a quarter,
 * anything else a month.
 */
export function happenedWindowMaxDays(scope: HappenedWindowScope): number {
  const caps = TIME_READ_CAPS.happened;
  const named = scope.subjectIds ?? 0;
  if (named > 0 && named <= caps.namedMax && scope.subjectTypes) {
    return caps.namedDays;
  }
  if (named > 0 || scope.sessionId || scope.types) return caps.narrowedDays;
  return caps.wideDays;
}

/**
 * How a read of what happened reaches a wider window than `maxDays` (the cap
 * {@link happenedWindowMaxDays} gave it), in the door's own parameter names:
 * `narrowed` widens a month to a quarter, `named` to a year. Undefined when
 * nothing widens it (it already reads a year).
 */
export function happenedWiderWith(
  maxDays: number,
  names: { narrowed: string; named: string }
): string | undefined {
  const caps = TIME_READ_CAPS.happened;
  const named = `${names.named} (up to ${caps.namedDays} days)`;
  if (maxDays === caps.wideDays) {
    return `name ${names.narrowed} (up to ${caps.narrowedDays} days) or ${named}`;
  }
  if (maxDays === caps.narrowedDays) return `name ${named}`;
  return undefined;
}

/**
 * THE refusal of a time read past its cap, on every time door: the cap, and
 * how to read more, consecutive windows or (`widerWith`, from the door) the
 * narrower scope whose cap is wider.
 */
export function timeCapRefusal(maxDays: number, widerWith?: string): string {
  return `This read spans at most ${maxDays} days for its scope: ask for consecutive windows (the end of one is the start of the next)${widerWith ? `, or ${widerWith}` : ""}.`;
}

/** The rows one `events.window` page carries by default. */
export const EVENTS_WINDOW_DEFAULT_LIMIT = 100;
/** The most rows one `events.window` page carries. */
export const EVENTS_WINDOW_MAX_LIMIT = 200;
/** The most dated things one `entities.window` answer carries for a frame. */
export const ENTITIES_WINDOW_FRAME_MAX_LIMIT = 200;
/**
 * The phases of an event type that are governance traffic, not something
 * that happened (`entity.create.requested`): an `events.window` read leaves
 * them out unless it names its `types`.
 */
export const EVENTS_WINDOW_INTENT_PHASES = ["requested", "validated"] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Why a window `[from, to)` cannot be read, or null when it can: both ends
 * are instants, `from` is before `to`, and it spans at most `maxDays` days
 * (default {@link TIME_READ_MAX_DAYS}; an `events.window` read passes
 * {@link happenedWindowMaxDays} of its scope). Past the cap it says
 * {@link timeCapRefusal}, with `widerWith` when the door has a narrower scope.
 */
export function timeWindowProblem(
  from: Date,
  to: Date,
  maxDays: number = TIME_READ_MAX_DAYS,
  widerWith?: string
): string | null {
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) {
    return "A window needs `from` and `to`, two ISO-8601 instants.";
  }
  if (!(from.getTime() < to.getTime())) {
    return "A window's `from` must be before its `to` (`to` is exclusive).";
  }
  if (to.getTime() - from.getTime() > maxDays * DAY_MS) {
    return timeCapRefusal(maxDays, widerWith);
  }
  return null;
}

// ── events.window ────────────────────────────────────────────────────────────

/** Who did it: a person, or an agent acting for one. */
export interface EventsWindowActor {
  kind: "person" | "agent";
  id: string;
}

/** One thing that happened, lean: never its payload. */
export interface EventsWindowItem {
  id: string;
  /** When it happened, ISO-8601 at microsecond precision. */
  at: string;
  /** The event's type (`entity.update.completed`, `dev.pr_merged`...). */
  type: string;
  /** What it happened to; `name` when the viewer may read it. */
  subject: { type: string; id: string; name?: string } | null;
  workspaceId: string | null;
  sessionId: string | null;
  actor: EventsWindowActor | null;
}

/** One page of `events.window`, newest first. */
export interface EventsWindowAnswer {
  from: string;
  to: string;
  items: EventsWindowItem[];
  /** Pass back as `cursor` for the next (older) page; null on the last. */
  nextCursor: string | null;
  /**
   * `"scope"`: the read's scope (a project's records and sessions) held more
   * things than one read names; the page covers the first of them only.
   */
  truncated?: "scope";
}

/**
 * A keyset cursor: the last row's microsecond timestamp and its id. A cursor
 * that is not one is null (the door answers 400).
 */
export function encodeEventsWindowCursor(at: string, id: string): string {
  return `${at}~${id}`;
}

const CURSOR =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z)~([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function decodeEventsWindowCursor(
  cursor: string
): { at: string; id: string } | null {
  const m = CURSOR.exec(cursor);
  return m ? { at: m[1]!, id: m[2]! } : null;
}

/**
 * An `events.window` procedure answer → what a frame receives: the allowlist
 * above, at most {@link EVENTS_WINDOW_MAX_LIMIT} rows. A row with no id or no
 * time is dropped.
 */
export function eventsWindowAnswer(answer: unknown): EventsWindowAnswer {
  const read = recordOf(answer);
  const rows = listOf(read.items, "What happened");
  const items: EventsWindowItem[] = [];
  for (const r of rows.slice(0, EVENTS_WINDOW_MAX_LIMIT).map(recordOf)) {
    const id = textOrNull(r.id, 64);
    const at = textOrNull(r.at, 40);
    if (!id || !at) continue;
    const subject = recordOf(r.subject);
    const subjectType = textOrNull(subject.type, 64);
    const subjectId = textOrNull(subject.id, 200);
    const subjectName = textOrNull(subject.name, 200);
    const actor = recordOf(r.actor);
    const actorId = textOrNull(actor.id, 200);
    items.push({
      id,
      at,
      type: textOrNull(r.type, 200) ?? "",
      subject:
        subjectType && subjectId
          ? {
              type: subjectType,
              id: subjectId,
              ...(subjectName ? { name: subjectName } : {}),
            }
          : null,
      workspaceId: textOrNull(r.workspaceId, 64),
      sessionId: textOrNull(r.sessionId, 64),
      actor:
        actorId && (actor.kind === "person" || actor.kind === "agent")
          ? { kind: actor.kind, id: actorId }
          : null,
    });
  }
  return {
    from: textOrNull(read.from, 40) ?? "",
    to: textOrNull(read.to, 40) ?? "",
    items,
    nextCursor: textOrNull(read.nextCursor, 200),
  };
}

// ── entities.window ──────────────────────────────────────────────────────────

/** A date of a thing that fell in the window (`TimeWindowMatch`, lean). */
export interface EntitiesWindowMatch {
  at: string;
  /** An all-day date: its day (YYYY-MM-DD), to place by day, not by `at`. */
  day?: string;
  field: string;
  role: string;
  via: "kind" | "role";
  roleSlug?: string;
  status?: string | null;
  statusCategory?: string | null;
}

/** One dated thing: identity, status and the dates that matched. */
export interface EntitiesWindowItem {
  id: string;
  title: string | null;
  kind: string;
  workspaceId: string | null;
  status: string | null;
  statusCategory: string | null;
  /** The dates inside the window, earliest first. */
  matched: EntitiesWindowMatch[];
  /**
   * Its start → end, when the span covers the whole window (it began before
   * and ends after it, so no date of it is inside).
   */
  span?: { start: EntitiesWindowSpanEnd; end: EntitiesWindowSpanEnd };
}

/** One end of a span: the instant, its day when all-day, the field. */
export interface EntitiesWindowSpanEnd {
  at: string;
  day?: string;
  field: string;
}

const spanEnd = (v: unknown): EntitiesWindowSpanEnd | null => {
  const e = recordOf(v);
  const at = textOrNull(e.at, 40);
  const field = textOrNull(e.field, 100);
  if (!at || !field) return null;
  const day = textOrNull(e.day, 10);
  return { at, ...(day ? { day } : {}), field };
};

/** What is dated in a window, across kinds. */
export interface EntitiesWindowAnswer {
  from: string;
  to: string;
  items: EntitiesWindowItem[];
  /** True when more things were dated than were returned: ask a narrower window. */
  truncated: boolean;
  /** How many dated fields were looked at: 0 = nothing declares a date. */
  temporalFields: number;
}

/**
 * An `entities.window` procedure answer (`readTimeWindow`, lean) → what a
 * frame receives: the allowlist above, never a thing's properties.
 */
export function entitiesWindowAnswer(answer: unknown): EntitiesWindowAnswer {
  const read = recordOf(answer);
  const rows = listOf(read.items, "What is dated");
  const items: EntitiesWindowItem[] = [];
  for (const r of rows
    .slice(0, ENTITIES_WINDOW_FRAME_MAX_LIMIT)
    .map(recordOf)) {
    const id = textOrNull(r.id, 64);
    const kind = textOrNull(r.kind, 100);
    if (!id || !kind) continue;
    const matched: EntitiesWindowMatch[] = [];
    for (const m of (Array.isArray(r.matched) ? r.matched : []).map(recordOf)) {
      const at = textOrNull(m.at, 40);
      const field = textOrNull(m.field, 100);
      const role = textOrNull(m.role, 20);
      if (!at || !field || !role) continue;
      const day = textOrNull(m.day, 10);
      const roleSlug = textOrNull(m.roleSlug, 100);
      matched.push({
        at,
        ...(day ? { day } : {}),
        field,
        role,
        via: m.via === "role" ? "role" : "kind",
        ...(roleSlug ? { roleSlug } : {}),
        ...(m.via === "role"
          ? {
              status: textOrNull(m.status, 100),
              statusCategory: textOrNull(m.statusCategory, 40),
            }
          : {}),
      });
    }
    const span = recordOf(r.span);
    const start = spanEnd(span.start);
    const end = spanEnd(span.end);
    items.push({
      id,
      title: textOrNull(r.title, 300),
      kind,
      workspaceId: textOrNull(r.workspaceId, 64),
      status: textOrNull(r.status, 100),
      statusCategory: textOrNull(r.statusCategory, 40),
      matched,
      ...(start && end ? { span: { start, end } } : {}),
    });
  }
  return {
    from: textOrNull(read.from, 40) ?? "",
    to: textOrNull(read.to, 40) ?? "",
    items,
    truncated:
      read.truncated === true || rows.length > ENTITIES_WINDOW_FRAME_MAX_LIMIT,
    temporalFields:
      typeof read.temporalFields === "number" ? read.temporalFields : 0,
  };
}
