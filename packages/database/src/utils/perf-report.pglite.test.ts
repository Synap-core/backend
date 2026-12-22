/**
 * REAL-POSTGRES (PGlite) proof for the perf report (0563): the statement
 * snapshot, the tool timings, the retention and the read.
 *
 * The tables are built by the REAL migration (applied twice: idempotent).
 * PGlite has no pg_stat_statements, which is exactly the missing-extension
 * case; the measured cases hand the snapshot a reading, the shape
 * `readStatementCounters` returns.
 *
 * Each row rules out a wrong outcome:
 *   - two snapshots give the interval's deltas, and the read the right
 *     totals, shares, means and previous-window values (not cumulative
 *     counters, not shares of the kept top only);
 *   - a counter that went down, or a changed stats_reset, counts from zero
 *     (never a negative delta);
 *   - an interval keeps the top 200 by time while its totals count every
 *     statement;
 *   - retention deletes only intervals and buckets past 30 days;
 *   - tool calls sum per tool and bucket, and a second flush adds;
 *   - a missing extension is stored and read as `unavailable` with its
 *     reason, never as zero.
 */
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { REQUIRED_COLUMNS } from "./schema-coherence.js";
import {
  deleteExpiredPerf,
  diffStatementCounters,
  flushPerfTools,
  PERF_INTERVAL_MS,
  PERF_TOP_KEPT,
  PerfToolCounter,
  readPerfReport,
  takeStatementSnapshot,
  type PerfDb,
  type StatementReading,
} from "./perf-report.js";
import type { PerfStatementCounters } from "../schema/perf-report.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, `../../migrations/${f}`), "utf8");
const FILE = "0563_perf_report.sql";
const MIGRATION = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");

const T0 = new Date("2026-12-22T10:00:00Z");
const at = (n: number) => new Date(T0.getTime() + n * PERF_INTERVAL_MS);

let pg: PGlite;
let db: PerfDb;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(MIGRATION);
  await pg.exec(MIGRATION); // idempotent
  db = drizzle(pg) as unknown as PerfDb;
});

beforeEach(async () => {
  await pg.exec(
    `TRUNCATE perf_interval_statements, perf_intervals, perf_tool_buckets, perf_statement_baseline`
  );
});

const reading =
  (counters: PerfStatementCounters, statsResetMs: number | null = 1) =>
  async (): Promise<StatementReading> => ({ statsResetMs, counters });

async function storedDeltas(): Promise<Record<string, [number, number]>> {
  const { rows } = await pg.query<{
    queryid: string;
    calls: string;
    exec_ms: number;
  }>(`SELECT queryid, calls::text, exec_ms FROM perf_interval_statements`);
  return Object.fromEntries(
    rows.map((r) => [r.queryid, [Number(r.calls), r.exec_ms]])
  );
}

