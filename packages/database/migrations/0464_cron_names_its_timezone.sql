-- 0464 — every stored cron automation names its zone (decision 4dd3094e).
--
-- From now a cron automation written without a `timezone` runs in its owner's
-- zone (`withCronTimezone` at the insert: `personTimeZone`, the default a
-- schedule activator takes), and an edit that leaves the zone out keeps the
-- row's. Every row stored before was read in UTC (absent or blank zone): it is
-- stamped "UTC" so its hour does not move. `next_run_at`, `version` and
-- `updated_at` stay: the schedule is the same. Idempotent.

UPDATE "automations"
SET "trigger_config" = "trigger_config" || '{"timezone": "UTC"}'::jsonb
WHERE "trigger_type" = 'cron'
  AND jsonb_typeof("trigger_config") = 'object'
  AND COALESCE(btrim("trigger_config"->>'timezone'), '') = '';
