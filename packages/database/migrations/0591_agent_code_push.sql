-- 0591 — The person's "agents may push" grant names a code host, not GitHub
-- (Plan 3, document 388d5136, decision D1).
--
-- `user_preferences.agent_code_push` jsonb: `{repos: [{host, repo}, ...1-20],
-- grantedAt}`. It is written beside `agent_github_push` (0539), never alone.
--
-- NOTHING IS COPIED HERE, on purpose. The version before this one keeps
-- serving on this schema while an update is tried, and for good when the
-- update is rolled back. It writes the old column only, so a copy made once
-- would bring back a permission withdrawn there. The reader
-- (`readAgentCodePush`) takes the old column whenever it was written last. A
-- later migration copies and drops it, once no such version can serve.
--
-- NO INDEX: read by primary key only. Fresh installs also get the column from
-- 0000_baseline_schema.sql. Re-runnable: IF NOT EXISTS.

ALTER TABLE "user_preferences"
  ADD COLUMN IF NOT EXISTS "agent_code_push" jsonb;
