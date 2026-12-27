/**
 * REAL-POSTGRES (PGlite) proof for the perf report (0570): the statement
 * snapshot, the tool timings, the retention and the read.
 *
 * The tables are built by the REAL migration (applied twice: idempotent).
 * PGlite has no pg_stat_statements, which is exactly the missing-extension
 * case; the measured cases hand the snapshot a reading, the shape
 * `readStatementCounters` returns (one key per pg_stat_statements entry).
 *
 * Each row rules out a wrong outcome:
 *   - two snapshots give the interval's deltas, and the read the right
 *     totals, shares, means and previous-window values (not cumulative
 *     counters, not shares of the kept top only), planning time included;
 *   - a counter that went down, or a changed stats_reset, counts from zero
 *     (never a negative delta);
 *   - one entry of a queryid evicted while another keeps counting adds no
 *     spike (diffed per entry, THEN summed per queryid);
 *   - a run whose `now` is older than the baseline is skipped, never a diff
 *     of an older reading against a newer baseline;
 *   - an interval that swallowed a stopped job is exposed in `covered`;
 *   - an interval keeps the top 200 by time while its totals count every
 *     statement;
 *   - the counters and texts reads are bounded to the pod's database, and a
 *     utility statement's text (literals kept verbatim) is never shown;
 *   - retention deletes only intervals and buckets past 30 days;
 *   - tool calls sum per tool and bucket, and a second flush adds;
 *   - a missing extension is stored and read as `unavailable` with its
 *     reason, never as zero.
 * Not covered: the reads against a real pg_stat_statements (PGlite has
 * none); their SQL is checked as text.
 */
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import { REQUIRED_COLUMNS } from "./schema-coherence.js";
import {
  deleteExpiredPerf,
  diffStatementCounters,
  flushPerfTools,
  perfEntryKey,
  PERF_INTERVAL_MS,
  PERF_TOP_KEPT,
  PerfToolCounter,
  readPerfReport,
  shownQueryText,
  statementCountersSql,
  statementTextsSql,
  takeStatementSnapshot,
  UTILITY_STATEMENT_NOTE,
  type PerfDb,
  type StatementReading,
} from "./perf-report.js";
import type { PerfStatementCounters } from "../schema/perf-report.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (f: string) =>
  readFileSync(resolve(HERE, `../../migrations/${f}`), "utf8");
const FILE = "0570_perf_report.sql";
const MIGRATION = read(FILE);
const BASELINE = read("0000_baseline_schema.sql");
const M0589 = read("0589_perf_intervals_lifetime_totals.sql");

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

/** One entry per queryid (user 10, database 16384, top level). */
const entries = (
  perQuery: Record<string, [number, number, number?]>
): PerfStatementCounters =>
  Object.fromEntries(
    Object.entries(perQuery).map(([q, [calls, exec, plan]]) => [
      perfEntryKey(q, "10", "16384", true),
      [calls, exec, plan ?? 0],
    ])
  );

const reading =
  (counters: PerfStatementCounters, statsResetMs: number | null = 1) =>
  async (): Promise<StatementReading> => ({ statsResetMs, counters });

async function storedDeltas(): Promise<
  Record<string, [number, number, number]>
> {
  const { rows } = await pg.query<{
    queryid: string;
    calls: string;
    exec_ms: number;
    plan_ms: number;
  }>(
    `SELECT queryid, calls::text, exec_ms, plan_ms FROM perf_interval_statements`
  );
  return Object.fromEntries(
    rows.map((r) => [r.queryid, [Number(r.calls), r.exec_ms, r.plan_ms]])
  );
}

