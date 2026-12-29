-- 0597 — Team roles: a role in the Roles list (`grant_roles`) that a person's
-- seat points to (founder, 29 Dec 2026: "we just give roles, and anyone can
-- create its own role, and our templates should give roles too"). Design: pod
-- document 0c7c93e2 ("Team roles that anyone can make and templates can ship").
--
-- ONE Roles list. A team role is a `grant_roles` row with `for_people`. A key
-- minted from any role still gets a COPY (`grants.role_id` is lineage); a
-- person's seat points to the LIVE row (`team_role_id`).
--
-- grant_roles gains:
--   for_people    — a role given to people (a team role).
--   system_key    — one of the five rows every pod has (owner, admin, editor,
--                   viewer, member); NULL for any other role. Unique.
--   base          — the member role (owner, admin, editor, viewer) the role
--                   sits on: the lowest whose permissions cover the role's,
--                   derived on save (`teamRoleBase`). Giving the role writes it
--                   into the seat's `role`, so every existing role check reads
--                   the seat as before.
--   acts          — the role's answers per act, `{"record.delete": "never"}`;
--                   an act it does not name takes its base's default.
--   cannot_see    — fields the role never sees (`kind.field`). Unused yet.
--   template_slug, template_key — the template and its role key, for a role
--                   a template ships. Unused yet.
--   came_from     — `system`, `template` or `person`.
-- workspace_members, project_members and pod_members gain `team_role_id`:
-- NULL = the seat holds the system row of its `role`.
--
-- The five system rows are seeded with permissions = `memberRolePermissions`
-- of their key (`@synap-core/types/grants`, member-roles.ts) as of this
-- migration; `migrations-0597.pglite.test.ts` pins the two equal. An existing
-- ACTIVE pod role named like one of them (case and outer spaces ignored) is
-- renamed first, as 0505 did: " (2)", " (3)"… skipping a taken name.
--
-- Acts of the system rows: Editor asks first for deleting; Member goes ahead
-- for the four interaction acts (message.post, comment.create, session.start,
-- ask.answer; `systemRoleActs`), which its base Viewer never does (founder,
-- 29 Dec 2026: viewer can only view, member can interact). That is a
-- behaviour change for a space viewer, who could post and comment on read
-- access alone. No seat points anywhere yet. Fresh installs also get the columns from
-- 0000_baseline_schema.sql. Re-runnable: IF NOT EXISTS, ON CONFLICT.

ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "for_people" boolean NOT NULL DEFAULT false;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "system_key" text;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "base" text;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "acts" jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "cannot_see" text[];
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "template_slug" text;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "template_key" text;
ALTER TABLE "grant_roles" ADD COLUMN IF NOT EXISTS "came_from" text;

CREATE UNIQUE INDEX IF NOT EXISTS "grant_roles_system_key_uniq"
  ON "grant_roles" ("system_key");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'grant_roles_system_key_check'
  ) THEN
    ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_system_key_check"
      CHECK ("system_key" IS NULL OR (
        "system_key" IN ('owner', 'admin', 'editor', 'viewer', 'member')
        AND "for_people" AND "scope" = 'pod'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'grant_roles_base_check'
  ) THEN
    ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_base_check"
      CHECK (("for_people" AND "base" IS NOT NULL
              AND "base" IN ('owner', 'admin', 'editor', 'viewer'))
             OR (NOT "for_people" AND "base" IS NULL));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'grant_roles_came_from_check'
  ) THEN
    ALTER TABLE "grant_roles" ADD CONSTRAINT "grant_roles_came_from_check"
      CHECK ("came_from" IS NULL OR "came_from" IN ('system', 'template', 'person'));
  END IF;
END $$;

-- A seat points to the live role. Deleting the row (nothing does: roles are
-- archived) leaves the seat on the system row of its role.
ALTER TABLE "workspace_members" ADD COLUMN IF NOT EXISTS "team_role_id" uuid
  REFERENCES "grant_roles"("id") ON DELETE SET NULL;
ALTER TABLE "project_members" ADD COLUMN IF NOT EXISTS "team_role_id" uuid
  REFERENCES "grant_roles"("id") ON DELETE SET NULL;
