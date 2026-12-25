-- 0580 — a pod board adopted by 0576 drops the `sessionId` it carried
-- (review of #2592).
--
-- 0576 adopted a person's old "Table" whiteboard as their pod board by
-- MERGING `scopedSurface` into the view's metadata, so a "Table" board whose
-- metadata carried a `sessionId` kept it. The pod board resolver
-- (`services/whiteboards/scoped-board.ts`) finds the board whose `sessionId`
-- is null: the adopted row is invisible to it, yet it holds the person's slot
-- in `views_scoped_surface_uniq_idx` (0573: one marked pod whiteboard per
-- person, whatever its metadata), so the next first open made a second board,
-- hit the index and answered "conflict".
--
-- Targets exactly the shape 0576 leaves (no space, no project, not exposed,
-- marked, a whiteboard) holding a `sessionId`. No client asks the resolver
-- for that row (the desktop asks a session surface only for a space's Home
-- and bento), and on the pod place it is as blocked whoever made it. The
-- index allows one such row per person, so dropping the key cannot make two
-- collide.
--
-- 0576 itself is not edited: a pod records a migration by its file name and
-- never runs an applied file again, so a fix there would reach only pods
-- that had not yet applied it.
--
-- Idempotent: a second run matches nothing (the key is gone).

SET LOCAL lock_timeout = '5s';

UPDATE "views"
   SET "metadata" = "metadata" - 'sessionId'
 WHERE "type" = 'whiteboard'
   AND "workspace_id" IS NULL
   AND "project_id" IS NULL
   AND "exposed_at" IS NULL
   AND ("metadata"->>'scopedSurface') = 'true'
   AND "metadata" ? 'sessionId';
