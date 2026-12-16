/**
 * Write receipts retention: keep 24 hours of `write_receipts`.
 *
 * A receipt (migration 0531) is a guarded write's claim and first answer,
 * replayed to a retry of the same write (findings 6e63ad4a, 71358e8e, 3cbfd0fa,
 * d2f8e2bf, 7c00a6d3, 26aa479c). An explicit key is honoured for 24 hours and a
 * derived one for 10 minutes, so an older row answers nothing: the hourly job
 * deletes them oldest first, a bounded batch at a time, through the
 * `write_receipts_created_at_idx` index. The cutoff is computed in the
 * database (no Date bound), the deleted rows are counted in the database (no
 * id travels back), and nothing reads the whole table.
 */

import { db, drizzleSql } from "@synap/database";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "write-receipts-retention" });

export const WRITE_RECEIPTS_RETENTION_QUEUE = "write-receipts-retention";
/** Hourly at :43. */
export const WRITE_RECEIPTS_RETENTION_CRON = "43 * * * *";

/** A receipt older than this answers nothing (the explicit-key window). */
export const WRITE_RECEIPTS_RETENTION_HOURS = 24;
/** Rows deleted per statement. */
export const WRITE_RECEIPTS_PURGE_BATCH = 1000;
/** Statements per run: at most BATCH × MAX_BATCHES rows a run (20k, 480k a day). */
export const WRITE_RECEIPTS_PURGE_MAX_BATCHES = 20;

type DeleteDb = Pick<typeof db, "execute">;

/** postgres-js answers an array-like RowList; PGlite and node-postgres `{ rows }`. */
function firstRow<T>(result: unknown): T | undefined {
  if (Array.isArray(result)) return result[0] as T | undefined;
  return (result as { rows?: T[] } | null)?.rows?.[0];
}

/**
 * Delete receipts older than `hours`, `batch` rows a statement, at most
 * `maxBatches` statements. Stops early when a batch comes back short. Returns
 * how many rows went.
 */
export async function purgeExpiredWriteReceipts(
  executor: DeleteDb,
  opts: { hours?: number; batch?: number; maxBatches?: number } = {}
): Promise<{ deleted: number; batches: number; capped: boolean }> {
  const hours = Math.max(
    1,
    Math.ceil(opts.hours ?? WRITE_RECEIPTS_RETENTION_HOURS)
  );
  const batch = Math.max(
    1,
    Math.floor(opts.batch ?? WRITE_RECEIPTS_PURGE_BATCH)
  );
  const maxBatches = Math.max(
    1,
    Math.floor(opts.maxBatches ?? WRITE_RECEIPTS_PURGE_MAX_BATCHES)
  );
  let deleted = 0;
  let batches = 0;
  let capped = false;
  while (batches < maxBatches) {
    const result = await executor.execute(drizzleSql`
      WITH gone AS (
        DELETE FROM "write_receipts"
        WHERE "id" IN (
          SELECT "id" FROM "write_receipts"
          WHERE "created_at" < now() - (${hours}::int * interval '1 hour')
          ORDER BY "created_at"
          LIMIT ${batch}::int
        )
        RETURNING 1
      )
      SELECT count(*)::int AS n FROM gone
    `);
    batches += 1;
    const n = Number(firstRow<{ n: number }>(result)?.n ?? 0);
    deleted += n;
    if (n < batch) break;
    // A full last batch: rows may remain, the next run takes them.
    capped = batches >= maxBatches;
  }
  return { deleted, batches, capped };
}

export async function handleWriteReceiptsRetention(): Promise<number> {
  try {
    const { deleted, batches, capped } = await purgeExpiredWriteReceipts(db);
    if (deleted > 0) {
      logger.info({ deleted, batches }, "Expired write receipts deleted");
    }
    if (capped) {
      logger.warn(
        { deleted, batches },
        "Write receipts retention hit its per-run cap: the rest goes next hour"
      );
    }
    return deleted;
  } catch (error) {
    logger.error({ error }, "Write receipts retention failed");
    throw error;
  }
}
