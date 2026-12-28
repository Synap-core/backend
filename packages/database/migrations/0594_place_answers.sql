-- 0594_place_answers.sql
--
-- The answers a pod or a space gives, and every change of one. A row is there
-- only where somebody changed a default; the questions, their defaults and
-- which answer holds are code (`@synap-core/types/place-answers`).
--
-- New tables, empty: nothing changes for anybody. Idempotent.

CREATE TABLE IF NOT EXISTS "place_answers" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "place"        text NOT NULL,
  "workspace_id" uuid,
  "question"     text NOT NULL,
  "answer"       text NOT NULL,
  "locked_by"    text,
  "came_from"    text,
  "changed_by"   text NOT NULL,
  "changed_at"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "place_answers_place_check" CHECK ("place" IN ('pod', 'space')),
  CONSTRAINT "place_answers_space_check"
    CHECK (("place" = 'space') = ("workspace_id" IS NOT NULL)),
  CONSTRAINT "place_answers_lock_check" CHECK ("locked_by" IN ('owner', 'admin'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "place_answers_pod_uniq"
  ON "place_answers" ("question") WHERE "place" = 'pod';
CREATE UNIQUE INDEX IF NOT EXISTS "place_answers_space_uniq"
  ON "place_answers" ("question", "workspace_id") WHERE "place" = 'space';
CREATE INDEX IF NOT EXISTS "place_answers_workspace_idx"
  ON "place_answers" ("workspace_id");

-- Guarded by to_regclass: the migration tests run slices of the baseline on a
-- partial schema with no workspaces table.
DO $$
BEGIN
  IF to_regclass('workspaces') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'place_answers_workspace_id_workspaces_id_fk'
  ) THEN
    ALTER TABLE "place_answers"
      ADD CONSTRAINT "place_answers_workspace_id_workspaces_id_fk"
      FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;
  END IF;
END $$;

-- No foreign key: what was changed outlives the space.
CREATE TABLE IF NOT EXISTS "place_answer_changes" (
  "id"            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "place"         text NOT NULL,
  "workspace_id"  uuid,
  "question"      text NOT NULL,
  "answer_before" text,
  "answer_after"  text,
  "locked_before" text,
  "locked_after"  text,
  "came_from"     text,
  "changed_by"    text NOT NULL,
  "changed_at"    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "place_answer_changes_place_idx"
  ON "place_answer_changes" ("workspace_id", "question", "changed_at");
