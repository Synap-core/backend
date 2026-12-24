/**
 * POD HEALTH — the stored readings (`health_snapshots`, 0476; plan 8e355eba
 * §2.1, wave W1).
 *
 * The health tick (`./tick.ts`) writes one row per reading; diagnose `work` /
 * `reactions` read the newest reading of each metric and its daily trend.
 * A reading round-trips exactly: the row's columns hold the number, its
 * counts, its exactness, mark and reason; `detail` holds what is shown
 * beside it (label, unit, windowDays, breakdown, sample, error).
 *
 * Every read has a CONSTANT lower bound on `at` and is served by the
 * `(metric_key, at DESC)` index (rules/read-performance): the latest read
 * looks back `LATEST_LOOKBACK_DAYS`, a trend `days`. A metric whose newest
 * reading is older than the lookback reads as "no stored reading".
 *
 * Retention: every row for `THIN_AFTER_DAYS`; older, only the last row of
 * each metric's UTC day (what a trend reads); older than
 * `SNAPSHOT_RETENTION_DAYS`, nothing.
 */

import {
  db as defaultDb,
  and,
  desc,
  drizzleSql,
  gte,
  inArray,
  healthSnapshots,
  type HealthSnapshotRow,
} from "@synap/database";
import type {
  HealthSectionKey,
  MetricCadence,
  MetricReading,
  MetricSampleRef,
  MetricTrendPoint,
  MetricUnit,
} from "./metrics/types.js";

type Database = typeof defaultDb;

const DAY_MS = 86_400_000;

/** How far back the latest read looks for a metric's newest reading. */
export const LATEST_LOOKBACK_DAYS = 3;
/** Default trend length, in UTC days. */
export const TREND_DAYS = 14;
/** Snapshots older than this are pruned (a year and a month of trend). */
export const SNAPSHOT_RETENTION_DAYS = 400;
/** Older than this, only the last snapshot of each metric's UTC day is kept. */
export const THIN_AFTER_DAYS = 14;
/**
 * How old a stored reading may be and still be served as the metric's value
 * (defaults, INFER): a live metric is read every 15 min, so 45 min is three
 * missed ticks; a daily one every 23 h, so 26 h. Older, diagnose reads it
 * live: a tick that stopped never shows as a fresh number.
 */
export const STORED_FRESH_MS: Record<MetricCadence, number> = {
  live: 45 * 60_000,
  daily: 26 * 3_600_000,
};

/** PURE: may this stored reading still be served for a metric of `cadence`? */
export function isFresh(
  cadence: MetricCadence,
  reading: MetricReading,
  now: Date
): boolean {
  return (
    now.getTime() - new Date(reading.at).getTime() <= STORED_FRESH_MS[cadence]
  );
}
/** At most this many rows deleted per prune call (one tick). */
export const PRUNE_BATCH = 5_000;

/** What `detail` holds (JSON): everything of a reading that is not a column. */
interface SnapshotDetail {
  label: string;
  unit: MetricUnit;
  windowDays: number;
  breakdown?: Record<string, number>;
  sample?: MetricSampleRef[];
  error?: string;
}

/** A reading as its row (the tick's write). */
export function readingToRow(
  r: MetricReading
): typeof healthSnapshots.$inferInsert {
  const detail: SnapshotDetail = {
    label: r.label,
    unit: r.unit,
    windowDays: r.windowDays,
    ...(r.breakdown !== undefined && { breakdown: r.breakdown }),
    ...(r.sample !== undefined && { sample: r.sample }),
    ...(r.error !== undefined && { error: r.error }),
  };
  return {
    metricKey: r.key,
    section: r.section,
    value: r.value,
    numerator: r.numerator ?? null,
    denominator: r.denominator ?? null,
    exact: r.exact ?? true,
    mark: r.mark,
    reason: r.reason,
    detail: detail as unknown as Record<string, unknown>,
    at: new Date(r.at),
  };
}

/**
 * A row as its reading. `exact` is always present (a reading written without
 * it was exact); the optional fields are present only when stored.
 */
export function rowToReading(
  row: Pick<
    HealthSnapshotRow,
    | "metricKey"
    | "section"
    | "value"
    | "numerator"
    | "denominator"
    | "exact"
    | "mark"
    | "reason"
    | "detail"
    | "at"
  >
): MetricReading {
  const d = row.detail as unknown as Partial<SnapshotDetail>;
  return {
    key: row.metricKey,
    section: row.section as HealthSectionKey,
    label: d.label ?? row.metricKey,
    unit: d.unit ?? "count",
    windowDays: d.windowDays ?? 0,
    at: row.at.toISOString(),
    value: row.value,
    ...(row.numerator !== null && { numerator: row.numerator }),
    ...(row.denominator !== null && { denominator: row.denominator }),
    exact: row.exact,
    mark: row.mark,
    reason: row.reason,
    ...(d.breakdown !== undefined && { breakdown: d.breakdown }),
    ...(d.sample !== undefined && { sample: d.sample }),
    ...(d.error !== undefined && { error: d.error }),
  };
}

