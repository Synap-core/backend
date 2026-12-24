-- 0539 — The person lets their agents push to GitHub (design 2763e190 G2b,
-- founder decision proposal 8439805b: agents push as synap-pod[bot] with
-- per-run narrowed tokens, never the person's login).
--
-- `user_preferences.agent_github_push` jsonb: `{repositories: ["owner/name",
-- ...1-20], grantedAt}`; NULL = not allowed. Written only by the person-only
-- door (`preferences.setAgentGithubPush`); an agent key is refused. Read by
-- `POST /api/hub/focus-sessions/:id/github-pass`, which hands a token
-- narrowed to these repositories to a live claimed run only.
--
-- NO INDEX: read by primary key only. Fresh installs also get the column from
-- 0000_baseline_schema.sql. Re-runnable: IF NOT EXISTS.

ALTER TABLE "user_preferences"
  ADD COLUMN IF NOT EXISTS "agent_github_push" jsonb;
