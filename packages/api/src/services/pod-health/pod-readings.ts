/**
 * The pod's own numbers, read by the backend itself beside the host's file:
 * Postgres connections against `max_connections`, the database size, the
 * last backup (`readBackupStatus`, the same rule `/status/backup` reads) and
 * the event-loop delay `/health` reports (backend#734), and whether search
 * (Typesense) is ready (`checkSearchReadiness`, the read /health's `search`
 * makes) and its index holds every record (`readSearchIndexRejected`), and
 * TimescaleDB's background jobs and extension version (what `synap doctor`
 * reads on the host, here so a failing job becomes a card).
 *
 * Each read is independent and reports `null` = unavailable when it fails:
 * one failed probe never hides the others, and never reads as 0.
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  drizzleSql,
  isServerVaultAvailable,
  readBackupStatus,
} from "@synap/database";
import { checkSearchReadiness, readSearchIndexRejected } from "@synap/search";
import { lateClosedFiles } from "@synap/jobs/workers/closed-files-in-search.js";
import { countLegacyInboundSecrets } from "../webhooks/move-legacy-inbound-secrets.js";
import { readConsoleHealth } from "./console-reading.js";
import type { PodOwnReadings, TimescaleJobReading } from "./evaluate.js";
import {
  eventLogFromRow,
  num,
  timescaleJobsFromRows,
} from "./timescale-rows.js";
import { scheduledQueuesFromRows } from "./scheduled-queue-rows.js";

const logger = createLogger({ module: "pod-health-readings" });

/**
 * The event-loop reader lives in apps/api (`status/event-loop-watch.ts`),
 * which this package cannot import. apps/api fills this slot at boot with a
 * reader of the same snapshot `/health` serves; unfilled = unavailable.
 */
type EventLoopP99Reader = () => number | null;
let eventLoopP99Reader: EventLoopP99Reader | null = null;

export function registerEventLoopP99Reader(fn: EventLoopP99Reader): void {
  eventLoopP99Reader = fn;
}

async function postgresConnections(): Promise<{
  used: number;
  max: number;
} | null> {
  try {
    const rows = (await db.execute(drizzleSql`
      SELECT
        (SELECT count(*)::int FROM pg_stat_activity) AS used,
        current_setting('max_connections')::int AS max
    `)) as unknown as Array<{ used: number | string; max: number | string }>;
    const used = Number(rows[0]?.used);
    const max = Number(rows[0]?.max);
    return Number.isFinite(used) && Number.isFinite(max) && max > 0
      ? { used, max }
      : null;
  } catch (err) {
    logger.warn({ err }, "Could not read Postgres connections");
    return null;
  }
}

async function databaseSizeBytes(): Promise<number | null> {
  try {
    const rows = (await db.execute(drizzleSql`
      SELECT pg_database_size(current_database())::bigint AS bytes
    `)) as unknown as Array<{ bytes: number | string }>;
    const bytes = Number(rows[0]?.bytes);
    return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
  } catch (err) {
    logger.warn({ err }, "Could not read the database size");
    return null;
  }
}

async function backup(): Promise<PodOwnReadings["backup"]> {
  try {
    const s = await readBackupStatus();
    return { status: s.status, lastSuccessAt: s.lastSuccess?.at ?? null };
  } catch (err) {
    logger.warn({ err }, "Could not read the backup status");
    return null;
  }
}

async function search(): Promise<PodOwnReadings["search"]> {
  try {
    const r = await checkSearchReadiness();
    if (r.status === "unknown") return null;
    if (r.status === "not_ready")
      logger.warn({ cause: r.cause }, "Search (Typesense) is not ready");
    if (r.status !== "ready")
      return { status: "not_ready", ...(r.error ? { error: r.error } : {}) };
    // The engine answers; does its index hold every record? A reindex that
    // refused documents (finding 2d40acc3) reads as degraded, never ready.
    const refused = await readSearchIndexRejected();
    const rejected = Object.fromEntries(
      Object.entries(refused).map(([c, v]) => [
        c,
        { rejected: v.rejected, error: v.error, at: v.at },
      ])
    );
    return Object.keys(rejected).length > 0
      ? { status: "degraded", rejected }
      : { status: "ready" };
  } catch (err) {
    logger.warn({ err }, "Could not read the search readiness");
    return null;
  }
}

/**
 * TimescaleDB reads change on a scale of hours (a job's period, an image
 * update), so one read serves TIMESCALE_READ_TTL_MS of 2-minute ticks.
 * Measured on the live pod (15 Dec 2026, 3 jobs): the jobs read 5.6 ms plus
 * 12 ms planning, the extension read 48 ms (`pg_available_extensions` reads
 * every control file). A failed read is never kept: the next tick retries.
 */
