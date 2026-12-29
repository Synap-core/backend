-- 0596 — A host job that runs ONE short script once on a computer with a key
-- the person pastes, which the asking agent never reads (`script_once`).
--
-- The agent files the script; the person sees it in clear, the computer it
-- will run on and a masked field, pastes the key and approves; the computer's
-- runner collects the key ONCE and hands it to the script; the key is erased.
--
--   kind                 + 'script_once'
--   installation_id      also null for `script_once`
--   approved_at          the person's approval; NULL = never leasable
--   approved_by          who approved (the job's person)
--   approved_binding     sha256 of what the approval covered (script,
--                        interpreter, computer, variable, time limit,
--                        use-my-logins choice, which lives in
--                        spec.useMyLogins: no column); re-checked at lease
--                        and at the key
--   secret_id            the DEDICATED vault secret made at approval (an id,
--                        never the key); erased when the job ends
--   secret_collected_at  when the computer collected the key: the one-time
--                        claim, set before the key is decrypted
--
-- Re-runnable: IF [NOT] EXISTS, constraints dropped and re-added by name.

ALTER TABLE "host_jobs" ADD COLUMN IF NOT EXISTS "approved_at" timestamptz;
ALTER TABLE "host_jobs" ADD COLUMN IF NOT EXISTS "approved_by" text;
ALTER TABLE "host_jobs" ADD COLUMN IF NOT EXISTS "approved_binding" text;
ALTER TABLE "host_jobs" ADD COLUMN IF NOT EXISTS "secret_id" uuid;
ALTER TABLE "host_jobs" ADD COLUMN IF NOT EXISTS "secret_collected_at" timestamptz;

ALTER TABLE "host_jobs" DROP CONSTRAINT IF EXISTS "host_jobs_kind_check";
ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_kind_check"
  CHECK ("kind" IN ('install', 'remove', 'update', 'verify', 'provider_op', 'verb', 'agent_add', 'cli_update', 'script_once'));

ALTER TABLE "host_jobs" DROP CONSTRAINT IF EXISTS "host_jobs_installation_required";
ALTER TABLE "host_jobs" ADD CONSTRAINT "host_jobs_installation_required"
  CHECK ("installation_id" IS NOT NULL OR "kind" IN ('agent_add', 'cli_update', 'script_once'));

-- The key sweep reads the jobs that still hold one.
CREATE INDEX IF NOT EXISTS "idx_host_jobs_script_once_secret"
  ON "host_jobs" ("secret_id")
  WHERE "secret_id" IS NOT NULL;
