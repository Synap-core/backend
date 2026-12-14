-- 0521 — the unique edge index covers ACTIVE links only (plan "Links keep
-- their history" W2 L2; decision 0180ee35: a link is never deleted to express
-- a change of state). A released or voided link stays as history, so the same
-- pair can be linked again as a NEW row.
--
-- Safe against the previous release: from 0495 on every edge `ON CONFLICT`
-- carries `WHERE state = 'active'` (`LINK_UNIQUE_EDGE_CONFLICT`, tripwire
-- `links-conflict-target`), which infers this partial index as its arbiter.
-- A failed update that rolls the images back runs that code against it.
--
-- `idx_links_assigned_to_one_per_owner_target` (0329: one agent per target per
-- owner) gets the same predicate, so a released assignment does not stop the
-- next one. Nothing conflicts on it by name: a racing second assign is a
-- unique violation the door reports as a conflict.
--
-- Each index is swapped inside this file's ONE transaction: built under a
-- temporary name, then the old one dropped and the new one renamed. There is
-- no moment without uniqueness. Idempotent: an index that is already partial
-- is left as it is.
--
-- LOCKS, in order (not CONCURRENTLY: the runner wraps each migration in a
-- transaction, `scripts/migrate.ts`, as 0519 notes):
--   1. BOTH new indexes are built first. `CREATE UNIQUE INDEX` holds SHARE on
--      `links`: reads go on, writes wait for the build. On the largest pod
--      measured (0495: 21,929 rows, 12 MB with indexes) each build is expected
--      well under a second (expected, not measured: NEEDS-DOGFOOD).
--   2. Only then the two DROP + RENAME pairs. A DROP INDEX takes ACCESS
--      EXCLUSIVE on `links` (reads wait too), held until the commit, so the
--      swaps come LAST: that lock covers two catalog updates, not a build.
--   `lock_timeout` 5s: a long transaction already holding `links` makes this
--   file give up rather than queue every reader behind it. The runner rolls
--   it back and the next attempt runs it.

-- The CONTRACT step of 0495 (the expand: the predicate clause in every
-- writer). It may merge only once 0495 is in a release tag
-- (`deploy/__tests__/migration-forward-only.test.sh`).
-- synap:contract-of 0495_links_state_and_history.sql

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  edge_partial boolean := EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = current_schema()
       AND indexname = 'idx_links_unique_edge'
       AND indexdef LIKE '%WHERE%'
  );
  assign_partial boolean := EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = current_schema()
       AND indexname = 'idx_links_assigned_to_one_per_owner_target'
       AND indexdef LIKE '%state%'
  );
BEGIN
  -- 1. Build (SHARE: reads go on).
  IF NOT edge_partial THEN
    DROP INDEX IF EXISTS "idx_links_unique_edge_l2";
    CREATE UNIQUE INDEX "idx_links_unique_edge_l2"
      ON "links" ("from_type", "from_id", "to_type", "to_id", "link_type")
      WHERE "state" = 'active';
  END IF;
  IF NOT assign_partial THEN
    DROP INDEX IF EXISTS "idx_links_assigned_to_one_l2";
    CREATE UNIQUE INDEX "idx_links_assigned_to_one_l2"
      ON "links" ("to_type", "to_id", (COALESCE("metadata"->>'ownerId', '')))
      WHERE "link_type" = 'assigned_to' AND "state" = 'active';
  END IF;
  -- 2. Swap (ACCESS EXCLUSIVE until commit: catalog updates only).
  IF NOT edge_partial THEN
    DROP INDEX IF EXISTS "idx_links_unique_edge";
    ALTER INDEX "idx_links_unique_edge_l2" RENAME TO "idx_links_unique_edge";
  END IF;
  IF NOT assign_partial THEN
    DROP INDEX IF EXISTS "idx_links_assigned_to_one_per_owner_target";
    ALTER INDEX "idx_links_assigned_to_one_l2"
      RENAME TO "idx_links_assigned_to_one_per_owner_target";
  END IF;
END $$;