ALTER TABLE "pod_members" ADD COLUMN IF NOT EXISTS "team_role_id" uuid
  REFERENCES "grant_roles"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "workspace_members_team_role_idx"
  ON "workspace_members" ("team_role_id") WHERE "team_role_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "project_members_team_role_idx"
  ON "project_members" ("team_role_id") WHERE "team_role_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "pod_members_team_role_idx"
  ON "pod_members" ("team_role_id") WHERE "team_role_id" IS NOT NULL;

-- An active pod role that already uses a system row's name keeps its content
-- under a free suffixed name (not a system row: those are seeded below).
DO $$
DECLARE
  r record;
  n integer;
  candidate text;
BEGIN
  FOR r IN
    SELECT id, name FROM "grant_roles"
     WHERE "scope" = 'pod' AND "archived_at" IS NULL AND "system_key" IS NULL
       AND lower(btrim("name")) IN ('owner', 'admin', 'editor', 'viewer', 'member')
     ORDER BY created_at, id
  LOOP
    n := 2;
    LOOP
      candidate := btrim(r.name) || ' (' || n || ')';
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM "grant_roles"
         WHERE "scope" = 'pod' AND "archived_at" IS NULL
           AND lower(btrim(name)) = lower(candidate)
      );
      n := n + 1;
    END LOOP;
    UPDATE "grant_roles" SET "name" = candidate, "updated_at" = now()
      WHERE id = r.id;
  END LOOP;
END $$;

INSERT INTO "grant_roles"
  ("scope", "user_id", "name", "description", "permissions", "for_people",
   "system_key", "base", "acts", "came_from")
VALUES
  ('pod', NULL, 'Owner', 'Everything, everywhere they hold it. Never limited.',
   ARRAY['*']::text[], true, 'owner', 'owner', '{}'::jsonb, 'system'),
  ('pod', NULL, 'Admin', 'Everything, and manages the people and the settings.',
   ARRAY['*']::text[], true, 'admin', 'admin', '{}'::jsonb, 'system'),
  ('pod', NULL, 'Editor', 'Sees and changes everything but secrets.',
   ARRAY['entity.*.read','entity.*.create','entity.*.update','document.read','document.create','document.update','view.read','view.create','view.update','relation.read','relation.create','relation.update','project.read','project.create','project.update','session.read','session.create','session.update','proposal.read','channel.read','channel.create','automation.read','automation.create','automation.update','playbook.read','playbook.create','playbook.update','event.read','event.create','agent.read','agent.update','skill.read','skill.create','skill.update','tool.read','tool.create','tool.update','installation.read','preference.read','preference.update','facet.read','facet.create','facet.update','track.read','track.create','track.update','artifact.read','cell.read','library.read','feed.read','link.read','notification.read','inbox.read','command.read','source.read','messaging.read','relation_def.read','renderer.read','role.read','share.read','profile.create','profile.read','profile.update','property_def.create','property_def.read','property_def.update','entity.*.delete']::text[],
   true, 'editor', 'editor', '{"record.delete": "asks_first"}'::jsonb, 'system'),
  ('pod', NULL, 'Viewer', 'Sees everything but secrets, changes nothing.',
   ARRAY['entity.*.read','document.read','view.read','relation.read','project.read','session.read','proposal.read','channel.read','automation.read','playbook.read','event.read','agent.read','skill.read','tool.read','installation.read','preference.read','facet.read','track.read','artifact.read','cell.read','library.read','feed.read','link.read','notification.read','inbox.read','command.read','source.read','messaging.read','relation_def.read','renderer.read','role.read','share.read','profile.read','property_def.read']::text[],
   true, 'viewer', 'viewer', '{}'::jsonb, 'system'),
  ('pod', NULL, 'Member', 'On the pod with no role of their own: sees, and takes part (posts, comments, starts sessions, answers), changes no record.',
   ARRAY['entity.*.read','document.read','view.read','relation.read','project.read','session.read','proposal.read','channel.read','automation.read','playbook.read','event.read','agent.read','skill.read','tool.read','installation.read','preference.read','facet.read','track.read','artifact.read','cell.read','library.read','feed.read','link.read','notification.read','inbox.read','command.read','source.read','messaging.read','relation_def.read','renderer.read','role.read','share.read','profile.read','property_def.read']::text[],
   true, 'member', 'viewer',
   '{"message.post": "goes_ahead", "comment.create": "goes_ahead", "session.start": "goes_ahead", "ask.answer": "goes_ahead"}'::jsonb, 'system')
ON CONFLICT ("system_key") DO NOTHING;
