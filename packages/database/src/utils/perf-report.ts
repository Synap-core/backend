/**
 * PERF REPORT (0570): the pod measures its own load, so an agent can say what
 * costs without SSH.
 *
 * WHY. On 22 Dec 2026 the live pod's Postgres ran at 4/4 cores. Every
 * measurement that found the causes needed root on the host: two
 * `pg_stat_statements(false)` snapshots 120 s apart diffed by queryid, and
 * MCP tool timings grepped from the `mcp-tool-call` log lines. The pod's
 * "Optimization sweep" playbook, whose agents have no SSH, stalled at its
 * first stage in 12 of 13 runs. This module takes the same two measurements
 * inside the pod and keeps them 30 days:
 *
 *   - STATEMENTS: every 10 minutes `takeStatementSnapshot` reads the
 *     cumulative counters per queryid, diffs them against the previous
 *     reading (kept in `perf_statement_baseline`, so a restart loses
 *     nothing), and stores the interval's total time and calls over EVERY
 *     statement plus the top 200 statements by time. A counter that went
 *     down restarted (a reset, or the statement was evicted and came back):
 *     it counts from zero, never as a negative delta. When pg_stat_statements
 *     cannot be read, the interval is stored `unavailable` with the reason.
 *   - TOOLS: each API process sums MCP tool calls in memory per 10-minute
 *     bucket and tool (`PerfToolCounter`) and flushes them in one additive
 *     upsert, so several processes add up.
 *
 * `readPerfReport` is the one read; the access rule is the caller's
 * (`perf.report`, pod admins only).
 */

import { and, desc, eq, gt, gte, inArray, lt, lte, sql } from "drizzle-orm";
import { DAY_MS, MINUTE_MS } from "@synap-core/types/time";
import type { UsageDb } from "./api-usage.js";
import {
  perfIntervals,
  perfIntervalStatements,
  perfStatementBaseline,
  perfToolBuckets,
  type PerfStatementCounters,
} from "../schema/perf-report.js";

/** Any drizzle Postgres handle (the pod's `db`, a transaction, PGlite in tests). */
export type PerfDb = UsageDb;

/** The snapshot cadence and the tool bucket width. */
export const PERF_INTERVAL_MS = 10 * MINUTE_MS;
/** Statements kept per interval, largest time first. */
export const PERF_TOP_KEPT = 200;
/** Statements and tools a report lists. */
export const PERF_REPORT_TOP = 25;
export const PERF_RETENTION_DAYS = 30;
/** A statement's normalized text is cut here in a report. */
export const PERF_QUERY_TEXT_CHARS = 500;

/** postgres-js answers an array-like RowList; PGlite and node-postgres `{ rows }`. */
function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return ((result as { rows?: T[] } | null)?.rows ?? []) as T[];
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 500);
}

// ── Statements: read, diff, store ────────────────────────────────────────────

/** Cumulative counters as pg_stat_statements has them now. */
export interface StatementReading {
  /** `pg_stat_statements_info.stats_reset` in ms; a change restarts every counter. */
  statsResetMs: number | null;
  counters: PerfStatementCounters;
}

export interface StatementDelta {
  queryid: string;
  calls: number;
  execMs: number;
}

export interface StatementDiff {
  /** Over EVERY statement that ran, not only the kept top. */
  totalExecMs: number;
  totalCalls: number;
  statements: number;
  /** Statements seen before whose counters restarted. */
  resetStatements: number;
  /** The largest by time, at most `keep`. */
  top: StatementDelta[];
}

/**
 * PURE: what ran between two readings. A statement absent from `prev` ran
 * entirely in the interval; one whose calls or time went DOWN restarted
 * (`pg_stat_statements_reset`, or evicted at `pg_stat_statements.max` and
 * added again) and counts from zero; a changed `stats_reset` restarts all.
 * Postgres 15 has no per-statement `stats_since`, so a statement evicted and
 * re-added that already passed its old counters is undercounted: the only
 * miss left, and a small one at max 20000 entries.
 */
