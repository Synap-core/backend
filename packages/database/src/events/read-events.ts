/**
 * THE read door of the `events` log (design "One event log that scales",
 * revision 2, pod document 4bf699b6, option L1, phase P5).
 *
 * `events` is ONE TimescaleDB hypertable holding every event of the pod
 * (weekly chunks, most of them compressed). What made it slow was never one
 * table holding many kinds of events: it was reads with no time bound (every
 * chunk planned: 33.6 ms planning + 157 ms against 2.6 ms + 24 ms bounded,
 * measured 17 Dec 2026). So the door makes the window REQUIRED:
 *
 *   readEvents({ streams: ["dev"], since }, (ev) =>
 *     db.select({ id: ev.c.id }).from(ev.from).where(and(ev.where, …)))
 *
 * - `since` is required. A reader that truly needs all history says so:
 *   `since: EVENTS_EPOCH` on a line carrying a `read-guard:` comment
 *   (`events-read-door.test.ts` refuses EVENTS_EPOCH without it).
 * - `types` narrows to event types, `streams` to streams
 *   (`@synap-core/types/events` EVENT_STREAM_BY_SUBJECT: product, work, dev,
 *   system). Neither: every type inside the window.
 * - The reader builds its own select, joins, groupBy and order against
 *   `ev.from` and `ev.c`, and ANDs `ev.where` into its predicate. It never
 *   names the `events` table itself: the direct readers left are an
 *   allowlist that may only shrink (`events-read-door.test.ts`).
 *
 * THE L2 SEAM (the founder asked to keep it possible). L2 = one physical
 * hypertable per stream behind one logical log. When it comes, the readers
 * that go through this door are not edited; what changes is:
 *   - the writer routes a row by `eventStreamOfSubject(row.subjectType)`;
 *   - here, `from` becomes the stream's table when the selector names one
 *     stream, or a `UNION ALL` subquery over the streams' tables with the same
 *     column names; `c` becomes that source's columns;
 *   - the visibility floor (`packages/api/src/access/event-visibility.ts`),
 *     which builds its predicate on the `events` table's columns, builds it
 *     on the source's columns instead;
 *   - the projection triggers (`repo_state`, `session_activity`: 0548, 0549)
 *     are created on each stream's table, one set per table.
 * Readers keep compiling and keep their meaning because they only ever see
 * `from`, `c` and `where`. Suggested trigger for L2 (inferred, to measure):
 * one stream above about 1M rows a week, or a stream that needs its own
 * retention. Neither holds today.
 */

import { and, gte, inArray, lt, notInArray, sql, type SQL } from "drizzle-orm";
import {
  subjectTypesOfStreams,
  type EventStream,
} from "@synap-core/types/events";
import { events } from "../schema/index.js";

/**
 * The lower bound for a reader that needs ALL history. Use it only on a line
 * carrying a `read-guard:` comment with its reason: an all-history read plans
 * every chunk.
 */
export const EVENTS_EPOCH = new Date(0);

/** What an undo of a goal's move puts back (`goal-move-apply.ts`). */
export const GOAL_MOVE_RECORD_TYPE = "track.move.recorded";
/** Who opened a skill to every space or undid it (`skill-opened-record.ts`). */
export const SKILL_REACH_RECORD_TYPE = "skill.reach.recorded";
/** One send of the standing rules, one skill load (`delivery-record.ts`). */
export const STANDING_SENT_RECORD_TYPE = "standing.send.recorded";
export const SKILL_LOAD_RECORD_TYPE = "skill.load.recorded";

/**
 * Records the pod keeps for ONE reader of its own, in the log because they are
 * facts of an instant and live as long as it does. No general read returns
 * them: not the repository's searches, not a lookup by id, not the visibility
 * floor; and no hook of the log hears them (realtime, SSE, pod sync). Their
 * reader names the type, and filters for the person who asks. Never named
 * `.completed`: that is the suffix pod sync sends to other pods.
 */
export const OWN_READER_EVENT_TYPES = [
  GOAL_MOVE_RECORD_TYPE,
  SKILL_REACH_RECORD_TYPE,
  STANDING_SENT_RECORD_TYPE,
  SKILL_LOAD_RECORD_TYPE,
] as const;

/**
 * How long this pod keeps its events, in days (the retention an operator set,
 * 0237), or `null`: kept for good.
 */
export async function eventsKeptForDays(reader: {
  execute: (query: SQL) => PromiseLike<unknown>;
}): Promise<number | null> {
  const rowsOf = (r: unknown) =>
    (Array.isArray(r) ? r : ((r as { rows?: unknown[] }).rows ?? [])) as Array<
      Record<string, unknown>
    >;
  const [jobs] = rowsOf(
    await reader.execute(
      sql`select to_regclass('timescaledb_information.jobs')::text as jobs`
    )
  );
  if (!jobs?.jobs) return null;
  const [kept] = rowsOf(
    await reader.execute(
      sql`select extract(epoch from (config->>'drop_after')::interval) / 86400 as days
            from timescaledb_information.jobs
           where proc_name = 'policy_retention' and hypertable_name = 'events'
           limit 1`
    )
  );
  return kept?.days == null ? null : Number(kept.days);
}

/** The time window of a read: `since` inclusive, `until` exclusive. */
export interface EventsWindow {
  since: Date;
  until?: Date;
}

/** Which events: by type, by stream, or (neither) every type in the window. */
export type EventsSelector =
  | { types: readonly string[]; streams?: never }
  | { streams: readonly EventStream[]; types?: never }
  | { types?: undefined; streams?: undefined };

export type EventsRead = EventsWindow & EventsSelector;

/** What a reader builds its query against. */
export interface EventsSource {
  /** The source to select FROM (`.from(ev.from)`). */
  from: typeof events;
  /** Its columns (`ev.c.timestamp`, `ev.c.sessionId`…). */
  c: typeof events;
  /** The window and the selector: AND it into the reader's own predicate. */
  where: SQL;
}

/** The predicate of a read: its window, then its selector. */
export function eventsReadWhere(read: EventsRead): SQL {
  const { since, until } = read;
  if (!(since instanceof Date) || Number.isNaN(since.getTime())) {
    throw new TypeError("readEvents: `since` must be a valid Date");
  }
  const parts: SQL[] = [gte(events.timestamp, since)];
  if (until) parts.push(lt(events.timestamp, until));
  // A record with a reader of its own is read only by naming its type.
  if (!read.types) {
    parts.push(notInArray(events.type, [...OWN_READER_EVENT_TYPES]));
  }
  if (read.types) {
    // An empty list selects nothing, never everything.
    parts.push(
      read.types.length ? inArray(events.type, [...read.types]) : sql`false`
    );
  } else if (read.streams) {
    const subjects = subjectTypesOfStreams(read.streams);
    parts.push(
      subjects.length ? inArray(events.subjectType, subjects) : sql`false`
    );
  }
  return and(...parts)!;
}

/**
 * Read the `events` log through its one door: `build` gets the source, its
 * columns and the read's predicate, and returns the reader's own query.
 */
export function readEvents<T>(
  read: EventsRead,
  build: (ev: EventsSource) => T
): T {
  return build({ from: events, c: events, where: eventsReadWhere(read) });
}
