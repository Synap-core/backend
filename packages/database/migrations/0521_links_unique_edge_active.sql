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
-- Each index is swapped in ONE transaction (built under a temporary name,
-- the old one dropped, the new one renamed): no moment without uniqueness.
-- Idempotent: an index that is already partial is left as it is.
--
-- LOCK: building a unique index takes SHARE on `links` (reads go on, writes
-- wait) for the build; 21,929 rows on the largest pod measured (0495).
-- `lock_timeout` gives up rather than queue every writer behind a long
-- transaction: the runner rolls the file back and the next attempt runs it.

-- The CONTRACT step of 0495 (the expand: the predicate clause in every
-- writer). It may merge only once 0495 is in a release tag
-- (`deploy/__tests__/migration-forward-only.test.sh`).
-- synap:contract-of 0495_links_state_and_history.sql

SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = current_schema()
       AND indexname = 'idx_links_unique_edge'
       AND indexdef LIKE '%WHERE%'
  ) THEN
    DROP INDEX IF EXISTS "idx_links_unique_edge_l2";
    CREATE UNIQUE INDEX "idx_links_unique_edge_l2"
      ON "links" ("from_type", "from_id", "to_type", "to_id", "link_type")
      WHERE "state" = 'active';
    DROP INDEX IF EXISTS "idx_links_unique_edge";
    ALTER INDEX "idx_links_unique_edge_l2" RENAME TO "idx_links_unique_edge";
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname = current_schema()
       AND indexname = 'idx_links_assigned_to_one_per_owner_target'
       AND indexdef LIKE '%state%'
  ) THEN
    DROP INDEX IF EXISTS "idx_links_assigned_to_one_l2";
    CREATE UNIQUE INDEX "idx_links_assigned_to_one_l2"
      ON "links" ("to_type", "to_id", (COALESCE("metadata"->>'ownerId', '')))
      WHERE "link_type" = 'assigned_to' AND "state" = 'active';
    DROP INDEX IF EXISTS "idx_links_assigned_to_one_per_owner_target";
    ALTER INDEX "idx_links_assigned_to_one_l2"
      RENAME TO "idx_links_assigned_to_one_per_owner_target";
  END IF;
END $$;
