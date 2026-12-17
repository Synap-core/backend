/**
 * The agent's own clock for many sessions, in one read: the needs-you rule's
 * Working clock (`sessionLastAgentWorkSql`, @synap/database
 * `needs-you-predicate.ts`). Its own module, importing only the database, so
 * the runs feed (`runs/index.ts`) reads it without pulling the liveness
 * read's imports.
 */
import {
  db,
  inArray,
  drizzleSql as sql,
  focusSessions,
  readSessionClockPage,
  sessionAgentEventClocks,
  sessionLastAgentWorkSql,
} from "@synap/database";

function toTime(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * The agent's own clock for each session: the needs-you rule's Working clock
 * (`sessionLastAgentWorkSql`), keyed by session id, `null` when it has no
 * agent evidence of work. ONE grouped read for the page: the clocks read its
 * agent events and room posts in one pass each, joined in (per row it
 * decompressed the events hypertable, and walked a room many sessions share,
 * once per session each). Read by `loadSessionLiveness` (`lastAgentWorkAt`) and by the
 * runs feed's `lastActivityAt` (the clock the reapers read). The values are
 * SHOWN, so the clocks read events from the page's floor (`readSessionClockPage`),
 * never from a time window: exact, and the `events` hypertable is planned
 * only from the floor (unbounded, 76 ms of planning a call on the founder's
 * pod, 17 Dec 2026). THROWS on a failed read: the caller says what a failure
 * means.
 */
export async function readSessionAgentWorkAt(
  ids: readonly string[]
): Promise<Map<string, Date | null>> {
  const out = new Map<string, Date | null>();
  if (ids.length === 0) return out;
  const page = await readSessionClockPage(ids, db);
  if (!page) return out;
  const clocks = sessionAgentEventClocks("focus_sessions", ids, { page });
  const rows = await db
    .select({
      sessionId: focusSessions.id,
      at: sql<
        Date | string | null
      >`${sessionLastAgentWorkSql("focus_sessions", clocks)}`,
    })
    .from(focusSessions)
    .leftJoin(clocks.table, clocks.on)
    .where(inArray(focusSessions.id, [...ids]));
  for (const r of rows) {
    const t = toTime(r.at);
    out.set(r.sessionId, t === null ? null : new Date(t));
  }
  return out;
}
