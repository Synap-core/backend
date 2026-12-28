-- 0591 — The person's "agents may push" grant names a code host, not GitHub
-- (Plan 3, document 388d5136, decision D1).
--
-- `user_preferences.agent_code_push` jsonb: `{repos: [{host, repo}, ...1-20],
-- grantedAt}`; NULL = not allowed. It replaces `agent_github_push` (0539): a
-- grant that stands is carried over, each repository on host `github.com`.
-- Every reader reads this column only.
--
-- `agent_github_push` stays, and the grant door keeps writing BOTH columns, so
-- a pod rolled back to the version before this one never finds a permission
-- its person has withdrawn since.
--
-- NO INDEX: read by primary key only. Fresh installs also get the column from
-- 0000_baseline_schema.sql. Re-runnable: IF NOT EXISTS, and only rows with no
-- new grant and a standing old one are filled.

ALTER TABLE "user_preferences"
  ADD COLUMN IF NOT EXISTS "agent_code_push" jsonb;

UPDATE "user_preferences" AS p
SET "agent_code_push" = jsonb_build_object(
  'repos', (
    SELECT jsonb_agg(
      jsonb_build_object('host', 'github.com', 'repo', r.repo) ORDER BY r.ord
    )
    FROM jsonb_array_elements_text(p."agent_github_push" -> 'repositories')
      WITH ORDINALITY AS r(repo, ord)
  ),
  'grantedAt', p."agent_github_push" -> 'grantedAt'
)
WHERE p."agent_code_push" IS NULL
  AND CASE
    WHEN jsonb_typeof(p."agent_github_push" -> 'repositories') = 'array'
    THEN jsonb_array_length(p."agent_github_push" -> 'repositories') > 0
    ELSE false
  END;