describe("0563 statement snapshots", () => {
  it("two snapshots give the interval's deltas; the read gives totals, shares and the previous window", async () => {
    expect(
      await takeStatementSnapshot(
        db,
        at(0),
        reading({ "101": [10, 100], "202": [5, 50] })
      )
    ).toEqual({ status: "baseline" });

    const first = await takeStatementSnapshot(
      db,
      at(1),
      reading({ "101": [30, 400], "202": [6, 150], "303": [2, 20] })
    );
    expect(first).toMatchObject({
      status: "measured",
      statements: 3,
      totalExecMs: 420,
    });
    expect(await storedDeltas()).toEqual({
      "101": [20, 300],
      "202": [1, 100],
      "303": [2, 20],
    });

    // A second interval: only what ran since the first.
    await takeStatementSnapshot(
      db,
      at(2),
      reading({ "101": [40, 500], "202": [6, 150], "303": [2, 20] })
    );

    const report = await readPerfReport(
      db,
      { since: at(1), until: at(2) },
      async (_db, ids) =>
        new Map(ids.filter((id) => id === "101").map((id) => [id, "SELECT $1"]))
    );
    expect(report.statements.status).toBe("measured");
    expect(report.statements.measuredIntervals).toBe(1);
    expect(report.statements.totalExecMs).toBe(100);
    expect(report.statements.totalCalls).toBe(10);
    expect(report.statements.previous).toEqual({
      totalExecMs: 420,
      totalCalls: 23,
    });
    expect(report.statements.top).toEqual([
      {
        queryid: "101",
        calls: 10,
        execMs: 100,
        meanMs: 10,
        share: 1,
        previousCalls: 20,
        previousExecMs: 300,
        query: "SELECT $1",
      },
    ]);

    // The first interval alone: shares of EVERY statement's time.
    const earlier = await readPerfReport(
      db,
      { since: at(0), until: at(1) },
      async () => new Map()
    );
    expect(earlier.statements.top.map((s) => [s.queryid, s.share])).toEqual([
      ["101", 300 / 420],
      ["202", 100 / 420],
      ["303", 20 / 420],
    ]);
    expect(earlier.statements.top[0]!.query).toBeNull();
  });

  it("a counter that went down restarted: it counts from zero, never negative", async () => {
    await takeStatementSnapshot(
      db,
      at(0),
      reading({ "1": [100, 1000], "2": [50, 500] })
    );
    const out = await takeStatementSnapshot(
      db,
      at(1),
      reading({ "1": [3, 30], "2": [60, 600] })
    );
    expect(out).toMatchObject({ status: "measured", totalExecMs: 130 });
    expect(await storedDeltas()).toEqual({ "1": [3, 30], "2": [10, 100] });
    const { rows } = await pg.query<{ reset_statements: number }>(
      `SELECT reset_statements FROM perf_intervals`
    );
    expect(rows[0]!.reset_statements).toBe(1);
  });

  it("a changed stats_reset restarts every counter, even one that grew past its old value", async () => {
    await takeStatementSnapshot(db, at(0), reading({ "1": [100, 1000] }, 1));
    await takeStatementSnapshot(db, at(1), reading({ "1": [120, 1200] }, 2));
    expect(await storedDeltas()).toEqual({ "1": [120, 1200] });
  });

  it("an interval keeps the top 200 by time; its totals count every statement", async () => {
    const before: PerfStatementCounters = {};
    const after: PerfStatementCounters = {};
    for (let i = 1; i <= 250; i++) {
      before[String(i)] = [0, 0];
      after[String(i)] = [1, i];
    }
    const pure = diffStatementCounters(
      { statsResetMs: 1, counters: before },
      { statsResetMs: 1, counters: after }
    );
    expect(pure.top).toHaveLength(PERF_TOP_KEPT);
    expect(pure.statements).toBe(250);

    await takeStatementSnapshot(db, at(0), reading(before));
    await takeStatementSnapshot(db, at(1), reading(after));
    const kept = await storedDeltas();
    expect(Object.keys(kept)).toHaveLength(200);
    // The 200 largest: 51..250; 1..50 dropped.
    expect(kept["51"]).toEqual([1, 51]);
    expect(kept["50"]).toBeUndefined();
    const { rows } = await pg.query<{
      total_exec_ms: number;
      total_calls: string;
    }>(`SELECT total_exec_ms, total_calls::text FROM perf_intervals`);
    expect(rows[0]!.total_exec_ms).toBe((250 * 251) / 2);
    expect(Number(rows[0]!.total_calls)).toBe(250);
  });

  it("a missing pg_stat_statements is stored as unavailable with its reason, and read as such, never zero", async () => {
    // Empty pod: nothing measured yet, said so.
    const empty = await readPerfReport(db, { since: at(0), until: at(1) });
    expect(empty.statements.status).toBe("not_measured_yet");
    expect(empty.statements.totalExecMs).toBeNull();

    // PGlite has no pg_stat_statements: the REAL reader fails.
    const out = await takeStatementSnapshot(db, at(1));
    expect(out.status).toBe("unavailable");
    expect(out.status === "unavailable" && out.reason).toMatch(
      /pg_stat_statements/
    );
    const { rows } = await pg.query(`SELECT 1 FROM perf_statement_baseline`);
    expect(rows).toHaveLength(0);

    const report = await readPerfReport(db, { since: at(0), until: at(1) });
    expect(report.statements.status).toBe("unavailable");
    expect(report.statements.reason).toMatch(/pg_stat_statements/);
    expect(report.statements.unavailableIntervals).toBe(1);
    expect(report.statements.totalExecMs).toBeNull();
    expect(report.statements.totalCalls).toBeNull();
    expect(report.statements.top).toEqual([]);
  });
});

