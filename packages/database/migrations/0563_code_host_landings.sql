-- Migration: 0563_code_host_landings.sql
--
-- Where one person's GitHub installation brings its facts (Sources, slice
-- BE5): the space they chose on the GitHub account page in pod admin. The
-- installation itself lives on the Control Plane (its verified code-host
-- record); the pod keeps only this choice, one row per person x installation.
-- No row = no space chosen yet.
--
-- Written only by `setCodeHostLanding` (packages/api, services/github/
-- code-host-landing.ts: the installation must be the caller's, and the caller
-- must be able to write in the space); read by `connectors.sources`.
--
-- Additive and idempotent. Also in 0000_baseline_schema.sql and
-- schema-coherence.ts.

CREATE TABLE IF NOT EXISTS "code_host_landings" (
  "user_id"         text NOT NULL,
  "installation_id" text NOT NULL,
  "workspace_id"    uuid NOT NULL,
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "updated_at"      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "code_host_landings_pk" PRIMARY KEY ("user_id", "installation_id")
);

CREATE INDEX IF NOT EXISTS "code_host_landings_workspace_idx"
  ON "code_host_landings" ("workspace_id");

-- A space that is deleted takes its landings with it (the page then asks
-- again). Guarded by to_regclass: the migration tests run slices on a partial
-- schema with no workspaces table.
DO $$
BEGIN
  IF to_regclass('workspaces') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'code_host_landings_workspace_id_workspaces_id_fk'
  ) THEN
    ALTER TABLE "code_host_landings"
      ADD CONSTRAINT "code_host_landings_workspace_id_workspaces_id_fk"
      FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;
  END IF;
END $$;
