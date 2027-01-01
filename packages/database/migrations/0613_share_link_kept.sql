-- 0613: A PUBLIC LINK CAN BE COPIED AGAIN.
--
-- `token_hash` stays the only thing a public read looks a token up by. The
-- token itself is now also kept, ENCRYPTED (the field-crypto door), so whoever
-- may stop a public link can copy it again. SYNAP_FIELD_KEYS binds the value to
-- its row; SYNAP_SERVICE_ENCRYPTION_KEY alone keeps the older format, which does
-- not, so the reader checks the opened token against `token_hash`. NULL when the
-- pod has neither key, and for every link made before this: those were handed
-- out once and are not filled in.
ALTER TABLE "resource_shares" ADD COLUMN IF NOT EXISTS "token_encrypted" text;

-- REVOKE IS PERMANENT, extended. Same function as 0588 plus: whatever writes a
-- revocation, the kept token goes with it; and one kept for an earlier token
-- goes when the token changes.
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
  IF NEW."revoked_at" IS NOT NULL
     OR (NEW."token_hash" IS DISTINCT FROM OLD."token_hash"
         AND NEW."token_encrypted" IS NOT DISTINCT FROM OLD."token_encrypted") THEN
    NEW."token_encrypted" := NULL;
  END IF;
  RETURN NEW;
END;
$$;
