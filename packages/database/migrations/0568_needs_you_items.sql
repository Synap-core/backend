-- 0568_needs_you_items
--
-- Needs-you as ONE table, kept up by reactions on owed facts, instead of the
-- ~20 reads `signals.list` makes each time (plan: pod document c6c94b76,
-- Lane C, slice C1). One row per attention item, keyed by its Signal id
-- (`attention_key`, e.g. `permission:<sessionId>`); a settled item keeps its
-- row with `settled_at` set.
--
-- SCHEMA ONLY: nothing writes or reads the table yet.
--
-- `user_id`, `workspace_id` and `subject_id` are text, as on `focus_sessions`
-- and `events`. No foreign keys, as on the other projection tables (0548,
-- 0550, 0556). `action` is nullable until every row carries one. `priority`
-- is the P level as a number (0 = P0).
--
-- Additive and idempotent; a rollback onto this schema is safe.

CREATE TABLE IF NOT EXISTS "needs_you_items" (
  "attention_key"   text        PRIMARY KEY,
  "user_id"         text        NOT NULL,
  "kind"            text        NOT NULL,
  "group_key"       text,
  "session_id"      uuid,
  "workspace_id"    text,
  "project_id"      uuid,
  "track_id"        uuid,
  "subject_type"    text,
  "subject_id"      text,
  "title"           text        NOT NULL,
  "why"             text,
  "action"          jsonb,
  "signal"          jsonb       NOT NULL,
  "needs_you_class" text        NOT NULL,
  "priority"        integer,
  "occurred_at"     timestamptz NOT NULL,
  "opened_fact_id"  uuid,
  "settled_at"      timestamptz,
  "settled_fact_id" uuid,
  "projected_at"    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "idx_needs_you_items_open_user"
  ON "needs_you_items" ("user_id") WHERE "settled_at" IS NULL;
CREATE INDEX IF NOT EXISTS "idx_needs_you_items_session"
  ON "needs_you_items" ("session_id");
CREATE INDEX IF NOT EXISTS "idx_needs_you_items_open_group"
  ON "needs_you_items" ("user_id", "group_key") WHERE "settled_at" IS NULL;
