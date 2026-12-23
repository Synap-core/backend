-- 0570 — perf report: the pod measures its own Postgres statements and MCP
-- tool timings, so an agent can read what costs without SSH.
--
-- On 22 Dec 2026 the live pod's Postgres ran at 4/4 cores. Finding the causes
-- took root SSH: two `pg_stat_statements(false)` snapshots 120 s apart, diffed
-- by queryid, and the MCP tool timings grepped from stdout. The "Optimization
-- sweep" playbook, run by pod agents with no SSH, stalled at its first stage
-- in 12 of 13 runs. These tables hold the same measurement, taken by the pod.
--
-- perf_statement_baseline: ONE row (id 'statements'; a text key, so the
--   PGlite fixtures that give every primary key a uuid default can build it),
--   the raw cumulative counters of every
--   pg_stat_statements entry of the pod's database at the last snapshot
--   (jsonb `{"queryid|userid|dbid|toplevel": [calls, exec_ms, plan_ms]}`, up
--   to pg_stat_statements.max entries), so the next snapshot diffs each entry
--   against it, after a restart too. Replaced every snapshot.
-- perf_intervals: one row per snapshot interval: its span, the execution
--   and planning time and calls of EVERY statement in it, or `unavailable`
--   with the reason when pg_stat_statements could not be read (never zeros).
-- perf_interval_statements: the interval's top statements by time (200),
--   per queryid, as deltas summed over its entries. queryid is int8 in
--   Postgres; kept as text because a JS number cannot hold it.
-- perf_tool_buckets: MCP tool calls per 10 minutes and tool, summed in each
--   API process and upserted additively (`calls + excluded.calls`), so
--   processes add up.
--
-- Telemetry, like api_usage_buckets: no user column, read only by pod admins
-- (capability `perf.report`). Kept 30 days by the daily `perf-retention` job.
-- Additive; the previous release neither reads nor writes these tables.

CREATE TABLE IF NOT EXISTS "perf_statement_baseline" (
  "id"          text        PRIMARY KEY DEFAULT 'statements' CHECK ("id" = 'statements'),
  "taken_at"    timestamptz NOT NULL,
  "stats_reset" timestamptz,
  "counters"    jsonb       NOT NULL
);

CREATE TABLE IF NOT EXISTS "perf_intervals" (
  "id"               uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
  "started_at"       timestamptz      NOT NULL,
  "ended_at"         timestamptz      NOT NULL,
  "status"           text             NOT NULL CHECK ("status" IN ('measured', 'unavailable')),
  "reason"           text,
  "total_exec_ms"    double precision,
  "total_plan_ms"    double precision,
  "total_calls"      bigint,
  "statements"       integer,
  "reset_statements" integer
);

CREATE INDEX IF NOT EXISTS "perf_intervals_ended_at_idx"
  ON "perf_intervals" ("ended_at");

CREATE TABLE IF NOT EXISTS "perf_interval_statements" (
  "interval_id" uuid             NOT NULL REFERENCES "perf_intervals"("id") ON DELETE CASCADE,
  "queryid"     text             NOT NULL,
  "calls"       bigint           NOT NULL,
  "exec_ms"     double precision NOT NULL,
  "plan_ms"     double precision NOT NULL DEFAULT 0,
  CONSTRAINT "perf_interval_statements_pk" PRIMARY KEY ("interval_id", "queryid")
);

CREATE TABLE IF NOT EXISTS "perf_tool_buckets" (
  "bucket_start" timestamptz NOT NULL,
  "tool"         text        NOT NULL,
  "calls"        integer     NOT NULL DEFAULT 0,
  "failures"     integer     NOT NULL DEFAULT 0,
  "total_ms"     bigint      NOT NULL DEFAULT 0,
  "max_ms"       integer     NOT NULL DEFAULT 0,
  CONSTRAINT "perf_tool_buckets_pk" PRIMARY KEY ("bucket_start", "tool")
);
