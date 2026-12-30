-- 0601: a COPY OF A VIEW shared privately with one named person.
--
-- The same `person` row as a made page (0588), for `resource_type = 'view'`.
-- Two differences, both held here:
--
--   published_document_version_id  always NULL: a view has no version. What the
--       person reads is the frozen rows in `published_properties`.
--   workspace_id                   always NULL: the frozen rows are what the
--       SHARER could see, which a member of the view's space may not. A row in
--       no space is read by its creator only (the access registry's rule).
--
-- Only two CHECKs change; every document row keeps 0588's rule. Idempotent.
DO $$
BEGIN
  ALTER TABLE "resource_shares" DROP CONSTRAINT IF EXISTS "resource_shares_published_check";
  ALTER TABLE "resource_shares" ADD CONSTRAINT "resource_shares_published_check"
    CHECK ("state" = 'draft'
           OR ("audience" IN ('public', 'person')
               AND "published_at" IS NOT NULL
               AND jsonb_typeof("published_properties") IS NOT DISTINCT FROM 'object'
               AND ("audience" = 'public'
                    OR "resource_type" = 'view'
                    OR "published_document_version_id" IS NOT NULL)));

  ALTER TABLE "resource_shares" DROP CONSTRAINT IF EXISTS "resource_shares_person_check";
  ALTER TABLE "resource_shares" ADD CONSTRAINT "resource_shares_person_check"
    CHECK (CASE WHEN "audience" = 'person'
                THEN (("resource_type" = 'document' AND "workspace_id" IS NOT NULL)
                      OR ("resource_type" = 'view'
                          AND "workspace_id" IS NULL
                          AND "published_document_version_id" IS NULL))
                     AND "grantee_email" IS NOT NULL
                     AND "grantee_email" = lower("grantee_email")
                     AND "token_hash" IS NULL
                     AND "site_share_id" IS NULL
                     AND "public_id" IS NULL
                ELSE "grantee_email" IS NULL AND "grantee_user_id" IS NULL
           END);
END $$;