export const TIMESCALE_READ_TTL_MS = 15 * 60 * 1000;

function cachedRead<T>(
  ttlMs: number,
  read: () => Promise<T | null>
): { (): Promise<T | null>; reset(): void } {
  let kept: { at: number; value: T } | null = null;
  const fn = async () => {
    const now = Date.now();
    if (kept && now - kept.at < ttlMs) return kept.value;
    const value = await read();
    kept = value === null ? null : { at: now, value };
    return value;
  };
  fn.reset = () => {
    kept = null;
  };
  return fn;
}

/**
 * The scheduled TimescaleDB jobs and their stats; [] when this database has
 * no TimescaleDB. Telemetry is left out: it fails on a pod with no way out,
 * and nothing of the pod depends on it.
 */
export const readTimescaleJobs = cachedRead(
  TIMESCALE_READ_TTL_MS,
  async (): Promise<TimescaleJobReading[] | null> => {
    try {
      const [present] = (await db.execute(drizzleSql`
        SELECT to_regclass('timescaledb_information.job_stats') IS NOT NULL AS ok
      `)) as unknown as Array<{ ok: boolean }>;
      if (!present?.ok) return [];
      const rows = (await db.execute(drizzleSql`
        SELECT j.job_id,
               j.proc_name AS proc,
               j.hypertable_name AS hypertable,
               (extract(epoch FROM j.schedule_interval) * 1000)::bigint AS interval_ms,
               CASE WHEN isfinite(s.last_successful_finish)
                    THEN (extract(epoch FROM s.last_successful_finish) * 1000)::bigint
               END AS last_success_ms,
               s.last_run_status,
               s.total_runs,
               s.total_failures
        FROM timescaledb_information.jobs j
        LEFT JOIN timescaledb_information.job_stats s ON s.job_id = j.job_id
        WHERE j.scheduled AND j.proc_name <> 'policy_telemetry'
      `)) as unknown as Array<Record<string, unknown>>;
      const jobs = timescaleJobsFromRows(rows);
      // The newest error of each failing job (its card's why). Older
      // TimescaleDB has no job_errors: the card then says none was recorded.
      const failing = jobs.filter((j) => j.lastRunFailed).map((j) => j.jobId);
      if (failing.length > 0) {
        try {
          const errs = (await db.execute(drizzleSql`
            SELECT DISTINCT ON (job_id) job_id, left(err_message, 240) AS message
            FROM timescaledb_information.job_errors
            WHERE finish_time > now() - interval '7 days'
              AND job_id IN (${drizzleSql.join(
                failing.map((id) => drizzleSql`${id}`),
                drizzleSql`, `
              )})
            ORDER BY job_id, finish_time DESC
          `)) as unknown as Array<{
            job_id: number | string;
            message: unknown;
          }>;
          for (const e of errs) {
            const job = jobs.find((j) => j.jobId === num(e.job_id));
            if (job && typeof e.message === "string") job.lastError = e.message;
          }
        } catch (err) {
          logger.warn({ err }, "Could not read the TimescaleDB job errors");
        }
      }
      return jobs;
    } catch (err) {
      logger.warn({ err }, "Could not read the TimescaleDB jobs");
      return null;
    }
  }
);

/** The TimescaleDB extension's version and the newest the image ships. */
export const readTimescaleExtension = cachedRead(
  TIMESCALE_READ_TTL_MS,
  async (): Promise<NonNullable<
    PodOwnReadings["timescaleExtension"]
  > | null> => {
    try {
      const rows = (await db.execute(drizzleSql`
        SELECT e.extversion AS installed,
               (SELECT a.default_version FROM pg_available_extensions a
                 WHERE a.name = 'timescaledb') AS available
        FROM pg_extension e
        WHERE e.extname = 'timescaledb'
      `)) as unknown as Array<{ installed: unknown; available: unknown }>;
      const r = rows[0];
      if (!r) return { installed: null, available: null };
      return {
        installed: typeof r.installed === "string" ? r.installed : null,
        available: typeof r.available === "string" ? r.available : null,
      };
    } catch (err) {
      logger.warn({ err }, "Could not read the TimescaleDB extension version");
      return null;
    }
  }
);

/**
 * The event log's size, from the catalog and never a count over `events`:
 * `approximate_row_count` and `hypertable_size` when `events` is a
 * hypertable, else (no TimescaleDB, or a plain table) the planner's
 * `reltuples` and `pg_total_relation_size`. Sizes move over days: the same
 * TTL as the other TimescaleDB reads.
 */
