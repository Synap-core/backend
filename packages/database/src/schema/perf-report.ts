/**
 * Perf report schema (0570): what the pod measures of its own load, so an
 * agent reads it without SSH (22 Dec 2026: Postgres at 4/4 cores, and every
 * measurement that found why needed root on the host).
 *
 * Written by the 10-minute `perf-snapshot` job (statements) and by every API
 * process's MCP tool-call wrapper (tools); read only by pod admins through
 * the capability `perf.report`. The read and writes: `utils/perf-report.ts`.
 *
 * TELEMETRY, like `api_usage_buckets`: no user column, never through
 * governance. Kept 30 days by the daily `perf-retention` job.
 */

import {
  pgTable,
  uuid,
  text,
  timestamp,
  integer,
  bigint,
  doublePrecision,
  jsonb,
  index,
  primaryKey,
} from "drizzle-orm/pg-core";

/**
 * One pg_stat_statements entry (`queryid|userid|dbid|toplevel`, see
 * `perfEntryKey`) → [calls, total_exec_time ms, total_plan_time ms],
 * cumulative, as pg_stat_statements had them. Kept per entry, not per
 * queryid: an entry evicted alone must not read as its queryid restarting.
 */
export type PerfStatementCounters = Record<string, [number, number, number]>;

/**
 * The raw counters at the last snapshot: ONE row (id 'statements'), replaced
 * each time. A text key, not smallint: many PGlite fixtures give every primary
 * key a uuid default, which a text column takes and a smallint refuses.
 */
export const perfStatementBaseline = pgTable("perf_statement_baseline", {
  id: text("id").primaryKey().default("statements"),
  takenAt: timestamp("taken_at", {
    mode: "date",
    withTimezone: true,
  }).notNull(),
  /** `pg_stat_statements_info.stats_reset`: a change means every counter restarted. */
  statsReset: timestamp("stats_reset", { mode: "date", withTimezone: true }),
  counters: jsonb("counters").$type<PerfStatementCounters>().notNull(),
});

/** One snapshot interval: its totals, or why it could not be measured. */
export const perfIntervals = pgTable(
  "perf_intervals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    startedAt: timestamp("started_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
    endedAt: timestamp("ended_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
    status: text("status").$type<"measured" | "unavailable">().notNull(),
    /** Why pg_stat_statements could not be read (`unavailable` only). */
    reason: text("reason"),
    /** Every statement's time in the interval, not only the kept top. */
    totalExecMs: doublePrecision("total_exec_ms"),
    /** Every statement's planning time (`pg_stat_statements.track_planning`). */
    totalPlanMs: doublePrecision("total_plan_ms"),
    totalCalls: bigint("total_calls", { mode: "number" }),
    /** Distinct statements that ran in the interval. */
    statements: integer("statements"),
    /** Statements whose counters restarted (went down, or a stats reset). */
    resetStatements: integer("reset_statements"),
  },
  (table) => ({
    endedAtIdx: index("perf_intervals_ended_at_idx").on(table.endedAt),
  })
);

/** An interval's top statements by time, as deltas. */
export const perfIntervalStatements = pgTable(
  "perf_interval_statements",
  {
    intervalId: uuid("interval_id")
      .notNull()
      .references(() => perfIntervals.id, { onDelete: "cascade" }),
    /** pg_stat_statements' int8 queryid, as text: a JS number cannot hold it. */
    queryid: text("queryid").notNull(),
    calls: bigint("calls", { mode: "number" }).notNull(),
    execMs: doublePrecision("exec_ms").notNull(),
    planMs: doublePrecision("plan_ms").notNull().default(0),
  },
  (table) => ({
    pk: primaryKey({
      name: "perf_interval_statements_pk",
      columns: [table.intervalId, table.queryid],
    }),
  })
);

/** MCP tool calls per 10-minute bucket and tool, summed across processes. */
export const perfToolBuckets = pgTable(
  "perf_tool_buckets",
  {
    bucketStart: timestamp("bucket_start", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
    tool: text("tool").notNull(),
    calls: integer("calls").notNull().default(0),
    /** Calls that did not end `ok` (a tool error, a refusal, a throw). */
    failures: integer("failures").notNull().default(0),
    totalMs: bigint("total_ms", { mode: "number" }).notNull().default(0),
    maxMs: integer("max_ms").notNull().default(0),
  },
  (table) => ({
    pk: primaryKey({
      name: "perf_tool_buckets_pk",
      columns: [table.bucketStart, table.tool],
    }),
  })
);
