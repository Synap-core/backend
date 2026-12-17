/**
 * The constant floors a page of sessions gives its agent clocks
 * (`SessionClockPage`, `sessionAgentEventClocks` `page`): read ONCE, before
 * the clocks, so the `events` hypertable is planned only from the floor (an
 * unbounded read planned all of its chunks: 76 ms a call on the founder's
 * pod, 17 Dec 2026). The floors rest on `SESSION_CLOCK_FLOOR_SLACK_MS`.
 */

import { sql as drizzleSql, type AnyColumn, type SQL } from "drizzle-orm";
import { db } from "../client-pg.js";
import {
  SESSION_CLOCK_FLOOR_SLACK_MS,
  type SessionClockPage,
} from "./needs-you-predicate.js";

/** One session of a page: what its floors are made of. */
export interface SessionClockPageRow {
  id: string;
  createdAt: Date | string;
  startedAt: Date | string | null;
  /** Its room's `created_at`, NULL when it has none. */
  roomCreatedAt: Date | string | null;
}

function ms(v: Date | string): number {
  return v instanceof Date ? v.getTime() : new Date(v).getTime();
}

/**
 * The page's floors from its rows; `null` for no row (nothing to read). A
 * page with no room reads no post: its posts floor is its events floor.
 */
export function sessionClockPageOf(
  rows: readonly SessionClockPageRow[]
): SessionClockPage | null {
  if (rows.length === 0) return null;
  const created = Math.min(...rows.map((r) => ms(r.createdAt)));
  const rooms = rows
    .map((r) => r.roomCreatedAt)
    .filter((v): v is Date | string => v !== null);
  const roomCreated = rooms.length > 0 ? Math.min(...rooms.map(ms)) : created;
  return {
    eventsFloor: new Date(created - SESSION_CLOCK_FLOOR_SLACK_MS),
    postsFloor: new Date(roomCreated - SESSION_CLOCK_FLOOR_SLACK_MS),
    noStartIds: rows.filter((r) => r.startedAt === null).map((r) => r.id),
  };
}

/**
 * SQL text columns, for a select over `focus_sessions` aliased `s`, that
 * {@link sessionClockPageOf} reads: `created_at`, `started_at` and the
 * room's `created_at` (a scalar read of `channels` by primary key).
 */
export function sessionClockPageColumns(s: string) {
  const a = drizzleSql.raw(s);
  return {
    createdAt: drizzleSql<Date | string>`${a}.created_at`,
    startedAt: drizzleSql<Date | string | null>`${a}.started_at`,
    roomCreatedAt: drizzleSql<
      Date | string | null
    >`(SELECT ny_cp_c.created_at FROM channels ny_cp_c WHERE ny_cp_c.id = ${a}.channel_id)`,
  };
}

/**
 * The floors of the sessions `ids`, in one read by primary key; `null` when
 * none of them exists. THROWS on a failed read: the caller's read fails with
 * it, as its clocks would have.
 */
export async function readSessionClockPage(
  ids: readonly string[],
  database: typeof db = db
): Promise<SessionClockPage | null> {
  if (ids.length === 0) return null;
  const c = sessionClockPageColumns("ny_cp_s");
  const result = (await database.execute(drizzleSql`
    SELECT ny_cp_s.id AS id, ${c.createdAt} AS "createdAt",
           ${c.startedAt} AS "startedAt", ${c.roomCreatedAt} AS "roomCreatedAt"
      FROM focus_sessions ny_cp_s
     WHERE ny_cp_s.id = ANY(${`{${ids.join(",")}}`}::uuid[])
  `)) as unknown as
    | { rows: SessionClockPageRow[] }
    | SessionClockPageRow[];
  return sessionClockPageOf(Array.isArray(result) ? result : result.rows);
}

/**
 * SQL boolean: an event stamped `eventTimestamp` may be attributed to the
 * session `sessionId` after the fact without breaking the clock floor: it is
 * no older than the session's `created_at` minus `SESSION_CLOCK_FLOOR_SLACK_MS`.
 * Every write that moves an event onto a session carries it
 * (`clock-floor-writers.tripwire.test.ts`); an older event keeps no session
 * (false, also for a session that does not exist).
 */
export function eventWithinSessionClockFloorSql(
  eventTimestamp: SQL | AnyColumn,
  sessionId: string
): SQL {
  return drizzleSql`coalesce(${eventTimestamp} >= (
      SELECT ny_cf.created_at FROM focus_sessions ny_cf WHERE ny_cf.id = ${sessionId}::uuid
    ) - ${`${SESSION_CLOCK_FLOOR_SLACK_MS} milliseconds`}::interval, false)`;
}
