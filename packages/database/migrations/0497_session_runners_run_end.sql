-- 0497 — a worker's run is recorded on its runner row from start to end
-- (wave "agent wake path", plan 822c8843, decision 99fec634): the exit code and
-- the verdict of its end, and which program launched it.
--
-- The worker names the session on the run's MCP config (`X-Synap-Session`), so
-- the run's first call creates its row even when it only reads and posts; its
-- poll keeps the row alive (`X-Synap-Running`); its settle call ends it with
-- `X-Synap-Runner-State: ended` plus:
--
--   exit_code    `X-Synap-Run-Exit`: the integer exit code, or the signal name
--                (`SIGTERM`), so text; NULL = not ended, or its client names none
--   verdict      `X-Synap-Run-Verdict`: done | blocked | failed (`RUN_VERDICTS`,
--                @synap-core/types/units); NULL = none said
--   launched_by  the program half of `X-Synap-Runner`: worker | waker | bridge
--                (`RUN_LAUNCHERS`); NULL = unknown
--
-- Text, so a new word needs no migration. Telemetry like state: no governance,
-- no NOTIFY (no trigger here, and focus_sessions is never written).
--
-- Fresh installs get all of this from 0000_baseline_schema.sql.

ALTER TABLE "session_runners" ADD COLUMN IF NOT EXISTS "exit_code" text;
ALTER TABLE "session_runners" ADD COLUMN IF NOT EXISTS "verdict" text;
ALTER TABLE "session_runners" ADD COLUMN IF NOT EXISTS "launched_by" text;
