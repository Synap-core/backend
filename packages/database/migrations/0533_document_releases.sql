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

-- NEGATIVE CONTROL: every guard (CHECKs, unique index, both triggers) removed; columns kept.
