-- Migration: 0527_entities_repeat_series_idx.sql
--
-- Recurring items, the founder's late-item rule (14 Dec 2026, ask
-- `repeat-late-items`: keep the late one, make one more; at most 2 open per
-- series). The past-due path counts a series' open items under a
-- transaction-scoped advisory lock before it inserts (`createNextOccurrence`,
-- `countOpenInSeries`). This index serves that count: every next item carries
-- `system_data.repeat.seriesId` (the series' first item, read by primary key).
--
-- Partial: only stamped rows, not deleted. Plain CREATE INDEX (the runner
-- wraps each migration in a transaction). Idempotent.

CREATE INDEX IF NOT EXISTS "entities_repeat_series_idx"
  ON "entities" (("system_data" #>> '{repeat,seriesId}'))
  WHERE "deleted_at" IS NULL AND ("system_data" #>> '{repeat,seriesId}') IS NOT NULL;