export const readEventLog = cachedRead(
  TIMESCALE_READ_TTL_MS,
  async (): Promise<NonNullable<PodOwnReadings["eventLog"]> | null> => {
    try {
      const hyper = (await db.execute(drizzleSql`
        SELECT to_regclass('timescaledb_information.hypertables') IS NOT NULL AS ok
      `)) as unknown as Array<{ ok: unknown }>;
      let isHypertable = false;
      if (hyper[0]?.ok === true) {
        const h = (await db.execute(drizzleSql`
          SELECT 1 AS found FROM timescaledb_information.hypertables
          WHERE hypertable_name = 'events'
        `)) as unknown as unknown[];
        isHypertable = h.length > 0;
      }
      const rows = (await (isHypertable
        ? db.execute(drizzleSql`
            SELECT approximate_row_count('events') AS rows,
                   hypertable_size('events') AS bytes
          `)
        : db.execute(drizzleSql`
            SELECT c.reltuples::bigint AS rows,
                   pg_total_relation_size(c.oid) AS bytes
            FROM pg_class c WHERE c.oid = to_regclass('events')
          `))) as unknown as Array<{ rows: unknown; bytes: unknown }>;
      return eventLogFromRow(rows[0]);
    } catch (err) {
      logger.warn({ err }, "Could not read the size of the event log");
      return null;
    }
  }
);

/** How long one read of the scheduled queues' ledger serves. */
export const SCHEDULED_QUEUES_READ_TTL_MS = 5 * 60 * 1000;

/**
 * The scheduled pg-boss queues that failed since their last success: the
 * run ledger (0532, one row per queue, by primary key) joined to
 * `pgboss.schedule` (one row per schedule) — never a scan of `pgboss.job`
 * (773 ms on the live pod: no index on `completed_on`).
 */
export const readScheduledQueues = cachedRead(
  SCHEDULED_QUEUES_READ_TTL_MS,
  async () => {
    try {
      const rows = (await db.execute(drizzleSql`
        SELECT s.name AS queue,
               s.cron,
               s.timezone,
               (extract(epoch FROM r.last_success_at) * 1000)::bigint AS last_success_ms,
               (extract(epoch FROM r.last_failure_at) * 1000)::bigint AS last_failure_ms,
               r.consecutive_failures,
               r.last_error
        FROM scheduled_job_runs r
        JOIN pgboss.schedule s ON s.name = r.queue
        WHERE r.consecutive_failures > 0
      `)) as unknown as Array<Record<string, unknown>>;
      return scheduledQueuesFromRows(rows, new Date());
    } catch (err) {
      logger.warn({ err }, "Could not read the scheduled jobs' run ledger");
      return null;
    }
  }
);

/** Counted only without a vault key: with one, the boot move takes them. */
async function webhookSecrets(): Promise<PodOwnReadings["webhookSecrets"]> {
  if (isServerVaultAvailable()) return { vaultKey: true, plain: 0 };
  try {
    return { vaultKey: false, plain: await countLegacyInboundSecrets() };
  } catch (err) {
    logger.warn({ err }, "Could not count the plain webhook secrets");
    return null;
  }
}

function eventLoopP99Ms(): number | null {
  try {
    const v = eventLoopP99Reader?.() ?? null;
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
  } catch {
    return null;
  }
}

async function closedFiles(
  engine: PodOwnReadings["search"]
): Promise<PodOwnReadings["closedFiles"]> {
  if (engine === null || engine.status === "not_ready") return null;
  try {
    return await lateClosedFiles();
  } catch (err) {
    logger.warn({ err }, "Could not count the files search still shows");
    return null;
  }
}

export async function readPodOwnReadings(): Promise<PodOwnReadings> {
  const [pg, size, bk, sr, cons, jobs, ext, queues, vault, events] =
    await Promise.all([
      postgresConnections(),
      databaseSizeBytes(),
      backup(),
      search(),
      readConsoleHealth(),
      readTimescaleJobs(),
      readTimescaleExtension(),
      readScheduledQueues(),
      webhookSecrets(),
      readEventLog(),
    ]);
  return {
    postgresConnections: pg,
    databaseSizeBytes: size,
    eventLoopP99Ms: eventLoopP99Ms(),
    backup: bk,
    search: sr,
    console: cons,
    timescaleJobs: jobs,
    timescaleExtension: ext,
    scheduledQueues: queues,
    webhookSecrets: vault,
    closedFiles: await closedFiles(sr),
    eventLog: events,
  };
}
