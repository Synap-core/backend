-- 0555: a fact key records WHO claimed it and with what trust (connected
-- sources, wave 1, slice 1).
--
-- Until now a fact key was first-claim-wins for ever: a forged or weaker copy
-- of `dev.pr_merged:repo#n` blocked the real one. Now the claim carries its
-- trust (`system` > `keyed` > `asserted`, derived in the pod) and its
-- principal, so a STRONGER copy replaces a weaker claim, and a copy that is
-- not the key's own is kept in `observation_key_copies` as corroboration.
--
-- Forward-only, idempotent. NO data backfill: an existing key row defaults to
-- `keyed` with no principal. The weakest historic claim is unknowable; calling
-- it `keyed` can only stop a later supersede, never open a hole. A merge post
-- for a PR that has an un-timed legacy key (`dev.pr_merged:repo#n`) is read as
-- a duplicate of it by the writer (record-observation), not by data here.

ALTER TABLE "observation_keys"
  ADD COLUMN IF NOT EXISTS "trust" text NOT NULL DEFAULT 'keyed',
  ADD COLUMN IF NOT EXISTS "principal_user_id" text,
  ADD COLUMN IF NOT EXISTS "principal_agent_user_id" text;

CREATE TABLE IF NOT EXISTS "observation_key_copies" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "key" text NOT NULL,
  "event_id" uuid,
  "user_id" text NOT NULL,
  "agent_user_id" text,
  "trust" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

-- One corroboration per fact and principal (a redelivery adds none).
CREATE UNIQUE INDEX IF NOT EXISTS "observation_key_copies_principal_uq"
  ON "observation_key_copies" ("key", "user_id", COALESCE("agent_user_id", ''));
