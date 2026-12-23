-- 0566 — the pod's board is one PER PERSON; every other place keeps one
-- shared board (founder, 22 Dec 2026, plan "boards per place" S1).
--
-- 0166 made a marked scoped surface (metadata.scopedSurface = 'true') unique
-- per (type, workspace_id, project_id). A surface with no space and no
-- project (the pod's board) is found per person (`user_id = me`), so on a pod
-- with two people the second person's first open hit the index and was
-- answered "already exists but is not visible to you".
--
-- Now the owner joins the key ONLY for the pod place (no space, no project):
-- each person has their own pod board. A space, project or junction (space
-- within a project) board stays ONE per place, shared with its members: the
-- owner part is '' for every row that names a space or a project, so those
-- rows still collide (a NULL would make them all distinct).
--
-- Looser than 0166: every row 0166 allowed is still allowed, so no existing
-- pod fails to rebuild it, and the previous release's code (which only ever
-- finds a pod board by its owner) runs unchanged on it.
--
-- LOCK: DROP and CREATE INDEX hold `views` for the rebuild; the index is
-- partial (marked surfaces only, a few rows per place). The runner commits
-- the file as one transaction, so no write sees the table without its unique
-- index. `lock_timeout` gives up rather than queue readers behind a long
-- transaction; the next attempt runs the file again.
--
-- SHARED, as the founder decided: a space, project or junction board is
-- shared with the place's members; only the pod board is per person.
--   - A space or junction board (`workspace_id` set) is read through the
--     space's membership (the views floor's workspace branch): nothing to mark.
--   - A project's own board (no space) is read by the project's members only
--     when it is EXPOSED to the project (`exposed_at`, 0276; the floor's
--     exposure branch). The resolver makes new ones exposed; the UPDATE below
--     marks the existing ones (made by the previous resolver, per creator, so
--     another member was handed an id they could not read and could not make
--     their own past the unique index). `exposed_by` = the board's creator.
--
-- Idempotent: the index is dropped if present and created again; the UPDATE
-- touches only marked project surfaces not yet exposed.

SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS "views_scoped_surface_uniq_idx";
CREATE UNIQUE INDEX IF NOT EXISTS "views_scoped_surface_uniq_idx"
  ON "views" (
    "type",
    COALESCE("workspace_id", '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE("project_id",   '00000000-0000-0000-0000-000000000000'::uuid),
    (CASE WHEN "workspace_id" IS NULL AND "project_id" IS NULL
          THEN "user_id" ELSE '' END)
  )
  WHERE ("metadata"->>'scopedSurface') = 'true';

UPDATE "views"
   SET "exposed_at" = now(),
       "exposed_by" = "user_id"
 WHERE ("metadata"->>'scopedSurface') = 'true'
   AND "workspace_id" IS NULL
   AND "project_id" IS NOT NULL
   AND "exposed_at" IS NULL;
