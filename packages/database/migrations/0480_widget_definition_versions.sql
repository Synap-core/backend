-- 0480_widget_definition_versions
--
-- Every kept version of a cell definition (founder decision, 6 Dec 2026, cell
-- page plan 98b7dd37 rev 5; cell map 96e557eb slice V1). Before this a write
-- overwrote the one `widget_definitions` row and nothing kept the earlier
-- source.
--
--  - `widget_definition_versions`: one row per (cell, version), written by
--    `defineCell` in the same transaction as the write it records. Append-only:
--    a version is never updated or deleted. Shape copied from
--    `playbook_versions` (0416).
--  - `widget_definitions.live_version`: the kept version the row holds now.
--    NULL = none describes it (a row replicated from another pod: sync clears
--    it, as it clears `content_sha256`).
--
-- No `draft` / `proposed` status row is written (same decision): a proposed
-- cell stays a pending `cell/define` proposal.
--
-- BACKFILL: each existing row's CURRENT definition is kept as version 1 and
-- the row points at it. Earlier sources were never kept. `definition` keys are
-- the camelCase field names of `CELL_VERSION_FIELDS` (@synap/api
-- services/cells/cell-versions.ts); `cell-versions.pglite.test.ts` pins the
-- two together.
--
-- No foreign key, as for playbook versions: a kept version outlives any later
-- cleanup of the cell row.
--
-- Fresh installs also get the table and column from 0000_baseline_schema.sql.
-- Re-runnable: IF NOT EXISTS, and the backfill keeps only rows with no version.

ALTER TABLE "widget_definitions" ADD COLUMN IF NOT EXISTS "live_version" integer;

CREATE TABLE IF NOT EXISTS "widget_definition_versions" (
  "widget_definition_id" uuid        NOT NULL,
  "version"              integer     NOT NULL,
  "definition"           jsonb       NOT NULL,
  "content_sha256"       text,
  "created_by"           text,
  "proposal_id"          uuid,
  "created_at"           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("widget_definition_id", "version")
);

WITH kept AS (
  INSERT INTO "widget_definition_versions"
    ("widget_definition_id", "version", "definition", "content_sha256", "created_by", "created_at")
  SELECT
    w."id",
    1,
    jsonb_build_object(
      'name', w."name",
      'description', w."description",
      'icon', w."icon",
      'category', w."category",
      'rendererType', w."renderer_type",
      'rendererSource', w."renderer_source",
      'deps', w."deps",
      'externalHosts', w."external_hosts",
      'configSchema', w."config_schema",
      'defaultConfig', w."default_config",
      'defaultSize', w."default_size",
      'minSize', w."min_size",
      'contentKind', w."content_kind",
      'viewRendererViewTypes', w."view_renderer_view_types",
      'reads', w."reads",
      'writes', w."writes",
      'fallback', w."fallback",
      'placements', w."placements",
      'anchorKinds', w."anchor_kinds",
      'version', w."version",
      'contentSha256', w."content_sha256"
    ),
    w."content_sha256",
    NULL,
    w."updated_at"
  FROM "widget_definitions" w
  WHERE w."live_version" IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM "widget_definition_versions" v
      WHERE v."widget_definition_id" = w."id"
    )
  ON CONFLICT ("widget_definition_id", "version") DO NOTHING
  RETURNING "widget_definition_id"
)
-- Only the rows this run kept point at their version 1: a re-run keeps
-- nothing and moves no pointer.
UPDATE "widget_definitions" w
  SET "live_version" = 1
  FROM kept
  WHERE w."id" = kept."widget_definition_id";
