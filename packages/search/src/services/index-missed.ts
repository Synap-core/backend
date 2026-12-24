/**
 * Search writes that did not reach the index — a DURABLE record.
 *
 * A write is indexed at once (`search-index` job → `indexNow`). When Typesense
 * cannot take it, the item goes to the in-memory fallback queue the
 * `search-bulk-index` cron flushes. That queue lives in the process: from
 * 1 Dec 12:59 to 3 Dec 11:38 UTC 2026 Typesense was wedged (finding
 * 31554d20), and the backend restarts of 2 Dec 22:04 and 3 Dec 04:16 dropped
 * the queue: 436 records (267 entities, 41 documents, 123 messages, 5 views)
 * whose last index write was lost, with nothing left to say so.
 *
 * So a miss is ALSO written here, per collection: the time of the latest
 * miss. The catch-up cron reads it and, once search is ready again, queues a
 * full reindex of those collections (upsert + prune: it covers every row, not
 * only the queued ones). A collection's mark is cleared only by a reindex that
 * STARTED after the mark: a miss during a reindex keeps its collection marked.
 *
 * Storage: `pod_settings.settings.searchIndexMissed` = { collection: ISO }
 * (the singleton row, same no-new-table pattern as `searchIndexVersions`).
 */

import { getDb, eq, drizzleSql } from "@synap/database";
import { podSettings } from "@synap/database/schema";

export const SEARCH_INDEX_MISSED_SETTING = "searchIndexMissed" as const;

/** Latest miss per collection, as stored. Malformed entries are dropped. */
export function parseSearchIndexMissed(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [collection, at] of Object.entries(raw)) {
    if (typeof at === "string" && Number.isFinite(Date.parse(at)))
      out[collection] = at;
  }
  return out;
}

async function podSettingsRowId(): Promise<string | null> {
  const db = await getDb();
  const [row] = await db
    .select({ id: podSettings.id })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return row?.id ?? null;
}

/**
 * Has this pod ever tracked misses? A pod that never did cannot know it
 * missed nothing (every pod before 3 Dec 2026 kept them in memory only), so the
 * jobs boot marks every collection once (`seedSearchMissTracking`): one full
 * reindex per pod, the same cost as an index version bump. After that the key
 * stays, `{}` once every mark is cleared.
 */
export async function isSearchMissTracked(): Promise<boolean> {
  const db = await getDb();
  const [row] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return row?.settings?.searchIndexMissed !== undefined;
}

/** The collections with a miss not yet covered by a reindex. */
export async function readSearchIndexMissed(): Promise<Record<string, string>> {
  const db = await getDb();
  const [row] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return parseSearchIndexMissed(row?.settings?.searchIndexMissed);
}

// One write per collection per minute per process: an outage fails every
// write, and each would otherwise rewrite the settings row. The in-memory
// queue still holds every item; the mark only has to say "this collection".
const MARK_EVERY_MS = 60_000;
const lastMarked = new Map<string, number>();

/** Record that a write of `collection` missed the index (latest time wins). */
export async function markSearchIndexMissed(
  collection: string,
  at: Date = new Date()
): Promise<void> {
  const prev = lastMarked.get(collection);
  if (prev !== undefined && at.getTime() - prev < MARK_EVERY_MS) return;
  const id = await podSettingsRowId();
  const iso = at.toISOString();
  const db = await getDb();
  if (id) {
    await db
      .update(podSettings)
      .set({
        settings: drizzleSql`jsonb_set(
          coalesce(${podSettings.settings}, '{}'::jsonb),
          '{searchIndexMissed}',
          coalesce(${podSettings.settings} -> 'searchIndexMissed', '{}'::jsonb)
            || jsonb_build_object(${collection}::text, ${iso}::text),
          true
        )`,
        updatedAt: new Date(),
      })
      .where(eq(podSettings.id, id));
  } else {
    await db.insert(podSettings).values({
      settings: { [SEARCH_INDEX_MISSED_SETTING]: { [collection]: iso } },
    });
  }
  lastMarked.set(collection, at.getTime());
}

/**
 * After a reindex of `collection` that started at `startedAt` succeeded:
 * clear its mark, only if the mark is older than that start (compared in SQL,
 * so a miss written meanwhile by another process is kept).
 */
export async function clearSearchIndexMissed(
  collection: string,
  startedAt: Date
): Promise<void> {
  const id = await podSettingsRowId();
  if (!id) return;
  const db = await getDb();
  await db
    .update(podSettings)
    .set({
      settings: drizzleSql`${podSettings.settings} #- ARRAY['searchIndexMissed', ${collection}::text]`,
      updatedAt: new Date(),
    })
    .where(
      drizzleSql`${podSettings.id} = ${id}
        AND (${podSettings.settings} -> 'searchIndexMissed' ->> ${collection}::text)::timestamptz
          < ${startedAt.toISOString()}::timestamptz`
    );
  lastMarked.delete(collection);
}
