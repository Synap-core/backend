-- 0499: waits (Waits plan W1, decision 8af27496 "Waits as one primitive").
--
-- One row per Wait: a SUBJECT waits UNTIL one thing, THEN one effect runs
-- through an existing door; it may LAPSE first; it ends ONCE. The model, the
-- one `until` grammar and the pure evaluator are `@synap-core/types/waits`;
-- the ONE write door is `services/waits/waits-service.ts` (@synap/database),
-- each change a compare-and-set on `state` with a durable `wait.*` event in
-- the same transaction. W1 creates the table only: nothing writes it yet.
--
--   user_id / workspace_id          the owner and its space (read floor)
--   subject_type / subject_id       what waits (a status subject)
--   subject_part                    a part of it (a question's key, a stage);
--                                   NULL = the subject itself
--   until_ref / until_to            what it waits for, in the one spelling
--   until_at                        when a `date:` Wait comes due, else NULL
--   then / on_lapse                 the effect on firing / on lapsing
--   lapses_at                       when it lapses, else NULL
--   since                           since when it waits (the look-back)
--   state                           waiting | fired | lapsed | cancelled | superseded
--   settled_at / settled_event_id   when it ended, and the fact that ended it
--   outcome_code                    why it ended (a stable code)
--   cause                           the move or run that made it (TransitionCause)
--   origin                          the door that made it
--
-- ONE WAITING ROW per (subject, part, until ref, until to, effect kind): the
-- partial unique index makes a second create a no-op (ON CONFLICT DO NOTHING),
-- so two racing doors make one Wait. The effect KIND is part of the key: two
-- different effects waiting on one fact for one subject (a link release and a
-- hold resume) are both legitimate. An ended Wait never blocks the next one.
--
-- The three partial indexes are what fires a Wait: a fact looks it up by its
-- ref, the minute tick by its due date and by its lapse.
--
-- No backfill. Fresh installs get all of this from 0000_baseline_schema.sql.
-- Idempotent.

CREATE TABLE IF NOT EXISTS "waits" (
  "id"               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"          text        NOT NULL,
  "workspace_id"     uuid,
  "subject_type"     text        NOT NULL,
  "subject_id"       text        NOT NULL,
  "subject_part"     text,
  "until_ref"        text        NOT NULL,
  "until_to"         text,
  "until_at"         timestamptz,
  "then"             jsonb       NOT NULL,
  "lapses_at"        timestamptz,
  "on_lapse"         jsonb,
  "since"            timestamptz NOT NULL DEFAULT now(),
  "state"            text        NOT NULL DEFAULT 'waiting',
  "settled_at"       timestamptz,
  "settled_event_id" uuid,
  "outcome_code"     text,
  "cause"            jsonb,
  "origin"           text        NOT NULL,
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  "updated_at"       timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'waits_state_check'
  ) THEN
    ALTER TABLE "waits" ADD CONSTRAINT "waits_state_check"
      CHECK ("state" IN ('waiting', 'fired', 'lapsed', 'cancelled', 'superseded'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_waits_waiting"
  ON "waits" ("subject_type", "subject_id", "subject_part", "until_ref", "until_to", (("then"->>'kind')))
  NULLS NOT DISTINCT
  WHERE "state" = 'waiting';

CREATE INDEX IF NOT EXISTS "idx_waits_until_ref"
  ON "waits" ("until_ref") WHERE "state" = 'waiting';

CREATE INDEX IF NOT EXISTS "idx_waits_until_at"
  ON "waits" ("until_at") WHERE "state" = 'waiting';

CREATE INDEX IF NOT EXISTS "idx_waits_lapses_at"
  ON "waits" ("lapses_at") WHERE "state" = 'waiting';

CREATE INDEX IF NOT EXISTS "idx_waits_subject"
  ON "waits" ("subject_type", "subject_id");