describe("0563 tool timings", () => {
  it("sums per tool and bucket in memory, and a second flush adds", async () => {
    const counter = new PerfToolCounter();
    const t = at(0).getTime() + 1000;
    counter.record("synap_ask", 120, false, t);
    counter.record("synap_ask", 80, true, t);
    counter.record("synap_find", 10, false, t);
    const rows = counter.drain();
    expect(counter.size).toBe(0);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.tool === "synap_ask")).toMatchObject({
      bucketStart: at(0),
      calls: 2,
      failures: 1,
      totalMs: 200,
      maxMs: 120,
    });

    await flushPerfTools(rows, db);
    counter.record("synap_ask", 300, false, t);
    await flushPerfTools(counter.drain(), db);

    const report = await readPerfReport(db, { since: at(0), until: at(1) });
    expect(report.tools.totalCalls).toBe(4);
    expect(report.tools.totalMs).toBe(510);
    expect(report.tools.top[0]).toEqual({
      tool: "synap_ask",
      calls: 3,
      failures: 1,
      totalMs: 500,
      meanMs: 500 / 3,
      maxMs: 300,
      previousCalls: 0,
      previousTotalMs: 0,
    });
  });

  it("past its cap a new tuple is dropped and counted; an existing one still counts", () => {
    const counter = new PerfToolCounter(1);
    counter.record("a", 1, false, 0);
    counter.record("b", 1, false, 0);
    counter.record("a", 1, false, 0);
    expect(counter.dropped).toBe(1);
    expect(counter.drain()).toEqual([
      expect.objectContaining({ tool: "a", calls: 2 }),
    ]);
  });
});

describe("0563 retention", () => {
  it("deletes intervals (with their statements) and tool buckets past 30 days, keeps the rest", async () => {
    const now = new Date("2026-12-22T12:00:00Z");
    const days = (n: number) =>
      new Date(now.getTime() - n * 86_400_000).toISOString();
    await pg.query(
      `INSERT INTO perf_intervals (id, started_at, ended_at, status, total_exec_ms, total_calls)
       VALUES ('00000000-0000-4000-8000-000000000001', $1, $1, 'measured', 1, 1),
              ('00000000-0000-4000-8000-000000000002', $2, $2, 'measured', 1, 1)`,
      [days(31), days(29)]
    );
    await pg.query(
      `INSERT INTO perf_interval_statements (interval_id, queryid, calls, exec_ms)
       VALUES ('00000000-0000-4000-8000-000000000001', '1', 1, 1),
              ('00000000-0000-4000-8000-000000000002', '1', 1, 1)`
    );
    await pg.query(
      `INSERT INTO perf_tool_buckets (bucket_start, tool, calls) VALUES ($1, 'old', 1), ($2, 'new', 1)`,
      [days(31), days(29)]
    );

    expect(await deleteExpiredPerf(db, 30, now)).toEqual({
      intervals: 1,
      toolBuckets: 1,
    });

    const left = await pg.query<{ interval_id: string }>(
      `SELECT interval_id FROM perf_interval_statements`
    );
    expect(left.rows.map((r) => r.interval_id)).toEqual([
      "00000000-0000-4000-8000-000000000002",
    ]);
    const tools = await pg.query<{ tool: string }>(
      `SELECT tool FROM perf_tool_buckets`
    );
    expect(tools.rows.map((r) => r.tool)).toEqual(["new"]);
    expect(await deleteExpiredPerf(db, 30, now)).toEqual({
      intervals: 0,
      toolBuckets: 0,
    });
  });
});

describe("0563 schema", () => {
  it("the baseline and the boot coherence list carry every table", () => {
    for (const table of [
      "perf_statement_baseline",
      "perf_intervals",
      "perf_interval_statements",
      "perf_tool_buckets",
    ]) {
      expect(BASELINE).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
      expect(
        REQUIRED_COLUMNS.filter((c) => c.table === table).map((c) => c.addedBy)
      ).toEqual([FILE]);
    }
  });
});
