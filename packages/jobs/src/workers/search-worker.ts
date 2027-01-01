/**
 * Search Worker
 *
 * Handles search indexing via Typesense.
 * Ported from Inngest functions: search-indexer.ts + bulk-indexer.ts
 */

import type PgBoss from "pg-boss";
import {
  indexingService,
  collectionsBehind,
  readSearchIndexVersions,
  stampSearchIndexVersion,
  SEARCH_INDEX_VERSIONS,
  checkSearchReadiness,
  readSearchIndexMissed,
  markSearchIndexMissed,
  clearSearchIndexMissed,
  isSearchMissTracked,
  readSearchIndexRejected,
  recordSearchIndexRejected,
  clearSearchIndexRejected,
  isRejectionCapped,
} from "@synap/search";
import { createLogger } from "@synap-core/core";
import { withAdvisoryLock } from "@synap/database";
import { closeFilesInSearch } from "./closed-files-in-search.js";

const logger = createLogger({ module: "search-worker" });

/**
 * Handle individual search index requests.
 *
 * Calls indexNow() for immediate Typesense upsert/delete so that newly
 * created/updated items are searchable within seconds. The bulk-index cron
 * (search-bulk-index) handles any items that slipped through (e.g. Typesense
 * was temporarily unavailable) by re-queuing and flushing.
 */
export async function handleSearchIndex(
  job: PgBoss.Job<{
    collection: string;
    operation: "upsert" | "delete";
    documentId: string;
    timestamp: number;
  }>
): Promise<void> {
  const { collection, operation, documentId, timestamp } = job.data;

  try {
    await indexingService.indexNow({
      collection,
      operation,
      documentId,
      timestamp,
    });
    logger.debug(
      { collection, operation, documentId },
      "Indexed immediately via indexNow"
    );
  } catch (err) {
    // If immediate indexing fails (Typesense down), fall back to queue so the
    // bulk cron can retry later.
    logger.warn(
      { err, collection, documentId },
      "indexNow failed — falling back to queue"
    );
    await indexingService.queueIndexing({
      collection,
      operation,
      documentId,
      timestamp,
    });
    // The queue above lives in this process and dies with it: also record the
    // miss durably, so the catch-up reindexes this collection once search is
    // ready, whatever restarted meanwhile (finding 31554d20).
    try {
      await markSearchIndexMissed(collection);
    } catch (markErr) {
      logger.warn(
        { err: markErr, collection },
        "Could not record the search miss (the in-memory queue still holds it)"
      );
    }
  }
}

/** The singleton key of the catch-up reindex (one per window, see below). */
export const SEARCH_INDEX_MISSED_SINGLETON = "search-index-missed";
/**
 * pg-boss v10 dedupes a `standard` queue's job by key only together with
 * `singletonSeconds`: one catch-up reindex per 15 min at most. A reindex that
 * succeeds clears the marks, so the next tick queues nothing.
 */
const MISSED_REINDEX_WINDOW_S = 15 * 60;

/**
 * Flush the search indexing queue (cron, every 5 min), then catch up on the
 * durable misses: once search is READY, queue one full reindex of every
 * collection a write missed (`searchIndexMissed`). The in-memory queue is
 * the fast path; the durable mark is what survives a restart.
 */
export async function handleBulkIndex(
  boss?: Pick<PgBoss, "send">
): Promise<void> {
  // Before anything else: the files 0605 moved.
  await closeFilesInSearch();

  const queueStatus = indexingService.getQueueStatus();
  const totalItems = Object.values(queueStatus).reduce(
    (sum: number, count: number) => sum + count,
    0
  );

  if (totalItems > 0) {
    const results = await indexingService.flushQueue();
    logger.info({ totalItems, results }, "Flushed search indexing queue");
  }

  if (boss) await enqueueMissedSearchReindex(boss);
}

/**
 * Queue one full reindex of the collections a write missed, once search is
 * ready (a reindex against a wedged engine would only fail). Returns the
 * collections queued; [] when nothing is missed or search is not ready.
 */
export async function enqueueMissedSearchReindex(
  boss: Pick<PgBoss, "send">
): Promise<string[]> {
  const marked = Object.keys(await readSearchIndexMissed());
  if (marked.length === 0) return [];
  // A collection whose documents the index REFUSED is not retried forever:
  // after REJECTED_RETRY_CAP reindexes it waits for the next boot (a deploy
  // is what can fix a schema/document mismatch, index-rejected.ts).
  const rejected = await readSearchIndexRejected();
  const capped = marked.filter((c) => isRejectionCapped(rejected[c]));
  const missed = marked.filter((c) => !capped.includes(c));
  if (capped.length > 0) {
    logger.warn(
      { collections: capped, rejected },
      "Search index refuses documents of these collections; the catch-up stopped retrying them until the next deploy"
    );
  }
  if (missed.length === 0) return [];
  const readiness = await checkSearchReadiness();
  if (readiness.status !== "ready") {
    logger.warn(
      { collections: missed, search: readiness.status, cause: readiness.cause },
      "Search writes were missed; the reindex waits until search is ready"
    );
    return [];
  }
  const jobId = await boss.send(
    "search-reindex",
    { collections: missed },
    {
      singletonKey: SEARCH_INDEX_MISSED_SINGLETON,
      singletonSeconds: MISSED_REINDEX_WINDOW_S,
    }
  );
  if (jobId) {
    logger.info(
      { collections: missed, jobId },
      "Search writes were missed while search was down — full reindex queued"
    );
  }
  return jobId ? missed : [];
}

