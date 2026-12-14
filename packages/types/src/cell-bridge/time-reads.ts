/**
 * The TIME reads a frame may ask for (frame contract 33): what happened in a
 * window (`events.window`) and what is dated in it (`entities.window`). Each
 * answer is an ALLOWLIST over the row its procedure returns, like
 * `relationsFromAnswer`: a column added to a table later reaches no frame
 * until it is named here. An answer without its list was not that read: it
 * throws, so the frame gets an error, never an empty window.
 *
 * Both windows are `[from, to)` and at most {@link TIME_READ_MAX_DAYS} wide,
 * by scope: a read of time is always bounded, so the `events` hypertable plans
 * and scans only the chunks of the window.
 */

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
 * THE widest window one time read may ask for, by how narrow the read is: the
 * fewer things it reads, the longer it may look back. The founder's default
 * (14 Dec 2026, "30 days only if we filter to one or a few objects, and a
 * 1-year cap for certain use cases"), until his answer to the time-cap-policy
 * ask on session 9c36edea: change it HERE, every door reads it.
 *
 * Measured on his pod the same day (read-only EXPLAIN ANALYZE, a page of
 * 101): a page's cost is set by the newest chunk it reads and by what narrows
 * it, not by the width. One subject over a year: 15 ms plus 19-36 ms of
 * planning (a year is ~50 weekly chunks to plan; 31 days: 2-9 ms). Fifty
 * subjects with no subject type: 300-430 ms at 31 days, 93 days and a year
 * alike; with their type, 4 ms plus 46 ms of planning.
 */
export const TIME_READ_MAX_DAYS = {
  /** What happened, pod-wide or in a space (`events.window`): a month. */
  happened: 31,
  /** What happened in one session, or to some kinds (`subjectTypes`): a quarter. */
  happenedNarrowed: 93,
  /** What happened to at most 50 named things (`subjectIds`): a year. */
  happenedToThings: 366,
  /** What is dated in the window (`entities.window`): a quarter. */
  dated: 93,
} as const;

/** The scopes of {@link TIME_READ_MAX_DAYS}. */
export type TimeReadScope = keyof typeof TIME_READ_MAX_DAYS;

/**
 * The scope of an `events.window` read: named things widest, then one session
 * or some kinds, else pod-wide or a space.
 */
export function eventsWindowScope(read: {
  subjectIds?: readonly string[];
  sessionId?: string;
  subjectTypes?: readonly string[];
}): TimeReadScope {
  if (read.subjectIds?.length) return "happenedToThings";
  if (read.sessionId || read.subjectTypes?.length) return "happenedNarrowed";
  return "happened";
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
 * are instants, `from` is before `to`, and it spans at most the days
 * {@link TIME_READ_MAX_DAYS} gives its scope.
 */
export function timeWindowProblem(
  from: Date,
  to: Date,
  scope: TimeReadScope
): string | null {
  const maxDays = TIME_READ_MAX_DAYS[scope];
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) {
    return "A window needs `from` and `to`, two ISO-8601 instants.";
  }
  if (!(from.getTime() < to.getTime())) {
    return "A window's `from` must be before its `to` (`to` is exclusive).";
  }
  if (to.getTime() - from.getTime() > maxDays * DAY_MS) {
    return `This window spans at most ${maxDays} days; ask for consecutive windows (to of one = from of the next), or narrow the read.`;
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
