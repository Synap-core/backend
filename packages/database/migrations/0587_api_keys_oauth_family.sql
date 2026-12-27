-- 0587: which signed-in browser a pod app's access key belongs to.
--
-- A pod app held ONE live key per connection (person x app), so signing in on
-- a second browser revoked the first one's key. Each sign-in is already its
-- own refresh token family (`oauth_refresh_tokens.family_id`); the access key
-- now names that family, and a mint, a reuse or a sign-out ends the keys of
-- ONE family. `instance_id` (the connection's slot) is unchanged.
--
-- NULL = every other kind of key, and a pod app key minted before this. No
-- backfill: such a key lives at most one hour, and its own refresh replaces
-- it with a key that names its family. Expand only. Idempotent.

ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "oauth_family_id" uuid;
