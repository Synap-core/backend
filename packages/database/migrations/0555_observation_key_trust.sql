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

SET LOCAL lock_timeout = '5s';

ALTER TABLE "observation_keys"
  ADD COLUMN IF NOT EXISTS "trust" text NOT NULL DEFAULT 'keyed',
  ADD COLUMN IF NOT EXISTS "principal_user_id" text,
  ADD COLUMN IF NOT EXISTS "principal_agent_user_id" text;

-- `legacy_key`: TRUE for every row that exists NOW (a constant default, so no
-- rewrite), FALSE for every row a writer makes after. The writer reads a timed
-- merge as a copy of a number-only key ONLY when that row is `legacy_key`: a
-- post-0555 untimed merge post is never one, so it cannot pre-claim a timed
-- merge. Guarded so a re-run does not flip a post-0555 row to TRUE.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'observation_keys' AND column_name = 'legacy_key'
  ) THEN
    ALTER TABLE "observation_keys"
      ADD COLUMN "legacy_key" boolean NOT NULL DEFAULT true;
    ALTER TABLE "observation_keys" ALTER COLUMN "legacy_key" SET DEFAULT false;
  END IF;
END $$;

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
