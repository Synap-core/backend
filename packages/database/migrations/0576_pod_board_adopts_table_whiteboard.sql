-- 0576 — the chat app's old "Table" boards become each person's pod board
-- (founder, 22 Dec 2026: "Existing 'Table' boards are adopted as the pod
-- board").
--
-- The chat app made ONE whiteboard view named exactly "Table" per person, in a
-- space. The pod board (`services/whiteboards/scoped-board.ts`) is a view with
-- no space and no project, marked `metadata.scopedSurface`, one per person
-- (0573). For each person with NO pod board, their most recently updated
-- "Table" whiteboard becomes it, shaped as the resolver makes one: no space on
-- the view AND on its canvas document, name and title = the type.
--
-- The document moves with the view on purpose: a board document left in the
-- space would stay readable and editable by the space's members (the documents
-- floor), while the pod board is the person's own.
--
-- "Most recently updated" is the later of the view's and the document's
-- `updated_at`: drawing on a board saves the document, not the view.
--
-- Never adopted: a view with no live document or a document of another user
-- (adopting it would hand that user the pod board), a view pinned or exposed to
-- a project, a marked scoped surface. A person who already has a marked pod
-- whiteboard (whatever its `sessionId`: the index holds one) keeps it.
--
-- Idempotent: once adopted, the person has a pod board, so a second run
-- matches nothing.

SET LOCAL lock_timeout = '5s';

WITH picked AS (
  SELECT DISTINCT ON (v."user_id") v."id"
    FROM "views" v
    JOIN "documents" d
      ON d."id" = v."document_id"
     AND d."user_id" = v."user_id"
     AND d."deleted_at" IS NULL
   WHERE v."type" = 'whiteboard'
     AND v."name" = 'Table'
     AND v."project_id" IS NULL
     AND v."exposed_at" IS NULL
     AND (v."metadata"->>'scopedSurface') IS DISTINCT FROM 'true'
     AND NOT EXISTS (
       SELECT 1 FROM "views" b
        WHERE b."type" = 'whiteboard'
          AND b."workspace_id" IS NULL
          AND b."project_id" IS NULL
          AND b."user_id" = v."user_id"
          AND (b."metadata"->>'scopedSurface') = 'true'
     )
   ORDER BY v."user_id", GREATEST(v."updated_at", d."updated_at") DESC, v."id"
),
adopted AS (
  UPDATE "views" v
     SET "workspace_id" = NULL,
         "name" = v."type",
         "metadata" = v."metadata"
           || jsonb_build_object('scopedSurface', true, 'createdBy', v."user_id")
    FROM picked
   WHERE v."id" = picked."id"
  RETURNING v."document_id", v."type"
)
UPDATE "documents" d
   SET "workspace_id" = NULL,
       "title" = adopted."type"
  FROM adopted
 WHERE d."id" = adopted."document_id";
