-- 0535 — a released link leaves its pair free: the two unique link indexes
-- cover ACTIVE links only (plan "Links keep their history" D4; decision
-- 0180ee35: a link is never deleted to express a change of state).
--
-- synap:contract-of 0495_links_state_and_history.sql
--
-- Why a contract step: a failed update rolls back images only. The previous
-- release's code must find its arbiter on these indexes once they are
-- partial; 0495's release (v1.2.10) is the one whose every edge insert carries
-- the active predicate (`LINK_UNIQUE_EDGE_CONFLICT`, tripwire
-- `links-conflict-target`), so a pod must run it before this file
-- (`release-min-from.mjs` derives that floor from the marker above).
--
--   - `idx_links_unique_edge`: one ACTIVE edge per (from, to, type). A
--     released `blocked_by` keeps its row (who, when, why) and the same pair
--     can be linked again as a new row (L5).
--   - `idx_links_assigned_to_one_per_owner_target` (0329): one ACTIVE agent
--     per target per owner. An ended assignment keeps its row as history
--     (L7a); the assignment door never named this index in an ON CONFLICT, it
--     reads the violation, so the narrower index changes nothing for it.
--
-- Rows are all `active` until this release writes another state, so neither
-- index can find a duplicate when it is rebuilt.
--
-- LOCK: DROP and CREATE INDEX hold `links` for the rebuild (measured 8 Dec
-- 2026 on the largest reachable pod: 21,929 rows, 12 MB with indexes). The
-- runner commits the file as one transaction, so no write ever sees the table
-- without its unique index. `lock_timeout` gives up rather than queue every
-- reader behind a long transaction; the next attempt runs the file again.
--
-- Idempotent: each index is dropped if present and created again.

SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS "idx_links_unique_edge";
CREATE UNIQUE INDEX IF NOT EXISTS "idx_links_unique_edge"
  ON "links" ("from_type", "from_id", "to_type", "to_id", "link_type")
  WHERE "state" = 'active';

DROP INDEX IF EXISTS "idx_links_assigned_to_one_per_owner_target";
CREATE UNIQUE INDEX IF NOT EXISTS "idx_links_assigned_to_one_per_owner_target"
  ON "links" ("to_type", "to_id", (COALESCE("metadata"->>'ownerId', '')))
  WHERE "link_type" = 'assigned_to' AND "state" = 'active';
