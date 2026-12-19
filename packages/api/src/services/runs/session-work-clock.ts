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
 * agent events' maxima from their projection (`session_agent_clock`, 0550, a
 * key lookup per session; the log itself planned and decompressed every
 * chunk) and its room posts in one pass, joined in. Read by
 * `loadSessionLiveness` (`lastAgentWorkAt`) and by the runs feed's
 * `lastActivityAt` (the clock the reapers read). THROWS on a failed read:
 * the caller says what a failure means.
 */
export async function readSessionAgentWorkAt(
  ids: readonly string[]
): Promise<Map<string, Date | null>> {
  const out = new Map<string, Date | null>();
  if (ids.length === 0) return out;
  const clocks = sessionAgentEventClocks("focus_sessions", ids);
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
