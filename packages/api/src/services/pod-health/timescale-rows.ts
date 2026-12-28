/**
 * The TimescaleDB jobs read's rows → readings. Pure (no database), so its
 * test needs no driver: postgres.js returns a bigint as a string.
 */
import type { TimescaleJobReading } from "./evaluate.js";

export const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/** Rows of the jobs read → readings. Pure; exported for its test. */
export function timescaleJobsFromRows(
  rows: Array<Record<string, unknown>>
): TimescaleJobReading[] {
  return rows.flatMap((r): TimescaleJobReading[] => {
    const jobId = num(r.job_id);
    const intervalMs = num(r.interval_ms);
    if (jobId === null || intervalMs === null || typeof r.proc !== "string")
      return [];
    const okMs = num(r.last_success_ms);
    return [
      {
        jobId,
        proc: r.proc,
        hypertable: typeof r.hypertable === "string" ? r.hypertable : null,
        intervalMs,
        lastSuccessAt: okMs === null ? null : new Date(okMs).toISOString(),
        lastRunFailed: r.last_run_status === "Failed",
        totalRuns: num(r.total_runs) ?? 0,
        totalFailures: num(r.total_failures) ?? 0,
        lastError: typeof r.last_error === "string" ? r.last_error : null,
      },
    ];
  });
}

/**
 * The event log read's row → its size. A row that cannot be read as numbers
 * is unreadable (null); an estimate of -1 (a table never analysed, PG 14+)
 * is no rows yet, its bytes still count. Pure.
 */
export function eventLogFromRow(
  row: Record<string, unknown> | undefined
): { rows: number; bytes: number } | null {
  const rows = num(row?.rows);
  const bytes = num(row?.bytes);
  if (rows === null || bytes === null || bytes < 0) return null;
  return { rows: Math.max(0, rows), bytes };
}
