-- Migration: 0465_access_requests.sql
--
-- Access P3 (design 8a6437cb §5, founder decision 3 of 29 Nov 2026): a
-- refusal becomes ONE request that widens the holder's EXISTING key.
--
-- access_refusals: what a key was refused, one row per key and permission
-- set (the missing grant-grammar permissions, sorted and joined in
-- permissions_key), with the door or tool that refused, a count, and first
-- and last seen. Written best-effort at the refusal points, never failing
-- the request it records.
--
-- access_requests: at most ONE open request per key (the partial unique
-- index), filed from a refusal or by the agent, merged as permissions
-- arrive; allowed (the key's grants widen in place) or dismissed.
--
-- New tables, no backfill: nothing recorded a refusal before. Idempotent.

CREATE TABLE IF NOT EXISTS "access_refusals" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "api_key_id"      uuid NOT NULL REFERENCES "api_keys"("id") ON DELETE CASCADE,
  "user_id"         text NOT NULL,
  "permissions"     text[] NOT NULL,
  "permissions_key" text NOT NULL,
  "door"            text NOT NULL,
  "count"           integer NOT NULL DEFAULT 1,
  "first_seen_at"   timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at"    timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "access_refusals_key_set_uidx"
  ON "access_refusals" ("api_key_id", "permissions_key");
CREATE INDEX IF NOT EXISTS "access_refusals_user_seen_idx"
  ON "access_refusals" ("user_id", "last_seen_at");

CREATE TABLE IF NOT EXISTS "access_requests" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "api_key_id"         uuid NOT NULL REFERENCES "api_keys"("id") ON DELETE CASCADE,
  "user_id"            text NOT NULL,
  "permissions"        text[] NOT NULL DEFAULT '{}'::text[],
  "reason"             text,
  "filed_by"           text NOT NULL DEFAULT 'refusal',
  "status"             text NOT NULL DEFAULT 'open',
  "decided_by_user_id" text,
  "decided_at"         timestamp with time zone,
  "created_at"         timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"         timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "access_requests_open_key_uidx"
  ON "access_requests" ("api_key_id") WHERE "status" = 'open';
CREATE INDEX IF NOT EXISTS "access_requests_status_idx"
  ON "access_requests" ("status", "updated_at");
