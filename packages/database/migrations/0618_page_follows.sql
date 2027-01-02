-- 0618: what a made page remembers it shows.
--
-- A page or deck made from a document keeps a small record beside its
-- structure: which paragraph of the document each text shows, by the
-- paragraph's lasting name (0617), and the document version the words come
-- from. No text is in it. It is written and kept with every body, in the same
-- claim as the structure (`claimDocumentRevision`), and each version row keeps
-- the one that stood with its body, so a restore brings both back.
--
-- NULL everywhere until a page is made or saved: nothing to backfill. Nothing
-- reads it yet, and no read answers it. Additive and idempotent. Also in
-- 0000_baseline_schema.sql and schema-coherence.ts.

ALTER TABLE documents ADD COLUMN IF NOT EXISTS follows jsonb;
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS follows jsonb;
