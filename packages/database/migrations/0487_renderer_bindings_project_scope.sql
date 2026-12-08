-- 0487 — renderer bindings gain a PROJECT scope (founder, 7 Dec 2026: a look
-- can be set for me, a project, a space or the pod, and inside a project the
-- project's choice beats the space's). The ladder becomes
--   user·object → user·kind → project·object → project·kind
--   → workspace·object → workspace·kind → pod·object → pod·kind
-- and the two project rungs answer only when the host passes a project the
-- caller can read (`getEffectiveRenderers`' `projectId`). Without a project
-- context resolution is unchanged.
--
-- 1. `renderer_binding_scope` gains `project`.
-- 2. `project_id` names the project a project row belongs to; a deleted
--    project's looks go with it (ON DELETE CASCADE), as a workspace's do.
-- 3. The scope-owner CHECK requires `project_id` on a project row.
-- 4. `project_id` joins the active-unique key: without it two projects'
--    whole-kind rows (both with NULL user and workspace) would collide.
-- 5. An index on `project_id` for the cascade and a project's looks.
--
-- TRANSACTION NOTE: as 0330, 0427, 0430 and 0467 — `ALTER TYPE … ADD VALUE`
-- is legal inside the migration transaction on Postgres 12+ when the new
-- value is not USED in it. The CHECK below therefore compares
-- `scope_kind::text = 'project'`: a text comparison, not the enum literal.

ALTER TYPE renderer_binding_scope ADD VALUE IF NOT EXISTS 'project';

ALTER TABLE "renderer_bindings"
  ADD COLUMN IF NOT EXISTS "project_id" uuid;

DO $$ BEGIN
  ALTER TABLE "renderer_bindings"
    ADD CONSTRAINT "renderer_bindings_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "renderer_bindings"
  DROP CONSTRAINT IF EXISTS "renderer_bindings_scope_owner_check";
ALTER TABLE "renderer_bindings"
  ADD CONSTRAINT "renderer_bindings_scope_owner_check"
  CHECK (
    (scope_kind = 'user'      AND user_id IS NOT NULL) OR
    (scope_kind = 'workspace' AND workspace_id IS NOT NULL) OR
    (scope_kind::text = 'project' AND project_id IS NOT NULL) OR
    (scope_kind = 'pod')
  );

DROP INDEX IF EXISTS "renderer_bindings_active_unique";

CREATE UNIQUE INDEX IF NOT EXISTS "renderer_bindings_active_unique"
  ON "renderer_bindings" (
    "scope_kind",
    coalesce("user_id", ''),
    coalesce("workspace_id"::text, ''),
    coalesce("project_id"::text, ''),
    "subject_kind",
    coalesce("subject_id", ''),
    "content_kind",
    "surface"
  )
  WHERE "revoked_at" IS NULL;

CREATE INDEX IF NOT EXISTS "renderer_bindings_project_idx"
  ON "renderer_bindings" ("project_id")
  WHERE "project_id" IS NOT NULL;
