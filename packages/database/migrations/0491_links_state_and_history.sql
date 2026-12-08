-- 0491 — links keep their history: a state, the release facts, a settle
-- snapshot, a successor and the time a link became true (plan "Links keep their
-- history" W2 L1; decision 0180ee35: a link is never deleted to express a change
-- of state).
--
-- THIS MIGRATION CHANGES NO BEHAVIOUR. Every existing row becomes `active`, and
-- every writer keeps inserting `active` rows (the column default) until the
-- write door lands (L2). What it prepares:
--
--   state                'active' | 'released' | 'voided' (plan D1: settled and
--                        replaced are derived, never stored; P2: voided = the
--                        link was never true, a mistake).
--   updated_at           last change; rows older than 0491 get their created_at.
--   released_at / released_by / release_reason
--                        the release facts, null while active.
--   settled              jsonb {outcome, at, transitionEventId}: the target's
--                        verdict, saved once (first verdict wins). No writer yet.
--   replaced_by_link_id  the successor link (P2); cleared if it is deleted.
--   valid_from           when the link became true, ONLY when that differs from
--                        when it was recorded (P3).
--
-- THE UNIQUE EDGE INDEX BECOMES PARTIAL (plan D4): one ACTIVE edge per
-- (from_type, from_id, to_type, to_id, link_type). A released pair can be linked
-- again as a NEW row, and the released row stays as history. The agent
-- assignment index (0329) follows the same rule, so releasing an assignment
-- (plan L7) never blocks the next one.
--
-- Every `ON CONFLICT (from_type, from_id, to_type, to_id, link_type)` must now
-- carry `WHERE state = 'active'` (a literal, never a parameter), or Postgres
-- finds no arbiter for the partial index and the insert fails. The code's
-- conflict sites use `LINK_UNIQUE_EDGE_CONFLICT` (schema/links.ts).
--
-- WHY THE BASELINE KEEPS THE FULL INDEX: on a fresh pod every numbered migration
-- runs after 0000_baseline_schema.sql, and 0244, 0301 and 0439 insert into
-- links with a bare `ON CONFLICT (cols) DO NOTHING`. Against a partial index
-- they would fail. So the baseline creates the full index, those three run
-- against it, and this migration (later in order) makes it partial, on a fresh
-- pod exactly as on an existing one.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS (the inline check and foreign key are
-- skipped with their column); the backfill touches only rows still NULL; the
-- two unique indexes are dropped and recreated in one transaction (the runner
-- wraps each file in one), so no moment exists without them.

ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "state" text NOT NULL DEFAULT 'active'
  CONSTRAINT "links_state_check" CHECK ("state" IN ('active', 'released', 'voided'));

-- updated_at: nullable first so the old rows can take their created_at (a
-- default of now() would claim they all changed at migration time).
ALTER TABLE "links" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz;
UPDATE "links" SET "updated_at" = "created_at" WHERE "updated_at" IS NULL;
ALTER TABLE "links" ALTER COLUMN "updated_at" SET DEFAULT now();
ALTER TABLE "links" ALTER COLUMN "updated_at" SET NOT NULL;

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

DROP INDEX IF EXISTS "idx_links_unique_edge";
CREATE UNIQUE INDEX IF NOT EXISTS "idx_links_unique_edge"
  ON "links" ("from_type", "from_id", "to_type", "to_id", "link_type")
  WHERE "state" = 'active';

DROP INDEX IF EXISTS "idx_links_assigned_to_one_per_owner_target";
CREATE UNIQUE INDEX IF NOT EXISTS "idx_links_assigned_to_one_per_owner_target"
  ON "links" ("to_type", "to_id", (COALESCE("metadata"->>'ownerId', '')))
  WHERE "link_type" = 'assigned_to' AND "state" = 'active';
