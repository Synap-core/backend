-- 0588: a made page shared privately with ONE named person (audience 'person').
--
-- A `person` row is a publication without the public part: the same pinned
-- version, the same frozen snapshot, the same permanent revoke, but it opens
-- for one signed-in account instead of for whoever holds a link. It never has
-- a token. The document read floor does not know these rows: the person reads
-- the frozen copy through `shares.openPage` and nothing else.
--
--   grantee_email   the invited address, lower-cased. Never changes.
--   grantee_user_id the account that accepted. NULL until then, set ONCE.
--
-- Additive and idempotent: columns and indexes are IF NOT EXISTS, the CHECKs
-- are dropped and re-added under one name, the function is CREATE OR REPLACE.
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "grantee_user_id" text;
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "grantee_email" text;

DO $$
BEGIN
  ALTER TABLE "resource_shares" DROP CONSTRAINT IF EXISTS "resource_shares_audience_check";
  ALTER TABLE "resource_shares" ADD CONSTRAINT "resource_shares_audience_check"
    CHECK ("audience" IN ('link', 'public', 'person'));

  -- As 0276, plus: a `person` row may be published, and then it always has a
  -- pin. Every operand is a NOT NULL boolean, so UNKNOWN can never pass.
  ALTER TABLE "resource_shares" DROP CONSTRAINT IF EXISTS "resource_shares_published_check";
  ALTER TABLE "resource_shares" ADD CONSTRAINT "resource_shares_published_check"
    CHECK ("state" = 'draft'
           OR ("audience" IN ('public', 'person')
               AND "published_at" IS NOT NULL
               AND jsonb_typeof("published_properties") IS NOT DISTINCT FROM 'object'
               AND ("audience" = 'public'
                    OR "published_document_version_id" IS NOT NULL)));

  -- A `person` row names a document in a space and an address, and can never
  -- be reached by a token or through a site. Any other row names no person.
  ALTER TABLE "resource_shares" DROP CONSTRAINT IF EXISTS "resource_shares_person_check";
  ALTER TABLE "resource_shares" ADD CONSTRAINT "resource_shares_person_check"
    CHECK (CASE WHEN "audience" = 'person'
                THEN "resource_type" = 'document'
                     AND "workspace_id" IS NOT NULL
                     AND "grantee_email" IS NOT NULL
                     AND "grantee_email" = lower("grantee_email")
                     AND "token_hash" IS NULL
                     AND "site_share_id" IS NULL
                     AND "public_id" IS NULL
                ELSE "grantee_email" IS NULL AND "grantee_user_id" IS NULL
           END);
END $$;

-- One live share per page and address, and per page and account.
CREATE UNIQUE INDEX IF NOT EXISTS "resource_shares_live_person_email_uidx"
  ON "resource_shares" ("resource_id", "grantee_email")
  WHERE "audience" = 'person' AND "revoked_at" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "resource_shares_live_person_user_uidx"
  ON "resource_shares" ("resource_id", "grantee_user_id")
  WHERE "audience" = 'person' AND "revoked_at" IS NULL AND "grantee_user_id" IS NOT NULL;
-- "Was this account ever sent a page?" (`podPageRecipientWhere`).
CREATE INDEX IF NOT EXISTS "resource_shares_grantee_user_id_idx"
  ON "resource_shares" ("grantee_user_id") WHERE "grantee_user_id" IS NOT NULL;

-- REVOKE IS PERMANENT, extended. Same function as 0336 plus:
--   - both grantee columns are frozen on a revoked row;
--   - on any row the address never changes and the account is set once, so a
--     share can never be re-pointed at somebody else.
CREATE OR REPLACE FUNCTION "resource_shares_revoke_is_permanent"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."revoked_at" IS NOT NULL AND (
       NEW."revoked_at"                 IS DISTINCT FROM OLD."revoked_at"
    OR NEW."state"                      IS DISTINCT FROM OLD."state"
    OR NEW."token_hash"                 IS DISTINCT FROM OLD."token_hash"
    OR NEW."expires_at"                 IS DISTINCT FROM OLD."expires_at"
    OR NEW."audience"                   IS DISTINCT FROM OLD."audience"
    OR NEW."anchor_project_id"          IS DISTINCT FROM OLD."anchor_project_id"
    OR NEW."resource_id"                IS DISTINCT FROM OLD."resource_id"
    OR NEW."published_at"               IS DISTINCT FROM OLD."published_at"
    OR (NEW."published_document_version_id" IS DISTINCT FROM OLD."published_document_version_id"
        AND NEW."published_document_version_id" IS NOT NULL)
    OR NEW."published_properties"       IS DISTINCT FROM OLD."published_properties"
    OR NEW."site_share_id"              IS DISTINCT FROM OLD."site_share_id"
    OR NEW."site_config"                IS DISTINCT FROM OLD."site_config"
    OR NEW."public_id"                  IS DISTINCT FROM OLD."public_id"
    OR NEW."public_slug"                IS DISTINCT FROM OLD."public_slug"
    OR NEW."published_collection"       IS DISTINCT FROM OLD."published_collection"
    OR NEW."grantee_user_id"            IS DISTINCT FROM OLD."grantee_user_id"
    OR NEW."grantee_email"              IS DISTINCT FROM OLD."grantee_email"
  ) THEN
    RAISE EXCEPTION 'resource_shares %: revocation is permanent', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."public_id" IS NOT NULL
     AND NEW."public_id" IS DISTINCT FROM OLD."public_id" THEN
    RAISE EXCEPTION 'resource_shares %: a public id never changes', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."grantee_email" IS DISTINCT FROM OLD."grantee_email"
     OR (OLD."grantee_user_id" IS NOT NULL
         AND NEW."grantee_user_id" IS DISTINCT FROM OLD."grantee_user_id") THEN
    RAISE EXCEPTION 'resource_shares %: the person a page is shared with never changes', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."revoked_at" IS NULL
     AND NEW."state" = 'published'
     AND OLD."published_document_version_id" IS NOT NULL
     AND NEW."published_document_version_id" IS NULL THEN
    RAISE EXCEPTION 'resource_shares %: a live publication cannot lose its pinned document version', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
