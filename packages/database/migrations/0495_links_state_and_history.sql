-- 0495 — links keep their history: a state, the release facts, a settle
-- snapshot, a successor and the time a link became true (plan "Links keep their
-- history" W2 L1; decision 0180ee35: a link is never deleted to express a change
-- of state). Each column is documented in schema/links.ts.
--
-- No reader or writer changes: every row stays `active`. Every edge `ON CONFLICT`
-- must now carry the active predicate (`LINK_UNIQUE_EDGE_CONFLICT`).
--
-- The unique edge index stays FULL here. It becomes partial in the lane that
-- first writes a non-active row (L2), once this release has shipped: a failed
-- update rolls back images only, and the previous release's bare
-- `ON CONFLICT (cols)` would find no arbiter on a partial index.
--
-- LOCK: these ALTERs hold ACCESS EXCLUSIVE on `links` until the runner commits
-- the file, and nearly every read of the graph touches `links`. Measured on 8
-- Dec 2026 on the largest pod reachable (the founder's, read-only): 21,929 rows,
-- 12 MB with indexes. So there is no full-table UPDATE: `updated_at` stays null
-- on older rows (readers use `COALESCE(updated_at, created_at)`), and only the
-- CHECK and the foreign key scan the table once. `lock_timeout` makes the file
-- give up rather than queue every reader behind a long transaction: the runner
-- rolls it back and stops, and the next attempt runs it again.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS (the inline check and foreign key are
-- skipped with their column).

SET LOCAL lock_timeout = '5s';

ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "state" text NOT NULL DEFAULT 'active'
  CONSTRAINT "links_state_check" CHECK ("state" IN ('active', 'released', 'voided'));
-- Default set apart from ADD COLUMN: a default given there would stamp every
-- older row with the migration time.
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz;
ALTER TABLE "links" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "released_at" timestamptz;
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "released_by" text;
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "release_reason" text;
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "settled" jsonb;
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "replaced_by_link_id" uuid
  REFERENCES "links"("id") ON DELETE SET NULL;
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "valid_from" timestamptz;

-- The foreign key's ON DELETE SET NULL looks up the rows that point at a deleted
-- link; without this index every delete from links would scan the table.
CREATE INDEX IF NOT EXISTS "idx_links_replaced_by"
  ON "links" ("replaced_by_link_id")
  WHERE "replaced_by_link_id" IS NOT NULL;
