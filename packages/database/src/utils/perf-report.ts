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
 *     cumulative counters of each pg_stat_statements entry of the pod's
 *     database, diffs each against the previous reading (kept in
 *     `perf_statement_baseline`, so a restart loses nothing), sums them per
 *     queryid, and stores the interval's execution and planning time and
 *     calls over EVERY statement plus the top 200 statements by time. A
 *     counter that went down restarted (a reset, or the entry was evicted
 *     and came back): it counts from zero, never as a negative delta. When
 *     pg_stat_statements cannot be read, the interval is stored
 *     `unavailable` with the reason.
 *   - TOOLS: each API process sums MCP tool calls in memory per 10-minute
 *     bucket and tool (`PerfToolCounter`) and flushes them in one additive
 *     upsert, so several processes add up.
 *
 * `readPerfReport` is the one read; the access rule is the caller's
 * (`perf.report`, pod admins only).
 */

import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  lte,
  sql,
  type SQL,
} from "drizzle-orm";
import { DAY_MS, MINUTE_MS } from "@synap-core/types/time";
import type { UsageDb } from "./api-usage.js";
import {
  perfIntervals,
  perfIntervalStatements,
  perfStatementBaseline,
  perfToolBuckets,
  type PerfStatementCounters,
} from "../schema/perf-report.js";

/** The key of perf_statement_baseline's ONE row (0570). */
const PERF_BASELINE_ID = "statements";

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

/**
 * The pod's own database only. One Postgres serves the pod, Kratos and Hydra:
 * on the live pod (22 Dec 2026) pg_stat_statements held entries of four
 * databases (synap 18,840, kratos 176, hydra 133, postgres 11). The report is
 * about what the pod can act on, and another database's text is not its own.
 */
const CURRENT_DB = sql`dbid = (SELECT oid FROM pg_database WHERE datname = current_database())`;

/** The key of one pg_stat_statements entry: queryid first (`queryidOfEntry`). */
export function perfEntryKey(
  queryid: string,
  userid: string,
  dbid: string,
  toplevel: boolean
): string {
  return `${queryid}|${userid}|${dbid}|${toplevel ? 1 : 0}`;
}

function queryidOfEntry(key: string): string {
  const bar = key.indexOf("|");
  return bar < 0 ? key : key.slice(0, bar);
}

/** Cumulative counters as pg_stat_statements has them now, per entry. */
export interface StatementReading {
  /** `pg_stat_statements_info.stats_reset` in ms; a change restarts every counter. */
  statsResetMs: number | null;
  counters: PerfStatementCounters;
}

export interface StatementDelta {
  queryid: string;
  calls: number;
  execMs: number;
  planMs: number;
}

export interface StatementDiff {
  /** Over EVERY statement that ran, not only the kept top. */
  totalExecMs: number;
  totalPlanMs: number;
  totalCalls: number;
  statements: number;
  /** Entries seen before whose counters restarted. */
  resetStatements: number;
  /** The largest by time (execution + planning), at most `keep`. */
  top: StatementDelta[];
}

/**
 * PURE: what ran between two readings, diffed per pg_stat_statements ENTRY
 * (queryid, user, database, nesting) and only then summed per queryid. A
 * queryid has several entries (99 on the live pod, 22 Dec 2026), and entries
 * are evicted one by one (885 deallocations since 7 Dec): summed first, one
 * evicted entry would make the queryid's total go down and its whole lifetime
 * read as one interval. So: an entry gone since `prev` adds nothing; a new
 * entry ran entirely in the interval; an entry whose calls or time went DOWN
 * restarted (`pg_stat_statements_reset`, or evicted and added again) and
 * counts from zero; a changed `stats_reset` restarts all. Postgres 15 has no
 * per-entry `stats_since`, so an entry evicted and re-added that already
 * passed its old counters is undercounted: the miss left.
 */
