-- 0476 — Pod health: one stored reading per metric per tick
-- (plan 8e355eba, wave W1; founder decision 565e991e: a mark per section,
-- never a single score).
--
-- `health_snapshots`: ONE row per reading of a registered health metric
-- (`packages/api/src/services/health/metrics/registry.ts`, the one registry).
-- The health tick (`services/health/tick.ts`, cron `health-metrics-tick`,
-- every 15 min) writes the due metrics' readings here; `diagnose` types
-- `work` and `reactions` read the newest reading of each metric and its
-- trend (the last reading of each UTC day). No surface computes a KPI on its
-- own: it reads these rows.
--
-- `value` NULL = could not be measured (no population, or the read failed:
-- `detail.error` then says why), never 0. `mark` is the metric's own mark
-- (`neutral` = shown, never judged). `detail` keeps what a reader shows
-- beside the number: breakdown, sample, error, label, unit, windowDays.
--
-- Every read is bounded by a constant lower bound on `at` and served by
-- `(metric_key, at DESC)`; the tick prunes rows older than 400 days.
--
-- Numbered 0476: open PRs #1570 and #1577 both hold a 0474, so the next
-- free numbers were left to them.
--
-- Re-runnable: IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS "health_snapshots" (
  "id"          uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
  "metric_key"  text             NOT NULL,
  "section"     text             NOT NULL,
  "value"       double precision,
  "numerator"   bigint,
  "denominator" bigint,
  "exact"       boolean          NOT NULL DEFAULT true,
  "mark"        text             NOT NULL,
  "reason"      text             NOT NULL,
  "detail"      jsonb            NOT NULL DEFAULT '{}',
  "at"          timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "health_snapshots_mark_check"
    CHECK ("mark" IN ('ok', 'attention', 'degraded', 'neutral'))
);

CREATE INDEX IF NOT EXISTS "health_snapshots_key_at_idx"
  ON "health_snapshots" ("metric_key", "at" DESC);
CREATE INDEX IF NOT EXISTS "health_snapshots_at_idx"
  ON "health_snapshots" ("at");
