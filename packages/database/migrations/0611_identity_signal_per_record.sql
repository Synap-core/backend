-- 0611: each record holds its own identity signals.
--
-- A signal (an email, a phone number) is unique per record: two people who
-- each keep the same contact each have a record that holds it. Matching reads
-- every holder of a value, oldest first.
--
-- No row is written: existing records keep the signals they have. The new
-- index exists before the other one is dropped. Idempotent.

SET LOCAL lock_timeout = '5s';

CREATE UNIQUE INDEX IF NOT EXISTS "entity_identity_signals_type_value_entity_idx"
  ON "entity_identity_signals" ("signal_type", "signal_value", "entity_id");

DROP INDEX IF EXISTS "entity_identity_signals_type_value_idx";
