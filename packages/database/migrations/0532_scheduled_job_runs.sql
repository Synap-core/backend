-- Migration: 0532_scheduled_job_runs.sql
--
-- The run ledger of the pod's scheduled pg-boss jobs (findings e59b8323,
-- b5cac3b8 follow-up; backend#1976 made the TimescaleDB jobs a card). ONE row
-- per scheduled queue, written best-effort by the one `boss.work` wrapper
-- (`@synap/jobs` work-policy.ts) after each run's own outcome, and read by
-- the pod health tick to file a card for a job that keeps failing.
--
-- Why not pg-boss's own tables: `pgboss.job` has no index on `completed_on`
-- (pg-boss 10.4.2 indexes only the created/retry/active states), so "did this
-- schedule succeed lately" seq-scans every queue partition: 773 ms on the
-- live pod (15 Dec 2026, ~400k rows, 67 schedules). That schema is the
-- library's to manage, not ours to index.
--
--   queue                  the pg-boss queue (= its schedule's name)
--   last_success_at        the newest run that completed
--   last_failure_at        the newest run that threw
--   consecutive_failures   runs that threw since the last success
--   last_error             the newest failure's message (clipped)
--   updated_at             the newest write
--
-- Idempotent.

CREATE TABLE IF NOT EXISTS "scheduled_job_runs" (
  "queue" text PRIMARY KEY,
  "last_success_at" timestamptz,
  "last_failure_at" timestamptz,
  "consecutive_failures" integer NOT NULL DEFAULT 0,
  "last_error" text,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
