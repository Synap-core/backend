-- 0557 — why a worker's run CANNOT run, as a code of the one cannot-run
-- vocabulary (`CANNOT_RUN_REASONS`, `@synap-core/types/vocabulary`), beside
-- 0537's free-text `verdict_reason`.
--
--   reason_code  a HELD code only (a person or an operator lifts it), never a
--                transient one. Written by the run's end report when its
--                reason starts with a held code (`X-Synap-Run-Reason:
--                "<CODE>: <message>"`), and by the pod itself when it refuses
--                a live claimed run its GitHub pass with a held code (the
--                cpCode's entry when the Control Plane gave one); cleared when
--                the run's next pass is handed out or refused for a transient
--                reason, and when a runner that ended comes back.
--                NULL = no held reason known.
--
-- Telemetry like the verdict: no governance, no NOTIFY.
--
-- Fresh installs get this from 0000_baseline_schema.sql.

ALTER TABLE "session_runners" ADD COLUMN IF NOT EXISTS "reason_code" text;