export function diffStatementCounters(
  prev: StatementReading,
  cur: StatementReading,
  keep: number = PERF_TOP_KEPT
): StatementDiff {
  const allRestarted = prev.statsResetMs !== cur.statsResetMs;
  let totalExecMs = 0;
  let totalCalls = 0;
  let resetStatements = 0;
  const ran: StatementDelta[] = [];
  for (const [queryid, [calls, execMs]] of Object.entries(cur.counters)) {
    const before = Object.hasOwn(prev.counters, queryid)
      ? prev.counters[queryid]
      : undefined;
    const restarted =
      before !== undefined &&
      (allRestarted || calls < before[0] || execMs < before[1]);
    if (restarted) resetStatements += 1;
    const from = before === undefined || restarted ? [0, 0] : before;
    const delta = {
      queryid,
      calls: calls - from[0]!,
      execMs: execMs - from[1]!,
    };
    if (delta.calls === 0 && delta.execMs === 0) continue;
    totalCalls += delta.calls;
    totalExecMs += delta.execMs;
    ran.push(delta);
  }
  ran.sort((a, b) => b.execMs - a.execMs || a.queryid.localeCompare(b.queryid));
  return {
    totalExecMs,
    totalCalls,
    statements: ran.length,
    resetStatements,
    top: ran.slice(0, keep),
  };
}

/**
 * Read every statement's cumulative counters, summed per queryid over
 * users, databases and nesting (the unit the 22 Dec measurement diffed).
 * `(false)`: no query text, which lives in a file of megabytes. Throws when
 * the extension is missing or not preloaded; the snapshot records that.
 */
export async function readStatementCounters(
  executor: PerfDb
): Promise<StatementReading> {
  const rows = rowsOf<{ queryid: string; calls: number; exec_ms: number }>(
    await executor.execute(sql`
      SELECT queryid::text AS queryid,
             sum(calls)::float8 AS calls,
             sum(total_exec_time)::float8 AS exec_ms
        FROM pg_stat_statements(false)
       WHERE queryid IS NOT NULL
       GROUP BY queryid
    `)
  );
  const info = rowsOf<{ reset_ms: number | null }>(
    await executor.execute(sql`
      SELECT (extract(epoch FROM stats_reset) * 1000)::float8 AS reset_ms
        FROM pg_stat_statements_info
    `)
  );
  const counters: PerfStatementCounters = {};
  for (const r of rows)
    counters[r.queryid] = [Number(r.calls), Number(r.exec_ms)];
  const resetMs = info[0]?.reset_ms;
  return {
    statsResetMs: resetMs == null ? null : Number(resetMs),
    counters,
  };
}

export type StatementSnapshotOutcome =
  /** The first reading: kept as the baseline, no interval yet. */
  | { status: "baseline" }
  | {
      status: "measured";
      intervalId: string;
      statements: number;
      totalExecMs: number;
    }
  | { status: "unavailable"; reason: string }
  /** Another run replaced the baseline at or after `now`: nothing to diff. */
  | { status: "skipped" };

/**
 * Take one snapshot: diff the counters against the baseline, store the
 * interval and its top statements, replace the baseline, in one transaction.
 * The baseline row is locked, so two overlapping runs never diff against the
 * same reading. A read that fails stores an `unavailable` interval with the
 * reason and leaves the baseline: the report then says why, never zeros.
 */