/** Store readings (one row each). A failed write throws. */
export async function writeSnapshots(
  readings: readonly MetricReading[],
  database: Database = defaultDb
): Promise<number> {
  if (readings.length === 0) return 0;
  await database.insert(healthSnapshots).values(readings.map(readingToRow));
  return readings.length;
}

const ROW = {
  metricKey: healthSnapshots.metricKey,
  section: healthSnapshots.section,
  value: healthSnapshots.value,
  numerator: healthSnapshots.numerator,
  denominator: healthSnapshots.denominator,
  exact: healthSnapshots.exact,
  mark: healthSnapshots.mark,
  reason: healthSnapshots.reason,
  detail: healthSnapshots.detail,
  at: healthSnapshots.at,
};

/**
 * The newest stored reading of each key, measured within the last
 * `LATEST_LOOKBACK_DAYS` before `now`. A key with none is absent from the map.
 */
export async function readLatestReadings(
  keys: readonly string[],
  now: Date,
  database: Database = defaultDb
): Promise<Map<string, MetricReading>> {
  const out = new Map<string, MetricReading>();
  if (keys.length === 0) return out;
  const since = new Date(now.getTime() - LATEST_LOOKBACK_DAYS * DAY_MS);
  const rows = await database
    .selectDistinctOn([healthSnapshots.metricKey], ROW)
    .from(healthSnapshots)
    .where(
      and(
        inArray(healthSnapshots.metricKey, [...keys]),
        gte(healthSnapshots.at, since)
      )
    )
    .orderBy(healthSnapshots.metricKey, desc(healthSnapshots.at));
  for (const row of rows) out.set(row.metricKey, rowToReading(row));
  return out;
}

/**
 * Each key's trend: the LAST reading of each UTC day within the last `days`
 * before `now`, oldest day first. A FAILED reading (`detail.error`) is not a
 * point: a day with a good reading then a failed one keeps the good value,
 * and a day with only failures has no point. A key with no reading has no
 * entry.
 */
export async function readTrends(
  keys: readonly string[],
  now: Date,
  days: number = TREND_DAYS,
  database: Database = defaultDb
): Promise<Map<string, MetricTrendPoint[]>> {
  const out = new Map<string, MetricTrendPoint[]>();
  if (keys.length === 0) return out;
  const since = new Date(now.getTime() - days * DAY_MS);
  const day = drizzleSql<string>`to_char(${healthSnapshots.at} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
  const rows = await database
    .selectDistinctOn([healthSnapshots.metricKey, day], {
      metricKey: healthSnapshots.metricKey,
      day,
      value: healthSnapshots.value,
      mark: healthSnapshots.mark,
    })
    .from(healthSnapshots)
    .where(
      and(
        inArray(healthSnapshots.metricKey, [...keys]),
        gte(healthSnapshots.at, since),
        drizzleSql`${healthSnapshots.detail} ->> 'error' IS NULL`
      )
    )
    .orderBy(healthSnapshots.metricKey, day, desc(healthSnapshots.at));
  for (const r of rows) {
    const points = out.get(r.metricKey) ?? [];
    points.push({ day: r.day, value: r.value, mark: r.mark });
    out.set(r.metricKey, points);
  }
  return out;
}

/**
 * Thin and expire, at most `batch` rows per call (the tick calls it every
 * 15 min, so a backlog drains over a few ticks without one long delete):
 *   - younger than `THIN_AFTER_DAYS`: every row is kept;
 *   - older: only the last row of each metric's UTC day is kept (the point a
 *     trend reads);
 *   - older than `SNAPSHOT_RETENTION_DAYS`: deleted.
 * Returns how many rows went.
 */
export async function pruneSnapshots(
  now: Date,
  database: Database = defaultDb,
  batch: number = PRUNE_BATCH
): Promise<number> {
  const thinBefore = new Date(now.getTime() - THIN_AFTER_DAYS * DAY_MS);
  const cutoff = new Date(now.getTime() - SNAPSHOT_RETENTION_DAYS * DAY_MS);
  // Parenthesised: `inArray` emits a raw SQL value as is (only a query
  // builder gets its own parentheses).
  const doomed = drizzleSql`(
    SELECT ranked.id FROM (
      SELECT id, at, row_number() OVER (
               PARTITION BY metric_key, (at AT TIME ZONE 'UTC')::date
               ORDER BY at DESC
             ) AS rn
        FROM health_snapshots
       WHERE at < ${thinBefore.toISOString()}::timestamptz
    ) ranked
    WHERE ranked.at < ${cutoff.toISOString()}::timestamptz OR ranked.rn > 1
    LIMIT ${batch}::int
  )`;
  const gone = await database
    .delete(healthSnapshots)
    .where(inArray(healthSnapshots.id, doomed))
    .returning({ id: healthSnapshots.id });
  return gone.length;
}
