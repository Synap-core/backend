-- 0522: index the dev facts by the keys the PR-state read matches them on.
--
-- `readPullRequestStates` (services/dev-loop/pr-state.ts) asks for the facts
-- of named PRs in two statements:
--   1. the PR facts (`dev.pr_*`, `dev.merge_queued`), matched on the key
--      `lower(repo) || '#' || number`;
--   2. their CI runs, matched on `lower(repo) || '#' || pr` or on the PR's
--      head sha (first 7 characters), and the deploys of their merge.
-- 0474's (type, timestamp) index was the only one either could use, so each
-- call fetched EVERY fact of those types in the open chunk and filtered the
-- JSON after. On the founder's pod, 14 Dec 2026 (finding 274f6225), read-only:
--   - one PR's facts fetched 892 rows to keep 2 (6,254 buffers, 24-49 ms);
--   - its CI runs fetched 8,915 rows to keep 18 (7,637 buffers, 23-41 ms);
--   - in a 14-minute window the two statements ran 839 times at 85 ms mean
--     (32% of the time spent on statements that touch `events`).
-- Each index below turns one match into a probe of the rows it names.
--
-- Partial on the JSON key being present: most events carry no `number`,
-- `pr` or `sha`. The predicates hold for a GENERIC plan too (postgres.js
-- prepares): the read's `<key> IN (...)` is strict in the key, so Postgres
-- proves `<key> IS NOT NULL` from the statement's shape, not from a bound
-- value (unlike 0474's `type`, which is a parameter). A plan test pins it
-- (pr-state-key-indexes.pglite.test.ts).
--
-- A compressed chunk is untouched: it keeps its own per-batch filters. The
-- open chunk is where these reads spent their time. Idempotent.

CREATE INDEX IF NOT EXISTS "idx_events_dev_pr_key"
  ON "events" ((lower("data"->>'repo') || '#' || ("data"->>'number')), "timestamp")
  WHERE ("data"->>'number') IS NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_events_dev_run_pr_key"
  ON "events" ((lower("data"->>'repo') || '#' || ("data"->>'pr')), "timestamp")
  WHERE ("data"->>'pr') IS NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_events_dev_sha7"
  ON "events" ((lower(left("data"->>'sha', 7))), "timestamp")
  WHERE ("data"->>'sha') IS NOT NULL;
