-- 0565 — relations keep their history: a state, the release facts and a
-- successor (design "Link state on relations", W1; decision 0180ee35: a link is
-- never deleted to express a change of state). The same names and meaning as
-- `links` (0495); each column is documented in schema/relations.ts.
--
-- EXPAND step only. No reader or writer changes: every row stays `active`, and
-- nothing writes another state yet. The two unique edge indexes from 0239 stay
-- as they are; they become `AND state = 'active'` in the contract step (W3),
-- once the release that carries the reader filters (W2) has shipped: a failed
-- update rolls back images only, and an older release would show an ended link
-- as current.
--
-- LOCK: these ALTERs hold ACCESS EXCLUSIVE on `relations` until the runner
-- commits the file. A constant default does not rewrite the table, and there is
-- no full-table UPDATE: `updated_at` stays null on older rows (readers use
-- `COALESCE(updated_at, created_at)`). Only the CHECK and the foreign key scan
-- the table once. `lock_timeout` makes the file give up rather than queue every
-- reader behind a long transaction: the runner rolls it back and stops, and the
-- next attempt runs it again. Table size on the largest pod is NOT measured:
-- before merging, an operator runs, read-only,
--   SELECT reltuples::bigint, pg_size_pretty(pg_total_relation_size('relations'))
--   FROM pg_class WHERE oid = 'relations'::regclass;
--
-- Idempotent: ADD COLUMN IF NOT EXISTS (the inline check and foreign key are
-- skipped with their column).

SET LOCAL lock_timeout = '5s';

ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "state" text NOT NULL DEFAULT 'active'
  CONSTRAINT "relations_state_check" CHECK ("state" IN ('active', 'released', 'voided'));
-- Default set apart from ADD COLUMN: a default given there would stamp every
-- older row with the migration time.
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz;
ALTER TABLE "relations" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "released_at" timestamptz;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "released_by" text;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "release_reason" text;
ALTER TABLE "relations" ADD COLUMN IF NOT EXISTS "replaced_by_link_id" uuid
  REFERENCES "relations"("id") ON DELETE SET NULL;

-- The foreign key's ON DELETE SET NULL looks up the rows that point at a deleted
-- relation; without this index every delete from relations would scan the table.
CREATE INDEX IF NOT EXISTS "idx_relations_replaced_by"
  ON "relations" ("replaced_by_link_id")
  WHERE "replaced_by_link_id" IS NOT NULL;
