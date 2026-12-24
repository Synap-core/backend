-- 0482_widget_definition_version_drafts
--
-- Draft cell versions (founder decisions 6-7 Dec 2026, cell page plan 98b7dd37
-- rev 5, cell map 96e557eb slice V3). A draft is a kept version that is NOT
-- live: it is saved beside the live one, the cell row and its pointer
-- (`widget_definitions.live_version`) stay as they are, and only an owner or
-- admin of the cell's space makes it live (`cells.versions.approve`, or the
-- approval of the `cell/define` proposal `cells.versions.sendForReview` files).
--
--  - `draft`: true for a version saved as a draft. Set once, at insert:
--    versions are only ever added, never updated. Every version kept before
--    this migration was made live by the write that recorded it: false.
--  - `approved_from`: on a version made live by approving a draft, the
--    draft's number. The draft itself stays a draft (append-only), so "was
--    this draft approved" is read from the live version that names it.
--
-- No backfill: every existing version is a live write (`draft` false) and
-- none was approved from a draft (`approved_from` NULL).
--
-- Fresh installs also get both columns from 0000_baseline_schema.sql.
-- Re-runnable: IF NOT EXISTS.

ALTER TABLE "widget_definition_versions"
  ADD COLUMN IF NOT EXISTS "draft" boolean NOT NULL DEFAULT false;

ALTER TABLE "widget_definition_versions"
  ADD COLUMN IF NOT EXISTS "approved_from" integer;
