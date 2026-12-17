/**
 * The constant floor a page of sessions gives its agent clocks
 * (`SessionClockPage`, `sessionAgentEventClocks` `page`): read ONCE, before
 * the clocks, so the `events` hypertable is planned only from the floor (an
 * unbounded read planned all of its chunks: 76 ms a call on the founder's
 * pod, 17 Dec 2026). The floor rests on `SESSION_CLOCK_FLOOR_SLACK_MS`.
 */

import { sql as drizzleSql, type AnyColumn, type SQL } from "drizzle-orm";
import type { db } from "../client-pg.js";
import {
  SESSION_CLOCK_FLOOR_SLACK_MS,
  type SessionClockPage,
} from "./needs-you-predicate.js";

/** One session of a page: what its floor is made of. */
export interface SessionClockPageRow {
  id: string;
  createdAt: Date | string;
  startedAt: Date | string | null;
}

function ms(v: Date | string): number {
  return v instanceof Date ? v.getTime() : new Date(v).getTime();
}

/** The page's floor from its rows; `null` for no row (nothing to read). */
export function sessionClockPageOf(
  rows: readonly SessionClockPageRow[]
): SessionClockPage | null {
  if (rows.length === 0) return null;
  const oldest = Math.min(
    ...rows.map((r) =>
      r.startedAt === null
        ? ms(r.createdAt)
        : Math.min(ms(r.createdAt), ms(r.startedAt))
    )
  );
  return {
    eventsFloor: new Date(oldest - SESSION_CLOCK_FLOOR_SLACK_MS),
    noStartIds: rows.filter((r) => r.startedAt === null).map((r) => r.id),
  };
}

/**
 * The floor of the sessions `ids`, in one read by primary key; `null` when
 * none of them exists. `database` is the caller's (a test's mocked `db`
 * reaches it; this package's own client would not). THROWS on a failed read:
 * the caller's read fails with it, as its clocks would have.
 */
export async function readSessionClockPage(
  ids: readonly string[],
  database: typeof db
): Promise<SessionClockPage | null> {
  if (ids.length === 0) return null;
  const result = (await database.execute(drizzleSql`
    SELECT ny_cp_s.id AS id, ny_cp_s.created_at AS "createdAt",
           ny_cp_s.started_at AS "startedAt"
      FROM focus_sessions ny_cp_s
     WHERE ny_cp_s.id = ANY(${`{${ids.join(",")}}`}::uuid[])
  `)) as unknown as { rows: SessionClockPageRow[] } | SessionClockPageRow[];
  return sessionClockPageOf(Array.isArray(result) ? result : result.rows);
}

/**
 * SQL boolean: an event stamped `eventTimestamp` may be attributed to the
 * session `sessionId` after the fact without breaking the clock floor: it is
 * no older than the session's `least(created_at, started_at)` minus
 * `SESSION_CLOCK_FLOOR_SLACK_MS`. Every write that moves an event onto a
 * session carries it (`clock-floor-writers.tripwire.test.ts`); an older
 * event keeps no session (false, also for a session that does not exist).
 */
export function eventWithinSessionClockFloorSql(
  eventTimestamp: SQL | AnyColumn,
  sessionId: string
): SQL {
  return drizzleSql`coalesce(${eventTimestamp} >= (
      SELECT least(ny_cf.created_at, ny_cf.started_at) FROM focus_sessions ny_cf
       WHERE ny_cf.id = ${sessionId}::uuid
    ) - ${`${SESSION_CLOCK_FLOOR_SLACK_MS} milliseconds`}::interval, false)`;
}
