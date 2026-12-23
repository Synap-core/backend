-- 0571_session_evaluations_criterion
--
-- A grade keeps WHAT it graded: the criterion's statement and check as the
-- session carried them at that moment. A criterion can be edited after its
-- grade, so without this an old pass of an easier check counted for the new
-- one, on the session and on its goal.
--
-- Additive, nullable, no backfill: a row made before reads as the criterion
-- its session carries today, as it did. A rollback onto the previous release
-- ignores the column.

ALTER TABLE "session_evaluations" ADD COLUMN IF NOT EXISTS "criterion" jsonb;
