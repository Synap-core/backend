-- 0600: what a person edits when a document's body is only its printed result.
--
-- A deck of slides is saved as a structure (each object's place, size, angle
-- and words); its HTML body is written from it at every save, in the same
-- transaction (`claimDocumentRevision`). The version row keeps the structure
-- that stood with its body, so a restore brings both back.
--
-- NULL everywhere until somebody edits slides by hand: nothing to backfill.

ALTER TABLE documents ADD COLUMN IF NOT EXISTS structure jsonb;
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS structure jsonb;
