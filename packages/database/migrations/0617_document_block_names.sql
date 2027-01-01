-- Test-first draft: not idempotent, and the row outlives its document.
CREATE TABLE "document_block_names" (
  "document_id"      uuid        PRIMARY KEY REFERENCES "documents"("id"),
  "content_revision" integer     NOT NULL,
  "content_checksum" text        NOT NULL,
  "blocks"           jsonb       NOT NULL,
  "retired"          jsonb       NOT NULL DEFAULT '[]'::jsonb,
  "updated_at"       timestamptz NOT NULL DEFAULT now()
);
