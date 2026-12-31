-- 0572_session_blocks
--
-- THE blocked fact's state (decision ff90e1a7, plan: pod document c6c94b76,
-- Lane A, slice A2): one row per thing that stopped a session. An open row has
-- no `lifted_at`; a session holds at most one open row per `block_key`
-- (what, code or reason, agent). Written by ONE door
-- (`services/focus-sessions/session-blocks.ts`), which owes the fact of each
-- open and each lift in the same transaction.
--
-- `session_id` is uuid, as `focus_sessions.id`; `agent_user_id` is text, as
-- `users.id`. No foreign keys, as on the other fact-fed tables.
--
-- Additive and idempotent; a rollback onto this schema is safe.

CREATE TABLE IF NOT EXISTS "session_blocks" (
  "id"             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "session_id"     uuid        NOT NULL,
  "block_key"      text        NOT NULL,
  "what"           text        NOT NULL,
  "why"            jsonb       NOT NULL,
  "fix"            jsonb,
  "lifted_by"      text        NOT NULL,
  "agent_user_id"  text,
  "opened_at"      timestamptz NOT NULL DEFAULT now(),
  "opened_fact_id" uuid,
  "lifted_at"      timestamptz,
  "lifted_cause"   text,
  "lifted_fact_id" uuid
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_session_blocks_open"
  ON "session_blocks" ("session_id", "block_key") WHERE "lifted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "idx_session_blocks_session"
  ON "session_blocks" ("session_id");
