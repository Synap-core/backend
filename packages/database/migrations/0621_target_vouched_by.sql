-- 0621: who stands behind where a tool or an MCP server sends its key
--
-- `<who>:<digest>`: who (`pod` = a pod admin, a user id, or `several`), and a
-- digest of where the row sent its key when they said so. It holds only while
-- the row still says the same. NULL = written before this file: read from the
-- row's creator and its space's owners
-- (packages/api/src/services/capabilities/shared-key-target.ts), and written
-- down once at the first start (shared-key-marks.ts), not here.
--
-- Fresh installs get the columns from 0000_baseline_schema.sql; this file is
-- for pods that already booted.

ALTER TABLE "tools" ADD COLUMN IF NOT EXISTS "target_vouched_by" text;
ALTER TABLE "mcp_servers" ADD COLUMN IF NOT EXISTS "target_vouched_by" text;
