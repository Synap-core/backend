/**
 * POD HEALTH — the tick (plan 8e355eba §2.1, wave W1): every 15 minutes
 * (cron `health-metrics-tick`, `@synap/jobs` `health-metrics-worker.ts`,
 * handler filled by apps/api at boot), evaluate the DUE registered metrics
 * and store each reading in `health_snapshots`.
 *
 * The pattern is the machine pod-health tick (`../pod-health/index.ts`
 * `runPodHealthCheck`): read the stored state, evaluate, persist, return
 * counts the worker logs. Due:
 *   - `cadence: "live"`: every tick;
 *   - `cadence: "daily"`: when its newest stored reading is older than
 *     `DAILY_DUE_AFTER_HOURS` (or there is none, or it FAILED: a failed
 *     reading is retried at the next tick).
 * For each due metric, `prepare` (its bounded background write) runs first;
 * a failed prepare is logged and the read still runs (the read then says
 * what it sees). `readMetric` turns a failed read, or one that has not
 * answered after `TICK_READ_TIMEOUT_MS`, into a reading that says so (value
 * null, mark attention, `error`), and that reading is STORED: a metric that
 * cannot be read shows as such, never as its last good value. The tick
 * always finishes. At most `TICK_CONCURRENCY` reads run at once.
 */

import { createLogger } from "@synap-core/core";
import { db as defaultDb } from "@synap/database";
import { HEALTH_METRICS, readMetric, withTimeout } from "./metrics/registry.js";
import type { MetricDefinition, MetricReading } from "./metrics/types.js";
import {
  pruneSnapshots,
  readLatestReadings,
  writeSnapshots,
} from "./snapshots.js";

const logger = createLogger({ module: "health-tick" });

type Database = typeof defaultDb;

/** A daily metric is read again once its newest reading is this old. */
export const DAILY_DUE_AFTER_HOURS = 23;
/** At most this many metric reads at once (each is one bounded query). */
export const TICK_CONCURRENCY = 4;
/**
 * A read (or a prepare) that has not answered after this is given up: its
 * reading says "timed out after 60 s" and the tick goes on. A default
 * (INFER): the slowest W1 read is one grouped query.
 */
export const TICK_READ_TIMEOUT_MS = 60_000;

export interface HealthTickResult {
  /** Metrics read this tick (the due ones). */
  evaluated: number;
  /** Readings stored (every evaluated one, failed reads included). */
  written: number;
  /** Readings whose read threw (stored with their error). */
  failed: number;
  /** Snapshots past retention deleted this tick. */
  pruned: number;
}

export interface HealthTickOptions {
  now?: Date;
  metrics?: readonly MetricDefinition[];
  database?: Database;
  /** Default `TICK_READ_TIMEOUT_MS`. */
  readTimeoutMs?: number;
}

/**
 * PURE: is this metric due, given its newest stored reading? A reading that
 * FAILED (`error`) makes it due again at the next tick, whatever its cadence:
 * a daily metric is not left unread for a day by one failed read.
 */
export function isDue(
  def: MetricDefinition,
  latest: MetricReading | undefined,
  now: Date
): boolean {
  if (def.cadence === "live") return true;
  if (!latest) return true;
  if (latest.error !== undefined) return true;
  const ageMs = now.getTime() - new Date(latest.at).getTime();
  return ageMs >= DAILY_DUE_AFTER_HOURS * 3_600_000;
}

/** Run `fn` over `items`, at most `limit` at a time, results in order. */
async function pooled<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
  return out;
}

async function evaluate(
  def: MetricDefinition,
  now: Date,
  timeoutMs: number
): Promise<MetricReading> {
  if (def.prepare) {
    try {
      await withTimeout(def.prepare({ now }), timeoutMs);
    } catch (err) {
      logger.warn(
        { err, metric: def.key },
        "health metric prepare failed — reading anyway"
      );
    }
  }
  return readMetric(def, { now }, { timeoutMs });
}

/**
 * One tick: read the newest stored readings, evaluate the due metrics, store
 * every reading, prune. A failed stored-state read or write THROWS (pg-boss
 * logs the failed job; the next tick tries again): a tick that cannot see
 * what it stored would read every daily metric again.
 */
export async function runHealthTick(
  opts: HealthTickOptions = {}
): Promise<HealthTickResult> {
  const now = opts.now ?? new Date();
  const metrics = opts.metrics ?? HEALTH_METRICS;
  const database = opts.database ?? defaultDb;
  const timeoutMs = opts.readTimeoutMs ?? TICK_READ_TIMEOUT_MS;

  const latest = await readLatestReadings(
    metrics.map((m) => m.key),
    now,
    database
  );
  const due = metrics.filter((m) => isDue(m, latest.get(m.key), now));
  const readings = await pooled(due, TICK_CONCURRENCY, (m) =>
    evaluate(m, now, timeoutMs)
  );
  const written = await writeSnapshots(readings, database);
  const pruned = await pruneSnapshots(now, database);
  const failed = readings.filter((r) => r.error !== undefined).length;
  if (failed > 0) {
    logger.warn(
      {
        failed: readings
          .filter((r) => r.error !== undefined)
          .map((r) => `${r.key}: ${r.error}`),
      },
      "health metrics could not be read"
    );
  }
  return { evaluated: due.length, written, failed, pruned };
}