export async function takeStatementSnapshot(
  executor: PerfDb,
  now: Date = new Date(),
  read: (executor: PerfDb) => Promise<StatementReading> = readStatementCounters
): Promise<StatementSnapshotOutcome> {
  let cur: StatementReading;
  try {
    cur = await read(executor);
  } catch (err) {
    const reason = errorText(err);
    const [last] = await executor
      .select({ endedAt: perfIntervals.endedAt })
      .from(perfIntervals)
      .orderBy(desc(perfIntervals.endedAt))
      .limit(1);
    await executor.insert(perfIntervals).values({
      startedAt:
        last && last.endedAt < now
          ? last.endedAt
          : new Date(now.getTime() - PERF_INTERVAL_MS),
      endedAt: now,
      status: "unavailable",
      reason,
    });
    return { status: "unavailable", reason };
  }

  const statsReset =
    cur.statsResetMs === null ? null : new Date(cur.statsResetMs);
  return executor.transaction(async (tx) => {
    const [base] = await tx
      .select()
      .from(perfStatementBaseline)
      .where(eq(perfStatementBaseline.id, 1))
      .for("update");
    if (!base) {
      await tx
        .insert(perfStatementBaseline)
        .values({ id: 1, takenAt: now, statsReset, counters: cur.counters })
        .onConflictDoNothing();
      return { status: "baseline" } as const;
    }
    if (base.takenAt.getTime() >= now.getTime()) {
      return { status: "skipped" } as const;
    }
    const diff = diffStatementCounters(
      {
        statsResetMs: base.statsReset ? base.statsReset.getTime() : null,
        counters: base.counters,
      },
      cur
    );
    const [interval] = await tx
      .insert(perfIntervals)
      .values({
        startedAt: base.takenAt,
        endedAt: now,
        status: "measured",
        totalExecMs: diff.totalExecMs,
        totalCalls: diff.totalCalls,
        statements: diff.statements,
        resetStatements: diff.resetStatements,
      })
      .returning({ id: perfIntervals.id });
    if (diff.top.length > 0) {
      await tx.insert(perfIntervalStatements).values(
        diff.top.map((d) => ({
          intervalId: interval!.id,
          queryid: d.queryid,
          calls: d.calls,
          execMs: d.execMs,
        }))
      );
    }
    await tx
      .update(perfStatementBaseline)
      .set({ takenAt: now, statsReset, counters: cur.counters })
      .where(eq(perfStatementBaseline.id, 1));
    return {
      status: "measured",
      intervalId: interval!.id,
      statements: diff.statements,
      totalExecMs: diff.totalExecMs,
    } as const;
  });
}

// ── Tools: count in memory, flush additively ─────────────────────────────────

/** A tool name longer than this is cut: the name comes from the caller. */
const TOOL_NAME_CHARS = 100;

export interface PerfToolRow {
  bucketStart: Date;
  tool: string;
  calls: number;
  failures: number;
  totalMs: number;
  maxMs: number;
}

/** Start of the 10-minute bucket `at` falls in. */
export function perfBucketStart(at: number): Date {
  return new Date(Math.floor(at / PERF_INTERVAL_MS) * PERF_INTERVAL_MS);
}

/**
 * MCP tool calls since the last drain, per bucket and tool. `maxTuples`
 * bounds memory (a caller can name any tool, and a database that stays
 * unreachable keeps every row): past it a NEW tuple is dropped and counted in
 * `dropped`; an existing one still counts.
 */
export class PerfToolCounter {
  private readonly rows = new Map<string, PerfToolRow>();
  dropped = 0;

  constructor(private readonly maxTuples = 5_000) {}

  get size(): number {
    return this.rows.size;
  }

  record(tool: string, ms: number, failed: boolean, at: number = Date.now()) {
    const rounded = Math.max(0, Math.round(ms));
    this.add({
      bucketStart: perfBucketStart(at),
      tool: tool.slice(0, TOOL_NAME_CHARS),
      calls: 1,
      failures: failed ? 1 : 0,
      totalMs: rounded,
      maxMs: rounded,
    });
  }

  /** Merge a row back (a flush that failed keeps its counts for the next one). */
  add(row: PerfToolRow): void {
    const key = `${row.bucketStart.getTime()}|${row.tool}`;
    const prev = this.rows.get(key);
    if (prev) {
      prev.calls += row.calls;
      prev.failures += row.failures;
      prev.totalMs += row.totalMs;
      prev.maxMs = Math.max(prev.maxMs, row.maxMs);
      return;
    }
    if (this.rows.size >= this.maxTuples) {
      this.dropped += row.calls;
      return;
    }
    this.rows.set(key, { ...row });
  }

  /** Every tuple counted so far; the counter is empty afterwards. */
  drain(): PerfToolRow[] {
    const out = [...this.rows.values()];
    this.rows.clear();
    return out;
  }
}

/**
 * Write `rows` in ONE upsert that ADDS to a stored bucket (and keeps the
 * larger max), so two processes, or two flushes in one bucket, sum.
 */