export function diffStatementCounters(
  prev: StatementReading,
  cur: StatementReading,
  keep: number = PERF_TOP_KEPT
): StatementDiff {
  // Postgres reports microseconds; the stored baseline keeps milliseconds.
  const ms = (v: number | null) => (v === null ? null : Math.floor(v));
  const allRestarted = ms(prev.statsResetMs) !== ms(cur.statsResetMs);
  let resetStatements = 0;
  const byQuery = new Map<string, StatementDelta>();
  for (const [entry, [calls, execMs, planMs]] of Object.entries(cur.counters)) {
    const before = Object.hasOwn(prev.counters, entry)
      ? prev.counters[entry]
      : undefined;
    const restarted =
      before !== undefined &&
      (allRestarted ||
        calls < before[0] ||
        execMs < before[1] ||
        planMs < (before[2] ?? 0));
    if (restarted) resetStatements += 1;
    const from = before === undefined || restarted ? [0, 0, 0] : before;
    const dCalls = calls - from[0]!;
    const dExec = execMs - from[1]!;
    const dPlan = planMs - (from[2] ?? 0);
    if (dCalls === 0 && dExec === 0 && dPlan === 0) continue;
    const queryid = queryidOfEntry(entry);
    const sum = byQuery.get(queryid);
    if (sum) {
      sum.calls += dCalls;
      sum.execMs += dExec;
      sum.planMs += dPlan;
    } else {
      byQuery.set(queryid, {
        queryid,
        calls: dCalls,
        execMs: dExec,
        planMs: dPlan,
      });
    }
  }
  const ran = [...byQuery.values()];
  let totalExecMs = 0;
  let totalPlanMs = 0;
  let totalCalls = 0;
  for (const d of ran) {
    totalExecMs += d.execMs;
    totalPlanMs += d.planMs;
    totalCalls += d.calls;
  }
  ran.sort(
    (a, b) =>
      b.execMs + b.planMs - (a.execMs + a.planMs) ||
      a.queryid.localeCompare(b.queryid)
  );
  return {
    totalExecMs,
    totalPlanMs,
    totalCalls,
    statements: ran.length,
    resetStatements,
    top: ran.slice(0, keep),
  };
}

/**
 * The counters read: every entry of the pod's database. `(false)`: no query
 * text, which lives in a file of megabytes. `total_plan_time` is counted
 * since `pg_stat_statements.track_planning=on` (14 Dec 2026: an unbounded
 * events read planned in 134-530 ms and no total showed it); off, it is 0.
 */
export function statementCountersSql(): SQL {
  return sql`
    SELECT queryid::text AS queryid, userid::text AS userid,
           dbid::text AS dbid, toplevel,
           calls::float8 AS calls,
           total_exec_time::float8 AS exec_ms,
           total_plan_time::float8 AS plan_ms
      FROM pg_stat_statements(false)
     WHERE queryid IS NOT NULL AND ${CURRENT_DB}
  `;
}

/**
 * Read every entry's cumulative counters. Throws when the extension is
 * missing or not preloaded; the snapshot records that.
 */
