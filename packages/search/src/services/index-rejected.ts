/**
 * Search collections whose documents the index REFUSES — a durable record.
 *
 * A full reindex imports every row; Typesense answers per document. A
 * document the collection's schema refuses (a required field it lacks, a
 * wrong type) is not a transient miss: the same code gets the same answer on
 * every retry. On 3 Dec 2026 the founder's pod imported 0 of 36 agents
 * ("Field `workspaceId` has been declared in the schema, but is not found in
 * the document.", finding 2d40acc3) and the reindex still read as a success
 * in every place but one log line, while the catch-up cron would have
 * re-run it every 15 min forever.
 *
 * So a reindex with rejected documents is recorded here, per collection: when,
 * how many, Typesense's first answer and how many reindexes in a row it
 * happened. The pod-health `searchIndex` reading shows it (a warning: search
 * cannot hold some records); the catch-up stops retrying a collection after
 * REJECTED_RETRY_CAP reindexes; each jobs boot (a deploy is what can fix it)
 * retries it once. A reindex that imports every row clears it.
 *
 * Storage: `pod_settings.settings.searchIndexRejected` (the singleton row,
 * same no-new-table pattern as `searchIndexMissed`).
 */

import { getDb, eq, drizzleSql } from "@synap/database";
import { podSettings } from "@synap/database/schema";

export const SEARCH_INDEX_REJECTED_SETTING = "searchIndexRejected" as const;

/** Catch-up reindexes of a refused collection before it waits for a boot. */
export const REJECTED_RETRY_CAP = 3;

/** The first Typesense answer kept, at most this long (field names, no data). */
const ERROR_MAX = 300;

export interface SearchIndexRejection {
  /** When the latest reindex with rejected documents ended. */
  at: string;
  /** Documents rejected in that reindex. */
  rejected: number;
  /** Typesense's answer for the first rejected document. */
  error: string;
  /** Reindexes in a row that rejected documents. */
  attempts: number;
}

/** The record as stored. Malformed entries are dropped. */
export function parseSearchIndexRejected(
  raw: unknown
): Record<string, SearchIndexRejection> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, SearchIndexRejection> = {};
  for (const [collection, v] of Object.entries(raw)) {
    const r = v as Partial<SearchIndexRejection> | null;
    if (
      r &&
      typeof r === "object" &&
      typeof r.at === "string" &&
      Number.isFinite(Date.parse(r.at)) &&
      typeof r.rejected === "number" &&
      typeof r.attempts === "number"
    ) {
      out[collection] = {
        at: r.at,
        rejected: r.rejected,
        error: typeof r.error === "string" ? r.error : "",
        attempts: r.attempts,
      };
    }
  }
  return out;
}

/** Has the catch-up retried this collection enough? (A boot still retries.) */
export function isRejectionCapped(
  r: SearchIndexRejection | undefined
): boolean {
  return (r?.attempts ?? 0) >= REJECTED_RETRY_CAP;
}

export async function readSearchIndexRejected(): Promise<
  Record<string, SearchIndexRejection>
> {
  const db = await getDb();
  const [row] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return parseSearchIndexRejected(row?.settings?.searchIndexRejected);
}

/**
 * Record a reindex of `collection` that rejected `rejected` documents. The
 * attempt count is incremented in SQL, from the stored value.
 */
export async function recordSearchIndexRejected(
  collection: string,
  input: { rejected: number; error: string; at?: Date }
): Promise<void> {
  const db = await getDb();
  const iso = (input.at ?? new Date()).toISOString();
  const error = input.error.slice(0, ERROR_MAX);
  const [existing] = await db
    .select({ id: podSettings.id })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  if (!existing) {
    await db.insert(podSettings).values({
      settings: {
        [SEARCH_INDEX_REJECTED_SETTING]: {
          [collection]: {
            at: iso,
            rejected: input.rejected,
            error,
            attempts: 1,
          },
        },
      },
    });
    return;
  }
  await db
    .update(podSettings)
    .set({
      settings: drizzleSql`jsonb_set(
        coalesce(${podSettings.settings}, '{}'::jsonb),
        '{searchIndexRejected}',
        coalesce(${podSettings.settings} -> 'searchIndexRejected', '{}'::jsonb)
          || jsonb_build_object(${collection}::text, jsonb_build_object(
            'at', ${iso}::text,
            'rejected', ${input.rejected}::int,
            'error', ${error}::text,
            'attempts', coalesce(
              (${podSettings.settings} -> 'searchIndexRejected' -> ${collection}::text ->> 'attempts')::int,
              0
            ) + 1
          )),
        true
      )`,
      updatedAt: new Date(),
    })
    .where(eq(podSettings.id, existing.id));
}

/** A reindex of `collection` imported every row: clear its record. */
export async function clearSearchIndexRejected(
  collection: string
): Promise<void> {
  const db = await getDb();
  const [existing] = await db
    .select({ id: podSettings.id })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  if (!existing) return;
  await db
    .update(podSettings)
    .set({
      settings: drizzleSql`${podSettings.settings} #- ARRAY['searchIndexRejected', ${collection}::text]`,
      updatedAt: new Date(),
    })
    .where(
      drizzleSql`${podSettings.id} = ${existing.id}
        AND (${podSettings.settings} -> 'searchIndexRejected' -> ${collection}::text) IS NOT NULL`
    );
}
