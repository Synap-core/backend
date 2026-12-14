-- 0517 — backup_runs: a third kind, `integrity` (finding b5cac3b8).
--
-- deploy/pgdata-safety.sh `backup_integrity` reads, once a day, the open events
-- chunk and the 3 largest json/jsonb tables whole, and records one row of kind
-- `integrity`: ok, or failed with the unreadable rows (table, ctid, id, error)
-- in `detail`. readBackupStatus() turns a failed newest check into the pod's
-- backup status `failed`.
--
-- Widening only: code that predates this file reads `backup` and `drill` rows
-- and filters by kind, so it never sees an `integrity` row. Fresh installs get
-- the same constraint from 0000_baseline_schema.sql.

ALTER TABLE "backup_runs" DROP CONSTRAINT IF EXISTS "backup_runs_kind_check";
ALTER TABLE "backup_runs" ADD CONSTRAINT "backup_runs_kind_check"
  CHECK ("kind" IN ('backup', 'drill', 'integrity'));
