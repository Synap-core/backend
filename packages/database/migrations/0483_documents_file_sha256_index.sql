-- 0483: the per-person bytes ledger, indexed.
--
-- The one door for outside media (`services/media-copy/hold-external-media.ts`)
-- and the Library media copy both ask, before they store anything, "does this
-- person already hold these exact bytes?": `documents.metadata
-- #>> '{intakeSource,fileSha256}'` (the sha256 of the stored bytes, stamped by
-- every door that stores outside bytes), floored on `user_id`, live rows only
-- (`findStoredDocumentBySha256`, `findHeldFileBySha256` in
-- services/intake/known-source-hashes.ts). Until now that was a per-person
-- scan of every document jsonb; a capability that hands back four pictures
-- asks it four times per run.
--
-- The expression is the exact one the readers render (`fileHashExpr`):
-- Postgres uses an expression index only when the query names the same
-- expression. Change both together.
--
-- Plain CREATE INDEX (not CONCURRENTLY: the runner wraps each migration in a
-- transaction); it holds a write lock on `documents` while it builds.
-- Idempotent.

CREATE INDEX IF NOT EXISTS "documents_user_file_sha256_idx"
  ON "documents" ("user_id", (("metadata" #>> '{intakeSource,fileSha256}')))
  WHERE "deleted_at" IS NULL;
