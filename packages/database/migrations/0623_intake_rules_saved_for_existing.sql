-- Migration: 0623_intake_rules_saved_for_existing.sql
--
-- A tool's suggested intake rules now apply to a connection until its person
-- saves rules of their own (`readKindMapping`, founder decision of
-- 1 Jan 2027). A connection that already syncs keeps what it brings today:
-- each existing record with no saved rule list gets an empty one, so nothing
-- it brings in stops without its person choosing it on the source page.
-- Records created after this migration start with the suggested rules.
--
-- Data only. Idempotent: a second run finds every record with a list.

UPDATE "connection_sync_state"
SET
  "intake" = COALESCE("intake", '{}'::jsonb) || '{"exclude":[]}'::jsonb,
  "updated_at" = now()
WHERE "intake" IS NULL
   OR jsonb_typeof("intake") <> 'object'
   OR NOT ("intake" ? 'exclude');
