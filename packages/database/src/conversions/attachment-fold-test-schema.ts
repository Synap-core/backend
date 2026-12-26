/**
 * TEST SUPPORT — the tables and columns `foldAnchorsIntoAttachments` (Surfaces
 * P3, `p3.surfaces.*`; lane H3, `h3.surfaces.scope-home` and `h3.surfaces.scope-home-link`) and `declareCellReads` (`d1.surfaces.cell-reads`) read and write, for the conversion PGlite harnesses
 * that hand-write their schema and run those ops. Additive and idempotent, like
 * `LIFECYCLE_PROJECTION_TEST_SCHEMA`: append it; a table or column the harness
 * already has is left as it is.
 */
export const ATTACHMENT_FOLD_TEST_SCHEMA = `
CREATE TABLE IF NOT EXISTS entities (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE entities ADD COLUMN IF NOT EXISTS user_id text;
ALTER TABLE entities ADD COLUMN IF NOT EXISTS workspace_id uuid;
ALTER TABLE entities ADD COLUMN IF NOT EXISTS home_workspace_id uuid;
ALTER TABLE entities ADD COLUMN IF NOT EXISTS system_data jsonb NOT NULL DEFAULT '{}';
ALTER TABLE entities ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE TABLE IF NOT EXISTS views (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE IF NOT EXISTS playbooks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid);
CREATE TABLE IF NOT EXISTS renderer_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_kind text NOT NULL DEFAULT 'pod',
  workspace_id uuid,
  subject_kind text NOT NULL,
  subject_id text,
  content_kind text NOT NULL DEFAULT 'entity-detail',
  surface text NOT NULL DEFAULT 'app',
  ref jsonb NOT NULL,
  created_by text NOT NULL,
  revoked_at timestamptz
);
CREATE TABLE IF NOT EXISTS relations (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE relations ADD COLUMN IF NOT EXISTS user_id text;
ALTER TABLE relations ADD COLUMN IF NOT EXISTS source_kind text NOT NULL DEFAULT 'entity';
ALTER TABLE relations ADD COLUMN IF NOT EXISTS source_cell_id uuid;
ALTER TABLE relations ADD COLUMN IF NOT EXISTS target_entity_id uuid;
ALTER TABLE relations ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
CREATE TABLE IF NOT EXISTS cell_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  user_id text NOT NULL,
  cell_type text NOT NULL,
  config jsonb NOT NULL DEFAULT '{}',
  name text,
  created_by_kind text NOT NULL DEFAULT 'user',
  trust_level text NOT NULL DEFAULT 'trusted'
);
CREATE TABLE IF NOT EXISTS links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid,
  from_type text NOT NULL,
  from_id text NOT NULL,
  to_type text NOT NULL,
  to_id text NOT NULL,
  link_type text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'active',
  updated_at timestamptz DEFAULT now(),
  released_at timestamptz,
  released_by text,
  release_reason text,
  settled jsonb,
  replaced_by_link_id uuid,
  valid_from timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_links_unique_edge
  ON links (from_type, from_id, to_type, to_id, link_type);
ALTER TABLE renderer_bindings ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
CREATE TABLE IF NOT EXISTS workspaces (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS owner_id text NOT NULL DEFAULT 'system';
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS settings jsonb DEFAULT '{}';
CREATE TABLE IF NOT EXISTS projects (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE projects ADD COLUMN IF NOT EXISTS workspace_id uuid;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS user_id text;
CREATE TABLE IF NOT EXISTS documents (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE documents ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS user_id text;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS workspace_id uuid;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS title text;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS type text;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS storage_url text;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS storage_key text;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS size integer NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS mime_type text;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS metadata jsonb;
CREATE TABLE IF NOT EXISTS widget_definitions (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE widget_definitions ADD COLUMN IF NOT EXISTS type_key text;
ALTER TABLE widget_definitions ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE widget_definitions ADD COLUMN IF NOT EXISTS workspace_id uuid;
ALTER TABLE widget_definitions ADD COLUMN IF NOT EXISTS renderer_type text NOT NULL DEFAULT 'builtin';
ALTER TABLE widget_definitions ADD COLUMN IF NOT EXISTS renderer_source text;
ALTER TABLE widget_definitions ADD COLUMN IF NOT EXISTS reads jsonb;
CREATE TABLE IF NOT EXISTS frame_read_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at timestamptz NOT NULL DEFAULT now(),
  workspace_id uuid,
  surface_kind text NOT NULL,
  surface_key text NOT NULL,
  op text NOT NULL,
  allowed boolean NOT NULL,
  declared boolean NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "timestamp" timestamptz NOT NULL DEFAULT now(),
  type text NOT NULL,
  subject_id text NOT NULL,
  subject_type text NOT NULL,
  data jsonb NOT NULL,
  metadata jsonb,
  source text DEFAULT 'api',
  user_id text NOT NULL
);
`;