export async function flushPerfTools(
  rows: readonly PerfToolRow[],
  executor: PerfDb
): Promise<number> {
  if (rows.length === 0) return 0;
  const t = perfToolBuckets;
  await executor
    .insert(t)
    .values(rows.map((r) => ({ ...r })))
    .onConflictDoUpdate({
      target: [t.bucketStart, t.tool],
      set: {
        calls: sql`${t.calls} + excluded.calls`,
        failures: sql`${t.failures} + excluded.failures`,
        totalMs: sql`${t.totalMs} + excluded.total_ms`,
        maxMs: sql`GREATEST(${t.maxMs}, excluded.max_ms)`,
      },
    });
  return rows.length;
}

// ── Retention ────────────────────────────────────────────────────────────────

/**
 * Delete intervals (their statements go with them) and tool buckets older
 * than `days`. Counted in the database: the deleted rows never travel back.
 */
export async function deleteExpiredPerf(
  executor: PerfDb,
  days: number = PERF_RETENTION_DAYS,
  now: Date = new Date()
): Promise<{ intervals: number; toolBuckets: number }> {
  const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
  const [intervals] = rowsOf<{ n: number }>(
    await executor.execute(sql`
      WITH gone AS (
        DELETE FROM ${perfIntervals} WHERE ${perfIntervals.endedAt} < ${cutoff}
        RETURNING 1
      )
      SELECT count(*)::int AS n FROM gone
    `)
  );
  const [toolBuckets] = rowsOf<{ n: number }>(
    await executor.execute(sql`
      WITH gone AS (
        DELETE FROM ${perfToolBuckets} WHERE ${perfToolBuckets.bucketStart} < ${cutoff}
        RETURNING 1
      )
      SELECT count(*)::int AS n FROM gone
    `)
  );
  return {
    intervals: Number(intervals?.n ?? 0),
    toolBuckets: Number(toolBuckets?.n ?? 0),
  };
}

// ── Read ─────────────────────────────────────────────────────────────────────

export interface PerfWindow {
  since: Date;
  until: Date;
}

export interface PerfStatementLine {
  queryid: string;
  calls: number;
  execMs: number;
  meanMs: number | null;
  /** Of every statement's time in the window. */
  share: number | null;
  previousCalls: number;
  previousExecMs: number;
  /** Normalized text read now; null when pg_stat_statements no longer holds it. */
  query: string | null;
}

export interface PerfToolLine {
  tool: string;
  calls: number;
  failures: number;
  totalMs: number;
  meanMs: number | null;
  maxMs: number;
  previousCalls: number;
  previousTotalMs: number;
}

export interface PerfReport {
  window: { since: string; until: string };
  previousWindow: { since: string; until: string };
  statements: {
    /**
     * `measured`: at least one interval was measured (`unavailableIntervals`
     * says if others were not). `unavailable`: every interval failed to read
     * pg_stat_statements (`reason`). `not_measured_yet`: no interval ended in
     * the window (the job has not run twice yet). Totals are null unless
     * measured: an unmeasured window is never read as zero.
     */
    status: "measured" | "unavailable" | "not_measured_yet";
    reason: string | null;
    measuredIntervals: number;
    unavailableIntervals: number;
    /** The span the measured intervals cover (each is ~10 minutes). */
    covered: { from: string; to: string } | null;
    totalExecMs: number | null;
    totalCalls: number | null;
    previous: { totalExecMs: number | null; totalCalls: number | null };
    /**
     * Each interval keeps its top 200 statements, so a statement's sum here
     * is a floor when it fell out of some intervals' top; the totals count
     * every statement.
     */
    top: PerfStatementLine[];
    /** Why the texts could not be read now, if they could not. */
    queryTextUnavailable: string | null;
  };
  tools: {
    /** Over 10-minute buckets that START in the window. */
    totalCalls: number;
    totalMs: number;
    previous: { totalCalls: number; totalMs: number };
    top: PerfToolLine[];
  };
  retentionDays: number;
}

interface IntervalSummary {
  measured: number;
  unavailable: number;
  totalExecMs: number | null;
  totalCalls: number | null;
  from: Date | null;
  to: Date | null;
  reason: string | null;
}

const inWindow = (w: PerfWindow) =>
  and(gt(perfIntervals.endedAt, w.since), lte(perfIntervals.endedAt, w.until));