export async function readStatementCounters(
  executor: PerfDb
): Promise<StatementReading> {
  const rows = rowsOf<{
    queryid: string;
    userid: string;
    dbid: string;
    toplevel: boolean;
    calls: number;
    exec_ms: number;
    plan_ms: number;
  }>(await executor.execute(statementCountersSql()));
  const info = rowsOf<{ reset_ms: number | null }>(
    await executor.execute(sql`
      SELECT (extract(epoch FROM stats_reset) * 1000)::float8 AS reset_ms
        FROM pg_stat_statements_info
    `)
  );
  const counters: PerfStatementCounters = {};
  for (const r of rows) {
    counters[perfEntryKey(r.queryid, r.userid, r.dbid, r.toplevel)] = [
      Number(r.calls),
      Number(r.exec_ms),
      Number(r.plan_ms),
    ];
  }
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
  /** The baseline is at or after `now` (a run that started later won): nothing to diff. */
  | { status: "skipped" };

/** A failed counters read, carried out of the transaction it rolled back. */
class StatementReadFailure extends Error {}

/**
 * Take one snapshot in one transaction: lock the baseline row, THEN read the
 * counters, so two overlapping runs each diff a reading against the one
 * taken just before it, never an older reading against a newer baseline;
 * store the interval and its top statements; replace the baseline. A read
 * that fails stores an `unavailable` interval with the reason and leaves the
 * baseline: the report then says why, never zeros.
 */
export async function takeStatementSnapshot(
  executor: PerfDb,
  now: Date = new Date(),
  read: (executor: PerfDb) => Promise<StatementReading> = readStatementCounters
): Promise<StatementSnapshotOutcome> {
  try {
    return await executor.transaction(async (tx) => {
      const [base] = await tx
        .select()
        .from(perfStatementBaseline)
        .where(eq(perfStatementBaseline.id, PERF_BASELINE_ID))
        .for("update");
      if (base && base.takenAt.getTime() >= now.getTime()) {
        return { status: "skipped" } as const;
      }
      let cur: StatementReading;
      try {
        cur = await read(tx as unknown as PerfDb);
      } catch (err) {
        throw new StatementReadFailure(errorText(err));
      }
      const statsReset =
        cur.statsResetMs === null ? null : new Date(cur.statsResetMs);
      if (!base) {
        await tx
          .insert(perfStatementBaseline)
          .values({
            id: PERF_BASELINE_ID,
            takenAt: now,
            statsReset,
            counters: cur.counters,
          })
          .onConflictDoNothing();
        return { status: "baseline" } as const;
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
          totalPlanMs: diff.totalPlanMs,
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
            planMs: d.planMs,
          }))
        );
      }
      await tx
        .update(perfStatementBaseline)
        .set({ takenAt: now, statsReset, counters: cur.counters })
        .where(eq(perfStatementBaseline.id, PERF_BASELINE_ID));
      return {
        status: "measured",
        intervalId: interval!.id,
        statements: diff.statements,
        totalExecMs: diff.totalExecMs,
      } as const;
    });
  } catch (err) {
    if (!(err instanceof StatementReadFailure)) throw err;
    const reason = err.message;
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
  planMs: number;
  /** Execution + planning, the time the line is ranked by. */
  timeMs: number;
  /** `timeMs` per call. */
  meanMs: number | null;
  /** Of every statement's time (execution + planning) in the window. */
  share: number | null;
  previousCalls: number;
  previousTimeMs: number;
  /** Normalized text read now, a plain query only; else null and `queryNote` says why. */
  query: string | null;
  queryNote: string | null;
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
    /**
     * The span the measured intervals cover. Each should be ~10 minutes;
     * `longIntervals` counts those longer than twice that (the job stopped,
     * and one interval swallowed the gap), `longestIntervalMs` the worst.
     */
    covered: {
      from: string;
      to: string;
      longestIntervalMs: number;
      longIntervals: number;
    } | null;
    totalExecMs: number | null;
    totalPlanMs: number | null;
    totalCalls: number | null;
    previous: {
      totalExecMs: number | null;
      totalPlanMs: number | null;
      totalCalls: number | null;
      /** Compare totals only when both windows measured about as much. */
      measuredIntervals: number;
      unavailableIntervals: number;
    };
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
  totalPlanMs: number | null;
  totalCalls: number | null;
  from: Date | null;
  to: Date | null;
  longestIntervalMs: number;
  longIntervals: number;
  reason: string | null;
}

/** A measured interval longer than this swallowed a gap (the job stopped). */
export const PERF_LONG_INTERVAL_MS = 2 * PERF_INTERVAL_MS;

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
      planMs: sql<number | null>`sum(${i.totalPlanMs})::float8`,
      calls: sql<number | null>`sum(${i.totalCalls})::float8`,
      from: sql<string | null>`min(${i.startedAt})`,
      to: sql<string | null>`max(${i.endedAt})`,
      longestMs: sql<
        number | null
      >`max(extract(epoch FROM ${i.endedAt} - ${i.startedAt}) * 1000)::float8`,
      long: sql<number>`count(*) FILTER (WHERE extract(epoch FROM ${i.endedAt} - ${i.startedAt}) * 1000 > ${PERF_LONG_INTERVAL_MS})::int`,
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
    totalPlanMs: measured ? Number(measured.planMs ?? 0) : null,
    totalCalls: measured ? Number(measured.calls ?? 0) : null,
    from: measured?.from ? new Date(measured.from) : null,
    to: measured?.to ? new Date(measured.to) : null,
    longestIntervalMs: Number(measured?.longestMs ?? 0),
    longIntervals: Number(measured?.long ?? 0),
    reason,
  };
}

async function statementSums(
  executor: PerfDb,
  w: PerfWindow,
  only?: string[]
): Promise<
  Array<{ queryid: string; calls: number; execMs: number; planMs: number }>
