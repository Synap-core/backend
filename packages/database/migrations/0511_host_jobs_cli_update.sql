-- 0511 — A host job that updates the Synap CLI on a computer (`cli_update`;
-- plan d8d386c6 §2, decision proposal 46730960).
--
-- The pod refuses a computer whose CLI is below the minimum (`cli_outdated`).
-- Its person updates it from its page ("Update now", `machines.updateCli`):
-- the pod queues ONE `cli_update` job, which the computer's runner leases
-- like an `agent_add` (no installation, only when its lease names the kind).
-- The update is checked by the version the computer's next poll says.
--
--   kind                 + 'cli_update'
--   installation_id      also null for `cli_update`
--   uq_host_jobs_one_open_cli_update
--                        one open update per computer: a second click while
--                        one waits returns it, never a second job
--
-- The computer's "Update automatically" switch and trusted folders are keys
-- of `users.agent_metadata` (JSONB): no column.
--
-- Re-runnable: IF [NOT] EXISTS, constraints dropped and re-added by name.

ALTER TABLE "host_jobs" DROP CONSTRAINT IF EXISTS "host_jobs_kind_check";
ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_kind_check"
  CHECK ("kind" IN ('install', 'remove', 'update', 'verify', 'provider_op', 'verb', 'agent_add', 'cli_update'));

ALTER TABLE "host_jobs" DROP CONSTRAINT IF EXISTS "host_jobs_installation_required";
ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_installation_required"
  CHECK ("installation_id" IS NOT NULL OR "kind" IN ('agent_add', 'cli_update'));

CREATE UNIQUE INDEX IF NOT EXISTS "uq_host_jobs_one_open_cli_update"
  ON "host_jobs" ("machine_user_id")
  WHERE "kind" = 'cli_update' AND "status" IN ('queued', 'leased', 'running');
