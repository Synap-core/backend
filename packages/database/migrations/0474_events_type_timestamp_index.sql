-- 0474: an index on events(type, timestamp).
--
-- The dev-loop facts are read by TYPE over a time range: a PR's facts
-- (`dev.pr_*`, `dev.merge_queued`), its CI runs and deploys (`ci.finished`,
-- `dev.deployed`), the live build (`dev.repo_snapshot`), a session's devbox
-- jobs (`ci.finished`). `events` had no index that leads with `type`: the
-- only one naming it is (user_id, type), and every one of these reads ANDs
-- the event floor, an OR over user_id and workspace_id, so it cannot use it.
-- On an uncompressed chunk the planner then walks `idx_events_timestamp`
-- over EVERY event in the range and filters the type and the JSON after.
-- Measured on the founder's pod (2026-12-04, read-only EXPLAIN ANALYZE): a
-- session's devbox-jobs read spent 133 of its 140 ms walking the two
-- uncompressed chunks (30,661 and 26,466 rows) for 0 rows; the same read is
-- the costliest events statement left (99.7 ms mean over 6,475 calls,
-- finding 055b40e4). A compressed chunk is untouched by this index: it
-- skips by its own per-segment type filter.
--
-- Not partial: the reads pass their type as a bind parameter, and a generic
-- plan cannot prove `type = $1` implies a partial predicate, so a partial
-- index would serve a custom plan only. Idempotent.

CREATE INDEX IF NOT EXISTS idx_events_type_timestamp
  ON events (type, timestamp);
