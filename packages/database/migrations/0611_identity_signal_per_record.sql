-- 0611: each record holds its own identity signals.
--
-- A signal (an email, a phone number) was unique pod-wide, so of two people who
-- each keep the same contact only one record could hold it. Now one row per
-- record and signal. Matching reads all of a value's holders and picks among
-- those the person may read.
--
-- No row is written: existing records keep the signals they have.

SET LOCAL lock_timeout = '5s';

CREATE UNIQUE INDEX IF NOT EXISTS "entity_identity_signals_type_value_entity_idx"
  ON "entity_identity_signals" ("signal_type", "signal_value", "entity_id");

DROP INDEX IF EXISTS "entity_identity_signals_type_value_idx";
