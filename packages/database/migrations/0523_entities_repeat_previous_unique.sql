-- Migration: 0523_entities_repeat_previous_unique.sql
--
-- Recurring items (time plan slice 11, founder 14 Dec 2026: "create the next
-- one when due"). A next item carries `system_data.repeat.previousId`: the
-- item it was made from. AT MOST ONE live next item per item, as a database
-- fact: a close and the past-due sweep, a redelivered transition, or two
-- workers racing all try to insert, and the second insert is refused here
-- (the door `createNextOccurrence` reads the refusal as "it exists").
--
-- Partial: only next items (rows that carry the stamp), not deleted. A
-- deleted next item frees its slot.
--
-- Plain CREATE INDEX (not CONCURRENTLY: the runner wraps each migration in a
-- transaction). Idempotent. The table holds no stamped row before this
-- release, so the unique build cannot fail on existing data.

CREATE UNIQUE INDEX IF NOT EXISTS "entities_repeat_previous_uq"
  ON "entities" (("system_data" #>> '{repeat,previousId}'))
  WHERE "deleted_at" IS NULL AND ("system_data" #>> '{repeat,previousId}') IS NOT NULL;
