-- Migration: 0623_intake_rules_saved_for_existing.sql
--
-- A tool's suggested intake rules now apply to a connection until its person
-- saves rules of their own (`readKindMapping`, founder decision of
-- 1 Jan 2027). A connection that already syncs keeps what it brings today:
-- each existing record with no saved rule list gets an empty one, so nothing
-- it brings in stops without its person choosing it on the source page.
-- Records created after this migration start with the suggested rules.
--
-- A record whose intake is SQL NULL or json null (read as "no rules") gets
-- `{"exclude":[]}`; an object gets the key added beside what it holds (its
-- space). Any other value already stops its kind and is left as it is.
--
-- Data only. Idempotent: a second run finds every record with a list.

UPDATE "connection_sync_state"
SET "intake" = CASE
    WHEN jsonb_typeof("intake") = 'object' THEN "intake"
    ELSE '{}'::jsonb
  END || '{"exclude":[]}'::jsonb
WHERE "intake" IS NULL
   OR jsonb_typeof("intake") = 'null'
   OR (jsonb_typeof("intake") = 'object' AND NOT ("intake" ? 'exclude'));
