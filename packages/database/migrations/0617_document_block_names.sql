-- Migration: 0617_document_block_names.sql
--
-- The lasting names of a markdown document's paragraphs, kept beside the
-- document and never inside its text. One row per document: the names of a
-- text are only true together. It holds no text, only a name and a hash per
-- paragraph.
--
-- Filled by the save itself (packages/database utils/keep-block-names.ts): a
-- document already here gets its row at its first change, so nothing is
-- written now. Nothing reads the names yet. Additive and idempotent. Also in
-- 0000_baseline_schema.sql and schema-coherence.ts.

CREATE TABLE IF NOT EXISTS "document_block_names" (
  "document_id"      uuid        PRIMARY KEY REFERENCES "documents"("id") ON DELETE CASCADE,
  "content_revision" integer     NOT NULL,
  "content_checksum" text        NOT NULL,
  "blocks"           jsonb       NOT NULL,
  "retired"          jsonb       NOT NULL DEFAULT '[]'::jsonb,
  "updated_at"       timestamptz NOT NULL DEFAULT now()
);
