-- 0538: WHO replaced a run (plan 50e1ee8e W2 "child acts"). The run fence
-- (0510) says what replaced a worker's run in `fenced_by`: a newer run's
-- process key, or a cause (`handoff`, `closed`, and now `stop`, `takeover`,
-- `reassign`: a person stopped it, took the session over, or handed it to
-- another agent). It never said who. Two columns say it, as the owner/actor
-- pair says it elsewhere:
--
--   fenced_by_user_id    the person the act was for: who acted, or who
--                        approved the agent's proposal to act
--   fenced_by_agent_id   the agent that acted or proposed the act; NULL when
--                        the person acted directly
--
-- Both NULL: a fence written before 0538, or one a newer run's claim wrote
-- (that one names its process in `fenced_by`). Text, like `user_id` and
-- `agent_user_id` on this table. Telemetry like the rest of the row: no
-- governance, no trigger.
--
-- Fresh installs get these from 0000_baseline_schema.sql.

ALTER TABLE "session_runners" ADD COLUMN IF NOT EXISTS "fenced_by_user_id" text;
ALTER TABLE "session_runners" ADD COLUMN IF NOT EXISTS "fenced_by_agent_id" text;