> {
  const s = perfIntervalStatements;
  const rows = await executor
    .select({
      queryid: s.queryid,
      calls: sql<number>`sum(${s.calls})::float8`,
      execMs: sql<number>`sum(${s.execMs})::float8`,
      planMs: sql<number>`sum(${s.planMs})::float8`,
    })
    .from(s)
    .innerJoin(perfIntervals, eq(perfIntervals.id, s.intervalId))
    // An interval marked unavailable keeps its rows (0589): never summed.
    .where(
      and(
        inWindow(w),
        eq(perfIntervals.status, "measured"),
        only ? inArray(s.queryid, only) : undefined
      )
    )
    .groupBy(s.queryid)
    .orderBy(sql`sum(${s.execMs} + ${s.planMs}) DESC`, s.queryid)
    .limit(only ? only.length : PERF_REPORT_TOP);
  return rows.map((r) => ({
    queryid: r.queryid,
    calls: Number(r.calls),
    execMs: Number(r.execMs),
    planMs: Number(r.planMs),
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
 * Statements whose normalized text a report shows: plain queries, whose
 * constants pg_stat_statements replaces with `$n`. Postgres 15 keeps a
 * utility statement's text verbatim (`SET`, DDL, `ALTER ROLE … PASSWORD
 * '…'`), literals included, so those are never shown.
 */
const PLAIN_QUERY =
  /^(?:SELECT|INSERT|UPDATE|DELETE|WITH|MERGE|VALUES|TABLE)\b/i;

export const UTILITY_STATEMENT_NOTE =
  "utility statement: its text can carry literals (a password, a setting), so it is not shown";
export const TEXT_GONE_NOTE =
  "pg_stat_statements no longer holds this statement's text";

/**
 * PURE: the text a report may show for `raw` (null when none is held), and
 * why not when it may not. Leading comments and parentheses are skipped to
 * find the first keyword.
 */
export function shownQueryText(raw: string | null | undefined): {
  query: string | null;
  queryNote: string | null;
} {
  if (raw == null) return { query: null, queryNote: TEXT_GONE_NOTE };
  const head = raw.replace(
    /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|\()*/,
    ""
  );
  return PLAIN_QUERY.test(head)
    ? { query: raw.slice(0, PERF_QUERY_TEXT_CHARS), queryNote: null }
    : { query: null, queryNote: UTILITY_STATEMENT_NOTE };
}

/** The texts read: the pod's database only, one row per queryid, cut. */
export function statementTextsSql(queryids: readonly string[]): SQL {
  return sql`
    SELECT DISTINCT ON (queryid) queryid::text AS queryid,
           left(query, ${PERF_QUERY_TEXT_CHARS}) AS query
      FROM pg_stat_statements(true)
     WHERE ${CURRENT_DB}
       AND queryid IN (${sql.join(
         queryids.map((id) => sql`${id}::bigint`),
         sql`, `
       )})
     ORDER BY queryid
  `;
}

/**
 * The normalized text of each queryid, read now from pg_stat_statements
 * (texts are not stored: they are the pod's schema and its usage, and
 * pg_stat_statements already keeps them). The report shows only what
 * `shownQueryText` allows.
 */
export async function readStatementTexts(
  executor: PerfDb,
  queryids: readonly string[]
): Promise<Map<string, string>> {
  if (queryids.length === 0) return new Map();
  const rows = rowsOf<{ queryid: string; query: string }>(
    await executor.execute(statementTextsSql(queryids))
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
  const total =
    summary.totalExecMs === null
      ? null
      : summary.totalExecMs + (summary.totalPlanMs ?? 0);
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
          ? {
              from: summary.from.toISOString(),
              to: summary.to.toISOString(),
              longestIntervalMs: summary.longestIntervalMs,
              longIntervals: summary.longIntervals,
            }
          : null,
      totalExecMs: summary.totalExecMs,
      totalPlanMs: summary.totalPlanMs,
      totalCalls: summary.totalCalls,
      previous: {
        totalExecMs: prevSummary.totalExecMs,
        totalPlanMs: prevSummary.totalPlanMs,
        totalCalls: prevSummary.totalCalls,
        measuredIntervals: prevSummary.measured,
        unavailableIntervals: prevSummary.unavailable,
      },
      top: top.map((s) => {
        const timeMs = s.execMs + s.planMs;
        const before = prevStmt.get(s.queryid);
        return {
          queryid: s.queryid,
          calls: s.calls,
          execMs: s.execMs,
          planMs: s.planMs,
          timeMs,
          meanMs: s.calls > 0 ? timeMs / s.calls : null,
          share: total ? timeMs / total : null,
          previousCalls: before?.calls ?? 0,
          previousTimeMs: before ? before.execMs + before.planMs : 0,
          ...(queryTextUnavailable
            ? { query: null, queryNote: null }
            : shownQueryText(texts.get(s.queryid))),
        };
      }),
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
