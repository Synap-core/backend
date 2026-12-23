-- 0569_needs_you_items_cause_key
--
-- A cause shared ACROSS sessions (one missing capability, many asks) needs its
-- own field: `group_key` is the session for owed asks and is read back as such.
-- `cause_key` is what `distinctKeyOf` prefers when set. Lane C, slice C2.
--
-- Additive and idempotent; a rollback onto this schema is safe.

ALTER TABLE "needs_you_items" ADD COLUMN IF NOT EXISTS "cause_key" text;

CREATE INDEX IF NOT EXISTS "idx_needs_you_items_open_cause"
  ON "needs_you_items" ("user_id", "cause_key")
  WHERE "settled_at" IS NULL AND "cause_key" IS NOT NULL;