async function summarizeIntervals(
  executor: PerfDb,
  w: PerfWindow
): Promise<IntervalSummary> {
  const i = perfIntervals;
  const rows = await executor
    .select({
      status: i.status,
      n: sql<number>`count(*)::int`,
      execMs: sql<number | null>`sum(${i.totalExecMs})::float8`,
      calls: sql<number | null>`sum(${i.totalCalls})::float8`,
      from: sql<string | null>`min(${i.startedAt})`,
      to: sql<string | null>`max(${i.endedAt})`,
    })
    .from(i)
    .where(inWindow(w))
    .groupBy(i.status);
  const measured = rows.find((r) => r.status === "measured");
  const unavailable = rows.find((r) => r.status === "unavailable");
  let reason: string | null = null;
  if (unavailable) {
    const [last] = await executor
      .select({ reason: i.reason })
      .from(i)
      .where(and(inWindow(w), eq(i.status, "unavailable")))
      .orderBy(desc(i.endedAt))
      .limit(1);
    reason = last?.reason ?? null;
  }
  return {
    measured: Number(measured?.n ?? 0),
    unavailable: Number(unavailable?.n ?? 0),
    totalExecMs: measured ? Number(measured.execMs ?? 0) : null,
    totalCalls: measured ? Number(measured.calls ?? 0) : null,
    from: measured?.from ? new Date(measured.from) : null,
    to: measured?.to ? new Date(measured.to) : null,
    reason,
  };
}

async function statementSums(
  executor: PerfDb,
  w: PerfWindow,
  only?: string[]
): Promise<Array<{ queryid: string; calls: number; execMs: number }>> {
  const s = perfIntervalStatements;
  const rows = await executor
    .select({
      queryid: s.queryid,
      calls: sql<number>`sum(${s.calls})::float8`,
      execMs: sql<number>`sum(${s.execMs})::float8`,
    })
    .from(s)
    .innerJoin(perfIntervals, eq(perfIntervals.id, s.intervalId))
    .where(only ? and(inWindow(w), inArray(s.queryid, only)) : inWindow(w))
    .groupBy(s.queryid)
    .orderBy(sql`sum(${s.execMs}) DESC`, s.queryid)
    .limit(only ? only.length : PERF_REPORT_TOP);
  return rows.map((r) => ({
    queryid: r.queryid,
    calls: Number(r.calls),
    execMs: Number(r.execMs),
  }));
}

async function toolSums(
  executor: PerfDb,
  w: PerfWindow,
  only?: string[]
): Promise<
  Array<Omit<PerfToolLine, "meanMs" | "previousCalls" | "previousTotalMs">>
> {
  const t = perfToolBuckets;
  const inside = and(gte(t.bucketStart, w.since), lt(t.bucketStart, w.until));
  const rows = await executor
    .select({
      tool: t.tool,
      calls: sql<number>`sum(${t.calls})::float8`,
      failures: sql<number>`sum(${t.failures})::float8`,
      totalMs: sql<number>`sum(${t.totalMs})::float8`,
      maxMs: sql<number>`max(${t.maxMs})`,
    })
    .from(t)
    .where(only ? and(inside, inArray(t.tool, only)) : inside)
    .groupBy(t.tool)
    .orderBy(sql`sum(${t.totalMs}) DESC`, t.tool)
    .limit(only ? only.length : PERF_REPORT_TOP);
  return rows.map((r) => ({
    tool: r.tool,
    calls: Number(r.calls),
    failures: Number(r.failures),
    totalMs: Number(r.totalMs),
    maxMs: Number(r.maxMs),
  }));
}

async function toolTotals(
  executor: PerfDb,
  w: PerfWindow
): Promise<{ totalCalls: number; totalMs: number }> {
  const t = perfToolBuckets;
  const [row] = await executor
    .select({
      calls: sql<number | null>`sum(${t.calls})::float8`,
      totalMs: sql<number | null>`sum(${t.totalMs})::float8`,
    })
    .from(t)
    .where(and(gte(t.bucketStart, w.since), lt(t.bucketStart, w.until)));
  return {
    totalCalls: Number(row?.calls ?? 0),
    totalMs: Number(row?.totalMs ?? 0),
  };
}

/**
 * The normalized text of each queryid, read now from pg_stat_statements
 * (texts are not stored: they are the pod's schema and its usage, and
 * pg_stat_statements already keeps them). One row per queryid, cut.
 */