/**
 * Full reindex: sync all live DB records into Typesense and prune stale docs.
 * Called by the `search-reindex` pg-boss job (admin-triggered, or enqueued at
 * boot by `enqueueSearchReindexIfBehind`, or by the catch-up after missed
 * writes, `enqueueMissedSearchReindex`). A collection that reindexed with no
 * error is stamped at its current index version, and its miss mark is cleared
 * when the mark predates this run. A collection whose documents the index
 * REFUSED is recorded (`searchIndexRejected`: the pod-health search reading
 * shows it degraded, the catch-up retries it a capped number of times); a
 * clean run clears that record.
 */
export async function handleFullReindex(
  job: PgBoss.Job<{ collections?: string[] }>
): Promise<void> {
  const { collections } = job.data ?? {};
  // A miss recorded after this instant is not covered by this run.
  const startedAt = new Date();
  logger.info({ collections }, "Starting full search reindex");
  // One full reindex at a time on a pod, whoever runs it: the send's singleton
  // only covers a 15-minute window, so two workers can each hold a job.
  const results = await withAdvisoryLock("synap:search", "full-reindex", () =>
    indexingService.fullReindex(collections)
  );
  logger.info({ results }, "Full search reindex complete");

  for (const [collection, result] of Object.entries(results)) {
    if (result.rejected) {
      try {
        await recordSearchIndexRejected(collection, {
          rejected: result.rejected,
          error: result.rejection ?? result.error ?? "",
        });
      } catch (err) {
        logger.warn(
          { err, collection },
          "Could not record the documents the search index refused"
        );
      }
      continue;
    }
    if (result.error) continue;
    try {
      await clearSearchIndexRejected(collection);
    } catch (err) {
      // Still recorded ⇒ search reads degraded until the next clean run.
      logger.warn({ err, collection }, "Could not clear the search refusal");
    }
    try {
      await clearSearchIndexMissed(collection, startedAt);
    } catch (err) {
      // Still marked ⇒ the catch-up reindexes it again: wasted work, not a loss.
      logger.warn({ err, collection }, "Could not clear the search miss mark");
    }
    if (!(collection in SEARCH_INDEX_VERSIONS)) continue;
    try {
      await stampSearchIndexVersion(collection);
    } catch (err) {
      // Unstamped ⇒ the next boot reindexes it again: wasted work, not a loss.
      logger.warn({ err, collection }, "Could not stamp search index version");
    }
  }
}

/** The singleton key of the boot reindex, so several booting workers queue one. */
export const SEARCH_INDEX_VERSION_SINGLETON = "search-index-version";
/**
 * ...and its window: on this standard-policy queue the key alone dedups
 * nothing (pg-boss 10.4.2: only `singletonSeconds` sets `singleton_on`, which
 * `job_i4` indexes). 15 minutes, as the missed-writes catch-up
 * (`MISSED_REINDEX_WINDOW_S`): the processes of one deploy boot within it.
 * Residual, stated: a second deploy that moves the indexer again inside the
 * same clock-aligned window queues no second reindex; its next boot does.
 */
export const BOOT_REINDEX_WINDOW_S = 15 * 60;

/**
 * At boot: when this pod's search index predates the indexer (a collection's
 * stamped version is below `SEARCH_INDEX_VERSIONS`), enqueue ONE full reindex
 * of the collections behind. Without it, an indexer change reaches only the
 * rows written after the deploy. A collection whose documents the index
 * refused (`searchIndexRejected`) is retried once per boot too: a deploy is
 * what can fix it, and the catch-up stopped retrying it. Returns the
 * collections it queued: none when the window already holds this reindex
 * (`send` answers null).
 */
export async function enqueueSearchReindexIfBehind(
  boss: Pick<PgBoss, "send">
): Promise<string[]> {
  const behind = [
    ...new Set([
      ...collectionsBehind(await readSearchIndexVersions()),
      ...Object.keys(await readSearchIndexRejected()),
    ]),
  ];
  if (behind.length === 0) return [];
  const jobId = await boss.send(
    "search-reindex",
    { collections: behind },
    {
      singletonKey: SEARCH_INDEX_VERSION_SINGLETON,
      singletonSeconds: BOOT_REINDEX_WINDOW_S,
    }
  );
  if (!jobId) {
    // Another process of this deploy queued it inside the window.
    logger.info(
      { collections: behind },
      "Search index is behind the indexer — reindex already queued in this window"
    );
    return [];
  }
  logger.info(
    { collections: behind, jobId },
    "Search index is behind the indexer — full reindex queued"
  );
  return behind;
}

/**
 * At boot: a pod that never tracked missed writes (`isSearchMissTracked`)
 * marks every indexed collection once, so the catch-up reindexes it when
 * search is ready. Writes missed before tracking existed (1-3 Dec 2026 on the
 * founder's pod: 436 records) are then covered with no manual step. Returns
 * the collections marked.
 */
export async function seedSearchMissTracking(): Promise<string[]> {
  if (await isSearchMissTracked()) return [];
  const collections = indexingService.indexedCollections();
  for (const collection of collections) {
    await markSearchIndexMissed(collection);
  }
  logger.info(
    { collections },
    "Search misses were never tracked on this pod — every collection is marked for one catch-up reindex"
  );
  return collections;
}
