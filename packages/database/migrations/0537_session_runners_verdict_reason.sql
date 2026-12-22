-- 0537 — why a worker's run ended as it did (finding cfc61337): the one-line
-- reason it gave with its verdict (`blocked — <why>`), beside 0497's verdict.
--
--   verdict_reason  `X-Synap-Run-Reason`: percent-encoded UTF-8 on the wire,
--                   stored decoded, on one line (control characters dropped),
--                   at most 300 characters. NULL = none said, or no verdict.
--
-- Written only with a verdict and cleared with it (a runner that came back).
-- Telemetry like the verdict: no governance, no NOTIFY.
--
-- Fresh installs get this from 0000_baseline_schema.sql.

ALTER TABLE "session_runners" ADD COLUMN IF NOT EXISTS "verdict_reason" text;