export async function readStatementTexts(
  executor: PerfDb,
  queryids: readonly string[]
): Promise<Map<string, string>> {
  if (queryids.length === 0) return new Map();
  const rows = rowsOf<{ queryid: string; query: string }>(
    await executor.execute(sql`
      SELECT DISTINCT ON (queryid) queryid::text AS queryid,
             left(query, ${PERF_QUERY_TEXT_CHARS}) AS query
        FROM pg_stat_statements(true)
       WHERE queryid IN (${sql.join(
         queryids.map((id) => sql`${id}::bigint`),
         sql`, `
       )})
       ORDER BY queryid
    `)
  );
  return new Map(rows.map((r) => [r.queryid, r.query]));
}

/**
 * The report for `w`, with the same-length window just before it for
 * deltas. `readTexts` is injectable for tests (PGlite has no
 * pg_stat_statements); a failed text read is said in `queryTextUnavailable`,
 * the numbers stand.
 */
export async function readPerfReport(
  executor: PerfDb,
  w: PerfWindow,
  readTexts: typeof readStatementTexts = readStatementTexts
): Promise<PerfReport> {
  const span = w.until.getTime() - w.since.getTime();
  const prev: PerfWindow = {
    since: new Date(w.since.getTime() - span),
    until: w.since,
  };

  const [summary, prevSummary, top, tools, totals, prevTotals] =
    await Promise.all([
      summarizeIntervals(executor, w),
      summarizeIntervals(executor, prev),
      statementSums(executor, w),
      toolSums(executor, w),
      toolTotals(executor, w),
      toolTotals(executor, prev),
    ]);
  const [prevTop, prevTools] = await Promise.all([
    top.length
      ? statementSums(
          executor,
          prev,
          top.map((s) => s.queryid)
        )
      : [],
    tools.length
      ? toolSums(
          executor,
          prev,
          tools.map((t) => t.tool)
        )
      : [],
  ]);

  let texts = new Map<string, string>();
  let queryTextUnavailable: string | null = null;
  if (top.length > 0) {
    try {
      texts = await readTexts(
        executor,
        top.map((s) => s.queryid)
      );
    } catch (err) {
      queryTextUnavailable = errorText(err);
    }
  }

  const prevStmt = new Map(prevTop.map((s) => [s.queryid, s]));
  const prevTool = new Map(prevTools.map((t) => [t.tool, t]));
  const total = summary.totalExecMs;
  const status =
    summary.measured > 0
      ? "measured"
      : summary.unavailable > 0
        ? "unavailable"
        : "not_measured_yet";

  return {
    window: { since: w.since.toISOString(), until: w.until.toISOString() },
    previousWindow: {
      since: prev.since.toISOString(),
      until: prev.until.toISOString(),
    },
    statements: {
      status,
      reason: summary.reason,
      measuredIntervals: summary.measured,
      unavailableIntervals: summary.unavailable,
      covered:
        summary.from && summary.to
          ? { from: summary.from.toISOString(), to: summary.to.toISOString() }
          : null,
      totalExecMs: total,
      totalCalls: summary.totalCalls,
      previous: {
        totalExecMs: prevSummary.totalExecMs,
        totalCalls: prevSummary.totalCalls,
      },
      top: top.map((s) => ({
        queryid: s.queryid,
        calls: s.calls,
        execMs: s.execMs,
        meanMs: s.calls > 0 ? s.execMs / s.calls : null,
        share: total ? s.execMs / total : null,
        previousCalls: prevStmt.get(s.queryid)?.calls ?? 0,
        previousExecMs: prevStmt.get(s.queryid)?.execMs ?? 0,
        query: texts.get(s.queryid) ?? null,
      })),
      queryTextUnavailable,
    },
    tools: {
      totalCalls: totals.totalCalls,
      totalMs: totals.totalMs,
      previous: prevTotals,
      top: tools.map((t) => ({
        ...t,
        meanMs: t.calls > 0 ? t.totalMs / t.calls : null,
        previousCalls: prevTool.get(t.tool)?.calls ?? 0,
        previousTotalMs: prevTool.get(t.tool)?.totalMs ?? 0,
      })),
    },
    retentionDays: PERF_RETENTION_DAYS,
  };
}
