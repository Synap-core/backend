-- 0510 — the run fence (plan d8d386c6 item 1, decision proposal 46730960): a
-- worker's run that was REPLACED can no longer write to its session.
--
-- A run is its process row(s) on `session_runners` (`X-Synap-Process`, one value
-- per launch). Three columns say whether it still holds the session:
--
--   run_epoch   which run of the session it is (1, 2, ...): written by the claim
--               (`POST /api/hub/focus-sessions/:id/run-claim`, the worker calls it
--               before it launches) or, for an older CLI, by the run's first call
--               naming its session (`X-Synap-Session`, the lazy claim). NULL = not
--               a worker's run (the bridge, an interactive conversation): never
--               fenced.
--   fenced_at   when it was replaced; NULL = it still holds the session.
--   fenced_by   what replaced it: the process key of the newer run, `handoff`
--               (its agent was taken off the session) or `closed` (the session
--               ended).
--
-- A fenced run's writes are refused (409 RUN_SUPERSEDED), its reads are not; it
-- is never live (`runnerLiveSql`). Telemetry like the rest of the row: no
-- governance, no NOTIFY (no trigger here, and focus_sessions is never written).
--
-- The index on process_key serves the two reads keyed by a worker's processes:
-- its poll's heartbeat (`X-Synap-Running`) and the fenced ones the poll's reply
-- names (`X-Synap-Fenced`).
--
-- Fresh installs get all of this from 0000_baseline_schema.sql.

ALTER TABLE "session_runners" ADD COLUMN IF NOT EXISTS "run_epoch" integer;
ALTER TABLE "session_runners" ADD COLUMN IF NOT EXISTS "fenced_at" timestamptz;
ALTER TABLE "session_runners" ADD COLUMN IF NOT EXISTS "fenced_by" text;

CREATE INDEX IF NOT EXISTS "idx_session_runners_process"
  ON "session_runners" ("process_key");
