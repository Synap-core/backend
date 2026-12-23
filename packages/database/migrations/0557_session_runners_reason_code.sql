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
--                reason, when a runner that ended comes back, and when the
--                person uses the code's door (allowing agents to push clears
--                every code whose door is the GitHub push grant).
--                NULL = no held reason known.
--
-- Telemetry like the verdict: no governance, no NOTIFY.
--
-- Fresh installs get this from 0000_baseline_schema.sql.

ALTER TABLE "session_runners" ADD COLUMN IF NOT EXISTS "reason_code" text;

-- The person's runs held by a reason, for the door's one bounded clear.
-- Partial: most rows hold none.
CREATE INDEX IF NOT EXISTS "idx_session_runners_reason_code"
  ON "session_runners" ("user_id") WHERE "reason_code" IS NOT NULL;
