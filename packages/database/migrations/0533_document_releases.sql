-- 0533 — document releases (versions plan b24e4f1a, Track 2 slice 1: schema only).
--
-- Additive + idempotent: every statement is IF NOT EXISTS / IF EXISTS, guarded
-- by pg_constraint, or CREATE OR REPLACE, so a second run is a no-op. Every new
-- column is NULLABLE and nothing is backfilled: every existing row reads as a
-- draft. No door writes these columns yet (the promote door is slice 3).
--
-- A release MARKS an existing `document_versions` row; it never adds one. A new
-- row would become the claim door's last row (claim-document-revision.ts),
-- miscredit the author and move `documents.current_version`, which every
-- pending proposal checks. So the release lives in columns of the row it marks.

-- 1. The release fields of a version row. `kind` NULL or 'draft' = a draft.
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "kind" text;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "release_number" integer;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "label" text;
-- The person who promoted it. No FK to users, like `author_id`: a release that
-- arrives from a peer names a user this pod may not have, and a users delete
-- turning it NULL would be refused by the trigger below anyway.
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "released_by" text;
ALTER TABLE "document_versions" ADD COLUMN IF NOT EXISTS "released_at" timestamp with time zone;

-- 2. The document's current release: the version ROW id, never a number.
--    (document_id, version) is NOT unique (the claim door fills holes, a
--    whiteboard snapshot writes version = current_version, sync stores
--    `version ?? 1`), so a number may name several rows.
--    NO foreign key, on purpose. A peer receives the document row
--    (/api/sync/receive-file, sync-push-files phase A) BEFORE its version rows
--    (/receive-file-version, phase B, which refuses a version whose document
--    does not exist yet), so on a peer the pointer arrives before the row it
--    names: an FK would refuse that document write. Moving the pointer back to
--    an older release (rollback) is allowed. A read resolves it by joining on
--    (id, document_id, kind = 'release') and treats a miss as "no release
--    here yet". What an FK would also have guarded is held below instead: a
--    released row cannot be deleted while its document exists (§4), and the
--    pointer can never name a row of ANOTHER document (§5).
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "released_version_id" uuid;

-- 3. Shape. Every operand is a NOT NULL boolean (COALESCE turns a NULL kind
--    into 'draft'), so a half-release can never pass on UNKNOWN.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_versions_kind_check') THEN
    ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_kind_check"
      CHECK ("kind" IS NULL OR "kind" IN ('draft', 'release'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_versions_release_number_check') THEN
    ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_release_number_check"
      CHECK ("release_number" IS NULL OR "release_number" > 0);
  END IF;
  -- A release carries its number, who promoted it and when; a draft carries
  -- none of the release fields (a label belongs to a release only).
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_versions_release_shape_check') THEN
    ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_release_shape_check"
      CHECK (CASE WHEN COALESCE("kind", 'draft') = 'release'
                  THEN "release_number" IS NOT NULL
                   AND "released_by" IS NOT NULL
                   AND "released_at" IS NOT NULL
                  ELSE "release_number" IS NULL
                   AND "label" IS NULL
                   AND "released_by" IS NULL
                   AND "released_at" IS NULL
             END);
  END IF;
END $$;

-- One release number per document. Drafts (NULL) repeat freely.
CREATE UNIQUE INDEX IF NOT EXISTS "document_versions_release_number_uidx"
  ON "document_versions" ("document_id", "release_number")
  WHERE "release_number" IS NOT NULL;

-- 4. A RELEASE IS PERMANENT. Once a row is a release, the whole row is frozen
--    (its release fields, and the content a pin serves), and it cannot be
--    deleted while its document exists. Marking a draft as a release is the
--    one allowed change. Deleting the DOCUMENT still cascades to its versions:
--    the cascade deletes the parent first, so the parent is gone when this
--    trigger runs for its rows. Precedent: 0276 §3.
CREATE OR REPLACE FUNCTION "document_versions_release_is_permanent"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."kind" IS DISTINCT FROM 'release' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'document_versions %: a release cannot be changed', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM "documents" WHERE "id" = OLD."document_id") THEN
    RAISE EXCEPTION 'document_versions %: a release cannot be deleted', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS "document_versions_release_is_permanent" ON "document_versions";
CREATE TRIGGER "document_versions_release_is_permanent"
  BEFORE UPDATE OR DELETE ON "document_versions"
  FOR EACH ROW EXECUTE FUNCTION "document_versions_release_is_permanent"();

-- 5. The pointer names a row of THIS document. Checked only when the row is
--    here (a peer may hold the pointer before the row, §2); fires only when a
--    write names the column with a value, so the content-write door's updates
--    (which never name it) pay nothing. Whether the row is a release is NOT
--    checked here: on a peer a release marked on an old row can arrive after
--    the pointer, and refusing the document write would stall sync. The read
--    checks it.
CREATE OR REPLACE FUNCTION "documents_released_version_same_document"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "document_versions"
     WHERE "id" = NEW."released_version_id"
       AND "document_id" <> NEW."id"
  ) THEN
    RAISE EXCEPTION 'documents %: the released version % belongs to another document',
      NEW."id", NEW."released_version_id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS "documents_released_version_same_document" ON "documents";
CREATE TRIGGER "documents_released_version_same_document"
  BEFORE INSERT OR UPDATE OF "released_version_id" ON "documents"
  FOR EACH ROW WHEN (NEW."released_version_id" IS NOT NULL)
  EXECUTE FUNCTION "documents_released_version_same_document"();
