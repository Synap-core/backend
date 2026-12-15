-- 0529: an invite can seat a person as a GUEST of one project (Share slice 2:
-- share one document with a person by email, session 6ca57437).
--
--   invites.type = 'project' (no constraint lists the types: the type is
--     declared in the drizzle schema, `'workspace' | 'pod' | 'project'`).
--   invites.project_id     — the anchor project the guest seat is on. Set only
--     for a project invite. Its foreign key (ON DELETE CASCADE: a deleted
--     project takes its open invites) is added by name below, not inline:
--     the 0000 baseline adds the bare column before `projects` exists (0151),
--     so an inline REFERENCES would be skipped on a fresh pod.
--   invites.resource_type / resource_id — the record the share names (a
--     document, an entity or a view), where the guest lands once seated. What
--     the guest may READ is decided by the exposure floor (the `visible_to`
--     edge the share door wrote), never by these columns.
--
-- Written only by the share door (`shareResource` → `applyShare`,
-- packages/api/src/services/sharing/share-service.ts); spent by the one accept
-- door. Expiry is the invites' own `expires_at` (7 days).
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "project_id" uuid;
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "resource_type" text;
ALTER TABLE "invites" ADD COLUMN IF NOT EXISTS "resource_id" uuid;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'invites_project_id_projects_id_fk'
  ) THEN
    ALTER TABLE "invites"
      ADD CONSTRAINT "invites_project_id_projects_id_fk"
      FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;
  END IF;
END $$;
-- The People list of a project (`listShares`) and the "already invited" check
-- read the open invites of one project.
CREATE INDEX IF NOT EXISTS "invites_project_id_idx"
  ON "invites" ("project_id") WHERE "project_id" IS NOT NULL;
