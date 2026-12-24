-- 0483: the one door for outside media's bytes ledger, indexed.
--
-- The one door for outside media (`services/media-copy/hold-external-media.ts`)
-- asks, before it mints a file, "does this person already hold these exact
-- bytes as a file?": `documents.metadata #>> '{heldMedia,sha256}'` (the
-- sha256 of the stored bytes, stamped by the door's byte layer
-- `acquire-media-bytes.ts` on every document it stores for a new file),
-- floored on `user_id`, live rows only (`findHeldFileBySha256` in
-- services/intake/known-source-hashes.ts). Without the index that is a
-- per-person scan of every document jsonb; a capability that hands back four
-- pictures asks it four times per run.
--
-- Its own key, never `intakeSource` (which means "a run's capture": the
-- captures reads and the staged-blob discard key on it). The Library media
-- copy keeps its own `intakeSource.fileSha256` ledger, unindexed as before.
--
-- The expression is the exact one the reader renders (`heldFileHashExpr`,
-- the path as a literal): Postgres uses an expression index only when the
-- query names the same expression. Change both together (the door's PGlite
-- test pins both migration texts against the rendered query).
--
-- Plain CREATE INDEX (not CONCURRENTLY: the runner wraps each migration in a
-- transaction); it holds a write lock on `documents` while it builds.
-- Idempotent.

CREATE INDEX IF NOT EXISTS "documents_user_held_media_sha256_idx"
  ON "documents" ("user_id", (("metadata" #>> '{heldMedia,sha256}')))
  WHERE "deleted_at" IS NULL;
