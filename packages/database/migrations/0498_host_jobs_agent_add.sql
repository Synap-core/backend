-- 0498 — A host job that adds an agent to a computer (`agent_add`; founder
-- decision 6d3306dd: after one install, a person adds an agent from a
-- template to a computer in pod admin, no terminal).
--
-- The person's click is the approval (`machines.addAgent`): the pod makes the
-- agent on that computer and queues ONE `agent_add` job. The job carries no
-- secret: the computer collects the agent's key once
-- (`POST /host-jobs/:id/agent-key`), claimed before it is minted, as the
-- device flow's collection does.
--
--   kind                 + 'agent_add'
--   installation_id      nullable, required for every kind but `agent_add`
--                        (adding an agent installs nothing the pod tracks as
--                        an installation)
--   key_collected_at     the one-time claim of the agent's key
--   collected_key_id     the key minted at that collection (its id, never the
--                        key): revoked when the add then fails or stalls
--   uq_host_jobs_one_open_agent_add
--                        one open add per agent: a second click while one
--                        waits returns it, never a second job
--
-- Re-runnable: IF [NOT] EXISTS, constraints dropped and re-added by name.

ALTER TABLE "host_jobs" ALTER COLUMN "installation_id" DROP NOT NULL;

ALTER TABLE "host_jobs" ADD COLUMN IF NOT EXISTS "key_collected_at" timestamptz;
ALTER TABLE "host_jobs" ADD COLUMN IF NOT EXISTS "collected_key_id" uuid;

ALTER TABLE "host_jobs" DROP CONSTRAINT IF EXISTS "host_jobs_kind_check";
ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_kind_check"
  CHECK ("kind" IN ('install', 'remove', 'update', 'verify', 'provider_op', 'verb', 'agent_add'));

ALTER TABLE "host_jobs" DROP CONSTRAINT IF EXISTS "host_jobs_installation_required";
ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_installation_required"
  CHECK ("installation_id" IS NOT NULL OR "kind" = 'agent_add');

CREATE UNIQUE INDEX IF NOT EXISTS "uq_host_jobs_one_open_agent_add"
  ON "host_jobs" (("spec" ->> 'agentUserId'))
  WHERE "kind" = 'agent_add' AND "status" IN ('queued', 'leased', 'running');
