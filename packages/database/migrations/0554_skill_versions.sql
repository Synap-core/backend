-- 0554: skill and rule versions (C1, wave "Room and renderers").
--
-- Every change to what a skill (or a rule, which is a skill) SAYS or DOES leaves
-- one immutable row in `skill_versions`, with one per-skill counter
-- `skills.revision`, so a context receipt can name "rule X at version N".
--
-- The writer is a TRIGGER on `skills`, not the ~15 call sites that write the
-- table: no door can forget it (governed edit, rule door, proposal replay,
-- system re-seed, safe-revert). A write that changes no content column (a
-- `updated_at` touch, `proven_at`, a document pointer) makes no version.
-- Content columns (the snapshot): name, description, body, code, category,
-- scope, status, approved, metadata (the WHOLE metadata: a rule's strength and
-- expiry change how it behaves). An approval flip counts: "was it live at
-- version N" is what a receipt needs.
--
-- Door context (session, proposal, reason, actor) rides the transaction-local
-- setting `synap.version_ctx` (a JSON object, see `withSkillVersionContext`);
-- absent, the author is the row's `agent_user_id` or `user_id`.
--
-- `skill_versions` is append-only: UPDATE is refused; DELETE is refused while
-- the skill exists (deleting the skill cascades, as 0533's freeze trigger).
-- Additive and idempotent: IF NOT EXISTS, CREATE OR REPLACE, DROP TRIGGER IF
-- EXISTS, a NOT EXISTS-guarded backfill.

ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "revision" integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS "skill_versions" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "skill_id"       uuid NOT NULL REFERENCES "skills"("id") ON DELETE CASCADE,
  "revision"       integer NOT NULL CHECK ("revision" >= 1),
  "content_hash"   text NOT NULL,
  "name"           text NOT NULL,
  "description"    text,
  "body"           text,
  "code"           text,
  "category"       text,
  "scope"          text,
  "status"         text,
  "approved"       boolean,
  "metadata"       jsonb,
  "author_id"      text,
  "actor_agent_id" text,
  "session_id"     uuid,
  "proposal_id"    uuid,
  "reason"         text,
  "created_at"     timestamp with time zone NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "skill_versions_skill_revision_uq"
  ON "skill_versions" ("skill_id", "revision");

-- The hash of the content columns: jsonb text is key-sorted, so it is stable.
CREATE OR REPLACE FUNCTION "skill_content_hash"(s "skills")
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT md5(jsonb_build_object(
    'name', s."name", 'description', s."description", 'body', s."body",
    'code', s."code", 'category', s."category", 'scope', s."scope",
    'status', s."status", 'approved', s."approved", 'metadata', s."metadata"
  )::text)
$$;

-- 1. One counter: bumped by the content change, never set by a caller.
CREATE OR REPLACE FUNCTION "skills_bump_revision"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW."name", NEW."description", NEW."body", NEW."code", NEW."category",
         NEW."scope", NEW."status", NEW."approved", NEW."metadata")
     IS DISTINCT FROM
     ROW(OLD."name", OLD."description", OLD."body", OLD."code", OLD."category",
         OLD."scope", OLD."status", OLD."approved", OLD."metadata") THEN
    NEW."revision" := OLD."revision" + 1;
  ELSE
    NEW."revision" := OLD."revision";
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS "skills_bump_revision" ON "skills";
CREATE TRIGGER "skills_bump_revision"
  BEFORE UPDATE ON "skills"
  FOR EACH ROW EXECUTE FUNCTION "skills_bump_revision"();

-- 2. One row per revision: on insert (revision 1) and on every bump.
CREATE OR REPLACE FUNCTION "skills_write_version"()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ctx jsonb := COALESCE(NULLIF(current_setting('synap.version_ctx', true), ''), '{}')::jsonb;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."revision" IS NOT DISTINCT FROM OLD."revision" THEN
    RETURN NULL;
  END IF;
  INSERT INTO "skill_versions" (
    "skill_id", "revision", "content_hash", "name", "description", "body", "code",
    "category", "scope", "status", "approved", "metadata",
    "author_id", "actor_agent_id", "session_id", "proposal_id", "reason"
  ) VALUES (
    NEW."id", NEW."revision", "skill_content_hash"(NEW), NEW."name", NEW."description",
    NEW."body", NEW."code", NEW."category", NEW."scope", NEW."status", NEW."approved",
    NEW."metadata",
    COALESCE(ctx->>'authorId', NEW."agent_user_id", NEW."user_id"),
    COALESCE(ctx->>'actorAgentId', NEW."agent_user_id"),
    NULLIF(ctx->>'sessionId', '')::uuid,
    NULLIF(ctx->>'proposalId', '')::uuid,
    ctx->>'reason'
  );
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS "skills_write_version" ON "skills";
CREATE TRIGGER "skills_write_version"
  AFTER INSERT OR UPDATE ON "skills"
  FOR EACH ROW EXECUTE FUNCTION "skills_write_version"();

-- 3. Backfill: one version per existing skill, at its current content.
INSERT INTO "skill_versions" (
  "skill_id", "revision", "content_hash", "name", "description", "body", "code",
  "category", "scope", "status", "approved", "metadata",
  "author_id", "actor_agent_id", "created_at"
)
SELECT s."id", s."revision", "skill_content_hash"(s), s."name", s."description",
       s."body", s."code", s."category", s."scope", s."status", s."approved",
       s."metadata", COALESCE(s."agent_user_id", s."user_id"), s."agent_user_id",
       s."updated_at"
  FROM "skills" s
 WHERE NOT EXISTS (SELECT 1 FROM "skill_versions" v WHERE v."skill_id" = s."id");

-- 4. Append-only. Deleting the SKILL still cascades to its versions: the
--    cascade deletes the parent first, so it is gone when this runs (0533).
CREATE OR REPLACE FUNCTION "skill_versions_append_only"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'skill_versions %: a version cannot be changed', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "skills" WHERE "id" = OLD."skill_id") THEN
    RAISE EXCEPTION 'skill_versions %: a version cannot be deleted', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS "skill_versions_append_only" ON "skill_versions";
CREATE TRIGGER "skill_versions_append_only"
  BEFORE UPDATE OR DELETE ON "skill_versions"
  FOR EACH ROW EXECUTE FUNCTION "skill_versions_append_only"();
