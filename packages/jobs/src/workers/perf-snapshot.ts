/**
 * Perf report jobs (0570): the 10-minute statement snapshot and its daily
 * 30-day retention.
 *
 * On 22 Dec 2026 finding why Postgres ran at 4/4 cores took root SSH and
 * two hand-taken `pg_stat_statements` snapshots; the pod's own agents could
 * not measure it. The snapshot takes that measurement every 10 minutes
 * (`takeStatementSnapshot`, @synap/database utils/perf-report.ts) and the
 * capability `perf.report` reads it. When pg_stat_statements cannot be read
 * the job stores the reason and ends normally: the report says it, the queue
 * does not retry a missing extension every 10 minutes.
 */

import {
  db,
  deleteExpiredPerf,
  takeStatementSnapshot,
  type StatementSnapshotOutcome,
} from "@synap/database";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "perf-snapshot" });

export const PERF_SNAPSHOT_QUEUE = "perf-snapshot";
/** Every 10 minutes: the interval a report sums (`PERF_INTERVAL_MS`). */
export const PERF_SNAPSHOT_CRON = "*/10 * * * *";

export const PERF_RETENTION_QUEUE = "perf-retention";
/** Daily at 2:45 AM UTC, beside the other cleanups. */
export const PERF_RETENTION_CRON = "45 2 * * *";

export async function handlePerfSnapshot(
  now: Date = new Date()
): Promise<StatementSnapshotOutcome> {
  const outcome = await takeStatementSnapshot(db, now);
  if (outcome.status === "unavailable") {
    logger.warn(
      { reason: outcome.reason },
      "pg_stat_statements unreadable; interval stored as unavailable"
    );
  }
  return outcome;
}

export async function handlePerfRetention(
  now: Date = new Date()
): Promise<{ intervals: number; toolBuckets: number }> {
  try {
    const deleted = await deleteExpiredPerf(db, undefined, now);
    if (deleted.intervals > 0 || deleted.toolBuckets > 0) {
      logger.info(deleted, "Expired perf intervals and tool buckets deleted");
    }
    return deleted;
  } catch (error) {
    logger.error({ error }, "Perf retention failed");
    throw error;
  }
}