describe("0570 statement snapshots", () => {
  it("two snapshots give the interval's deltas; the read gives totals, shares and the previous window", async () => {
    expect(
      await takeStatementSnapshot(
        db,
        at(0),
        reading(entries({ "101": [10, 100, 5], "202": [5, 50] }))
      )
    ).toEqual({ status: "baseline" });

    const first = await takeStatementSnapshot(
      db,
      at(1),
      reading(
        entries({ "101": [30, 400, 15], "202": [6, 150], "303": [2, 20] })
      )
    );
    expect(first).toMatchObject({
      status: "measured",
      statements: 3,
      totalExecMs: 420,
    });
    expect(await storedDeltas()).toEqual({
      "101": [20, 300, 10],
      "202": [1, 100, 0],
      "303": [2, 20, 0],
    });

    // A second interval: only what ran since the first.
    await takeStatementSnapshot(
      db,
      at(2),
      reading(
        entries({ "101": [40, 500, 15], "202": [6, 150], "303": [2, 20] })
      )
    );

    const report = await readPerfReport(
      db,
      { since: at(1), until: at(2) },
      async (_db, ids) =>
        new Map(
          ids
            .filter((id) => id === "101")
            .map((id) => [id, "SELECT * FROM t WHERE id = $1"])
        )
    );
    expect(report.statements.status).toBe("measured");
    expect(report.statements.measuredIntervals).toBe(1);
    expect(report.statements.totalExecMs).toBe(100);
    expect(report.statements.totalPlanMs).toBe(0);
    expect(report.statements.totalCalls).toBe(10);
    expect(report.statements.previous).toEqual({
      totalExecMs: 420,
      totalPlanMs: 10,
      totalCalls: 23,
      measuredIntervals: 1,
      unavailableIntervals: 0,
    });
    expect(report.statements.top).toEqual([
      {
        queryid: "101",
        calls: 10,
        execMs: 100,
        planMs: 0,
        timeMs: 100,
        meanMs: 10,
        share: 1,
        previousCalls: 20,
        previousTimeMs: 310,
        query: "SELECT * FROM t WHERE id = $1",
        queryNote: null,
      },
    ]);

    // The first interval alone: shares of EVERY statement's time, planning in.
    const earlier = await readPerfReport(
      db,
      { since: at(0), until: at(1) },
      async () => new Map()
    );
    expect(earlier.statements.top.map((s) => [s.queryid, s.share])).toEqual([
      ["101", 310 / 430],
      ["202", 100 / 430],
      ["303", 20 / 430],
    ]);
    expect(earlier.statements.top[0]!.query).toBeNull();
    expect(earlier.statements.covered).toMatchObject({
      longestIntervalMs: PERF_INTERVAL_MS,
      longIntervals: 0,
    });
  });

  it("a counter that went down restarted: it counts from zero, never negative", async () => {
    await takeStatementSnapshot(
      db,
      at(0),
      reading(entries({ "1": [100, 1000], "2": [50, 500] }))
    );
    const out = await takeStatementSnapshot(
      db,
      at(1),
      reading(entries({ "1": [3, 30], "2": [60, 600] }))
    );
    expect(out).toMatchObject({ status: "measured", totalExecMs: 130 });
    expect(await storedDeltas()).toEqual({
      "1": [3, 30, 0],
      "2": [10, 100, 0],
    });
    const { rows } = await pg.query<{ reset_statements: number }>(
      `SELECT reset_statements FROM perf_intervals`
    );
    expect(rows[0]!.reset_statements).toBe(1);
  });

  it("a changed stats_reset restarts every counter, even one that grew past its old value", async () => {
    await takeStatementSnapshot(
      db,
      at(0),
      reading(entries({ "1": [100, 1000] }), 1)
    );
    await takeStatementSnapshot(
      db,
      at(1),
      reading(entries({ "1": [120, 1200] }), 2)
    );
    expect(await storedDeltas()).toEqual({ "1": [120, 1200, 0] });
  });

  it("an unchanged stats_reset with microseconds is not a reset after the round trip", async () => {
    const resetMs = 1765069260023.779;
    await takeStatementSnapshot(
      db,
      at(0),
      reading(entries({ "1": [100, 1000] }), resetMs)
    );
    await takeStatementSnapshot(
      db,
      at(1),
      reading(entries({ "1": [120, 1200] }), resetMs)
    );
    expect(await storedDeltas()).toEqual({ "1": [20, 200, 0] });
  });

  it("one entry of a queryid evicted while another keeps counting adds no spike", async () => {
    // Queryid 9 runs as two users; the big entry (user 10) is evicted.
    const big = perfEntryKey("9", "10", "16384", true);
    const small = perfEntryKey("9", "20", "16384", true);
    await takeStatementSnapshot(
      db,
      at(0),
      reading({ [big]: [1000, 90_000, 0], [small]: [10, 100, 0] })
    );
    await takeStatementSnapshot(db, at(1), reading({ [small]: [12, 120, 0] }));
    // Only what the surviving entry ran: 2 calls, 20 ms. Summed per queryid
    // first, 1010 → 12 would read as a restart and count 12 calls, 120 ms.
    expect(await storedDeltas()).toEqual({ "9": [2, 20, 0] });
    const { rows } = await pg.query<{
      total_exec_ms: number;
      reset_statements: number;
    }>(`SELECT total_exec_ms, reset_statements FROM perf_intervals`);
    expect(rows[0]).toEqual({ total_exec_ms: 20, reset_statements: 0 });
  });

  it("a run older than the baseline is skipped: no diff of an older reading against a newer baseline", async () => {
    await takeStatementSnapshot(db, at(0), reading(entries({ "1": [1, 1] })));
    await takeStatementSnapshot(db, at(2), reading(entries({ "1": [9, 9] })));
    // The run due at(1) finishes last, with an older reading.
    expect(
      await takeStatementSnapshot(db, at(1), reading(entries({ "1": [5, 5] })))
    ).toEqual({ status: "skipped" });
    const { rows } = await pg.query(`SELECT 1 FROM perf_intervals`);
    expect(rows).toHaveLength(1);
    expect(await storedDeltas()).toEqual({ "1": [8, 8, 0] });
  });

  it("an interval that swallowed a stopped job is exposed in covered", async () => {
    await takeStatementSnapshot(db, at(0), reading(entries({ "1": [1, 1] })));
    await takeStatementSnapshot(db, at(1), reading(entries({ "1": [2, 2] })));
    // The job stopped for 40 minutes.
    await takeStatementSnapshot(db, at(6), reading(entries({ "1": [3, 3] })));
    const report = await readPerfReport(
      db,
      { since: at(0), until: at(6) },
      async () => new Map()
    );
    expect(report.statements.covered).toEqual({
      from: at(0).toISOString(),
      to: at(6).toISOString(),
      longestIntervalMs: 5 * PERF_INTERVAL_MS,
      longIntervals: 1,
    });
  });

  it("an interval keeps the top 200 by time; its totals count every statement", async () => {
    const before: Record<string, [number, number]> = {};
    const after: Record<string, [number, number]> = {};
    for (let i = 1; i <= 250; i++) {
      before[String(i)] = [0, 0];
      after[String(i)] = [1, i];
    }
    const pure = diffStatementCounters(
      { statsResetMs: 1, counters: entries(before) },
      { statsResetMs: 1, counters: entries(after) }
    );
    expect(pure.top).toHaveLength(PERF_TOP_KEPT);
    expect(pure.statements).toBe(250);

    await takeStatementSnapshot(db, at(0), reading(entries(before)));
    await takeStatementSnapshot(db, at(1), reading(entries(after)));
    const kept = await storedDeltas();
    expect(Object.keys(kept)).toHaveLength(200);
    // The 200 largest: 51..250; 1..50 dropped.
    expect(kept["51"]).toEqual([1, 51, 0]);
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

describe("0589 intervals that hold lifetime totals", () => {
  it("are left out of totals and top statements, counted with a reason, and nothing is deleted", async () => {
    const interval = async (
      n: number,
      execMs: number,
      resetStatements: number
    ) => {
      const { rows } = await pg.query<{ id: string }>(
        `INSERT INTO perf_intervals (started_at, ended_at, status, total_exec_ms, total_plan_ms, total_calls, statements, reset_statements)
         VALUES ($1, $2, 'measured', $3, 0, 1, 100, $4) RETURNING id`,
        [at(n - 1), at(n), execMs, resetStatements]
      );
      await pg.query(
        `INSERT INTO perf_interval_statements (interval_id, queryid, calls, exec_ms, plan_ms) VALUES ($1, '7', 1, $2, 0)`,
        [rows[0]!.id, execMs]
      );
    };
    // A faulty run: two touching intervals, the second exactly at the mark.
    await interval(1, 9_000_000, 99);
    await interval(2, 8_000_000, 80);
    await interval(3, 100, 6); // the most a good one restarted
    // A lone reset (a real one): everything restarts, once. It stays.
    await interval(5, 50, 100);
    // Just under the mark, touching each other: they stay.
    await interval(7, 30, 79);
    await interval(8, 20, 79);

    await pg.exec(M0589);
    await pg.exec(M0589);

    const report = await readPerfReport(
      db,
      { since: at(0), until: at(3) },
      async () => new Map()
    );
    expect(report.statements.totalExecMs).toBe(100);
    expect(report.statements.top.map((s) => s.execMs)).toEqual([100]);
    expect(report.statements.measuredIntervals).toBe(1);
    expect(report.statements.unavailableIntervals).toBe(2);
    expect(report.statements.reason).toMatch(/lifetime totals/);

    const next = await readPerfReport(
      db,
      { since: at(3), until: at(6) },
      async () => new Map()
    );
    expect(next.statements.totalExecMs).toBe(50);
    expect(next.statements.previous.measuredIntervals).toBe(1);
    expect(next.statements.previous.unavailableIntervals).toBe(2);

    const under = await readPerfReport(
      db,
      { since: at(6), until: at(8) },
      async () => new Map()
    );
    expect(under.statements.totalExecMs).toBe(50);
    const { rows } = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM perf_interval_statements`
    );
    expect(rows[0]!.n).toBe(6);
  });
});

describe("0570 what the reads may see", () => {
  const text = (q: ReturnType<typeof statementCountersSql>) =>
    new PgDialect().sqlToQuery(q).sql;
  const POD_DB =
    "dbid = (SELECT oid FROM pg_database WHERE datname = current_database())";

  it("the counters and the texts read the pod's database only", () => {
    expect(text(statementCountersSql())).toContain(POD_DB);
    expect(text(statementTextsSql(["1", "2"]))).toContain(POD_DB);
    // Per entry: the key carries user, database and nesting.
    expect(text(statementCountersSql())).toMatch(/userid.*dbid.*toplevel/s);
  });

  it("shows a plain query's normalized text, never a utility statement's", () => {
    for (const q of [
      "SELECT * FROM entities WHERE id = $1",
      "  -- a note\n/* x */ (select 1)",
      "WITH a AS (SELECT 1) INSERT INTO t SELECT * FROM a",
      "update t set a = $1",
    ])
      expect(shownQueryText(q), q).toEqual({ query: q, queryNote: null });
    for (const q of [
      "ALTER ROLE synap PASSWORD 'hunter2'",
      "SET search_path = 'secret'",
      "CREATE INDEX x ON t (a)",
      "/* SELECT */ COPY t FROM '/etc/passwd'",
    ])
      expect(shownQueryText(q), q).toEqual({
        query: null,
        queryNote: UTILITY_STATEMENT_NOTE,
      });
    expect(shownQueryText(undefined).query).toBeNull();
  });

  it("the report applies the filter to what the text read returns", async () => {
    await takeStatementSnapshot(
      db,
      at(0),
      reading(entries({ "1": [0, 0], "2": [0, 0] }))
    );
    await takeStatementSnapshot(
      db,
      at(1),
      reading(entries({ "1": [1, 10], "2": [1, 5] }))
    );
    const report = await readPerfReport(
      db,
      { since: at(0), until: at(1) },
      async () =>
        new Map([
          ["1", "ALTER ROLE synap PASSWORD 'hunter2'"],
          ["2", "SELECT $1"],
        ])
    );
    expect(
      report.statements.top.map((s) => [s.queryid, s.query, s.queryNote])
    ).toEqual([
      ["1", null, UTILITY_STATEMENT_NOTE],
      ["2", "SELECT $1", null],
    ]);
  });
});

describe("0570 tool timings", () => {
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

describe("0570 retention", () => {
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

describe("0570 schema", () => {
  it("the baseline and the boot coherence list carry every table", () => {
    for (const table of [
      "perf_statement_baseline",
      "perf_intervals",
      "perf_interval_statements",
      "perf_tool_buckets",
    ]) {
      expect(BASELINE).toContain(`TABLE IF NOT EXISTS "${table}"`);
      expect(
        REQUIRED_COLUMNS.filter((c) => c.table === table).map((c) => c.addedBy)
      ).toEqual([FILE]);
    }
    expect(BASELINE).toContain(`"total_plan_ms"`);
    expect(BASELINE).toContain(`"plan_ms"`);
  });
});
