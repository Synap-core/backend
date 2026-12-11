-- 0504 — Personalities: ONE object (founder decisions of 10-11 Dec 2026,
-- pod admin Team and Know-how regroup). Today's agent DUTIES (0469:
-- Developer, Reviewer, CRM keeper…) and PERSONALITIES (0471: worn on a chat
-- turn) merge into one object, the `personalities` row. An agent holds one
-- default (or none) plus several it can take on. A personality NEVER grants
-- access: nothing here is read by a permission check.
--
-- 1. `personalities` gains what a duty carried: `write_mode` (the write mode
--    it suggests at approval, never applied unseen), `worker` (meant to run
--    headless) and `metadata` (provenance: `fromDuty`, `mergedDuty`,
--    `proposalId`…).
--
-- 2. Every duty becomes a POD-WIDE personality with the SAME slug, so every
--    `users.agent_role` and every playbook `runner: { role }` keeps naming it
--    (nothing is re-keyed). label → name, sentence → description, skills →
--    skills, source official → origin system, pod → origin person.
--    A pod-wide personality that already holds a duty's slug is MERGED, never
--    replaced: it keeps its name and instructions, takes the duty's write
--    mode when it has none, `worker` if either says so, the union of skills
--    and the duty's sentence when it has no description, and comes back from
--    the archive when an agent holds it. The whole duty row is kept in
--    `metadata.mergedDuty`.
--
-- 3. The official duties are seeded explicitly too (a fresh pod, a test).
--
-- 4. Every `users.agent_role` that still names no pod-wide personality (a
--    value written after 0469) becomes one, named after its agent, as 0469
--    did. A value outside the slug grammar cannot be a personality slug: it
--    stays on its agent untouched (the picker shows it as it is).
--
-- 5. `agent_personalities`: the personalities an agent CAN ALSO BE. Its
--    DEFAULT is `users.agent_role` (the default personality's slug), which
--    stays where it is because it is part of the agent's identity (0395's
--    unique index); it is never listed here a second time.
--
-- `agent_duties` is NOT dropped: it is frozen (no writer) for one release, so
-- a rollback finds it as it was.
--
-- Re-runnable: IF NOT EXISTS, ON CONFLICT DO NOTHING, merge marker.

-- 1. What a duty carried ------------------------------------------------------
ALTER TABLE "personalities" ADD COLUMN IF NOT EXISTS "write_mode" text;
ALTER TABLE "personalities"
  ADD COLUMN IF NOT EXISTS "worker" boolean NOT NULL DEFAULT false;
ALTER TABLE "personalities"
  ADD COLUMN IF NOT EXISTS "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'personalities_write_mode_check'
  ) THEN
    ALTER TABLE "personalities" ADD CONSTRAINT "personalities_write_mode_check"
      CHECK ("write_mode" IS NULL
          OR "write_mode" IN ('ask-first', 'create-with-undo'));
  END IF;
END $$;

-- 2a. A pod-wide personality already holding a duty's slug: merged ----------
UPDATE "personalities" p
SET
  "write_mode"  = COALESCE(p."write_mode",
                    CASE WHEN d."write_mode" IN ('ask-first', 'create-with-undo')
                         THEN d."write_mode" END),
  "worker"      = p."worker" OR d."worker",
  "skills"      = ARRAY(
                    SELECT DISTINCT s FROM unnest(
                      p."skills" ||
                      CASE WHEN jsonb_typeof(d."skills") = 'array'
                           THEN ARRAY(SELECT jsonb_array_elements_text(d."skills"))
                           ELSE '{}'::text[] END
                    ) AS s ORDER BY s),
  "description" = COALESCE(NULLIF(btrim(p."description"), ''), d."sentence"),
  "archived_at" = CASE
                    WHEN EXISTS (SELECT 1 FROM "users" u WHERE u."agent_role" = d."slug")
                    THEN NULL ELSE p."archived_at" END,
  "metadata"    = p."metadata" || jsonb_build_object(
                    'mergedDuty', to_jsonb(d) - 'id',
                    'mergedBy', '0504_personalities_one_object.sql'),
  "updated_at"  = now()
FROM "agent_duties" d
WHERE p."scope" = 'pod'
  AND p."slug" = d."slug"
  AND NOT (p."metadata" ? 'mergedDuty')
  AND NOT (p."metadata" ? 'fromDuty');

-- 2b. Every other duty: a pod-wide personality, same slug --------------------
INSERT INTO "personalities"
  ("slug", "name", "description", "skills", "write_mode", "worker",
   "scope", "origin", "updated_by_user_id", "metadata", "created_at", "updated_at")
SELECT
  d."slug",
  d."label",
  d."sentence",
  CASE WHEN jsonb_typeof(d."skills") = 'array'
       THEN ARRAY(SELECT jsonb_array_elements_text(d."skills"))
       ELSE '{}'::text[] END,
  CASE WHEN d."write_mode" IN ('ask-first', 'create-with-undo')
       THEN d."write_mode" END,
  d."worker",
  'pod',
  CASE WHEN d."source" = 'official' THEN 'system' ELSE 'person' END,
  d."created_by_user_id",
  COALESCE(d."metadata", '{}'::jsonb) || jsonb_build_object(
    'fromDuty', '0504_personalities_one_object.sql',
    'dutySource', d."source"),
  d."created_at",
  d."updated_at"
FROM "agent_duties" d
WHERE d."slug" ~ '^[a-z0-9][a-z0-9-]{0,62}$'
ON CONFLICT ("slug") WHERE "scope" = 'pod' DO NOTHING;

-- 3. The official duties, as personalities (OFFICIAL_AGENT_DUTIES) ------------
INSERT INTO "personalities"
  ("slug", "name", "description", "skills", "write_mode", "worker",
   "scope", "origin", "metadata")
VALUES
  ('developer', 'Developer',
   'Writes and fixes code in the repositories on its computer.',
   ARRAY['system/synap/focus-sessions','system/synap/work-flow'],
   'create-with-undo', true, 'pod', 'system', '{"fromDuty":"official"}'),
  ('reviewer', 'Reviewer',
   'Reads others’ work and says what must change; never ships.',
   ARRAY['system/synap/reading','system/synap/asks'],
   'ask-first', true, 'pod', 'system', '{"fromDuty":"official"}'),
  ('crm-worker', 'CRM keeper',
   'Keeps people, companies and deals in your pod up to date.',
   ARRAY['system/synap/crm','system/synap/multi-entity-capture'],
   'ask-first', true, 'pod', 'system', '{"fromDuty":"official"}'),
  ('researcher', 'Researcher',
   'Finds and reads sources, and files what it learned.',
   ARRAY['system/synap/reading','system/synap/capture'],
   'create-with-undo', true, 'pod', 'system', '{"fromDuty":"official"}'),
  ('editor', 'Editor',
   'Drafts and edits text for you to publish.',
   ARRAY['system/synap/content-os','system/synap/writing-titles'],
   'ask-first', false, 'pod', 'system', '{"fromDuty":"official"}'),
  ('video-render', 'Media renderer',
   'Renders and cuts video and audio with its computer’s tools.',
   ARRAY['system/synap/creative-loop'],
   'create-with-undo', true, 'pod', 'system', '{"fromDuty":"official"}')
ON CONFLICT ("slug") WHERE "scope" = 'pod' DO NOTHING;

-- 4. Every role an agent holds names a personality ---------------------------
INSERT INTO "personalities"
  ("slug", "name", "description", "scope", "origin", "metadata")
SELECT
  u."agent_role",
  left(min(coalesce(nullif(btrim(u."name"), ''), u."agent_role")), 80),
  NULL,
  'pod',
  'person',
  '{"backfilledBy":"0504_personalities_one_object.sql"}'::jsonb
FROM "users" u
WHERE u."agent_role" ~ '^[a-z0-9][a-z0-9-]{0,62}$'
GROUP BY u."agent_role"
ON CONFLICT ("slug") WHERE "scope" = 'pod' DO NOTHING;

DO $$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM "users"
   WHERE "agent_role" IS NOT NULL AND btrim("agent_role") <> ''
     AND "agent_role" !~ '^[a-z0-9][a-z0-9-]{0,62}$';
  IF n > 0 THEN
    RAISE NOTICE '0504: % agent role value(s) are not personality slugs; left on their agents untouched', n;
  END IF;
END $$;

-- 5. What an agent can also be ----------------------------------------------
-- The baseline carries the table without its foreign keys (a baseline slice
-- is run alone by migration tests); they are added here, on a fresh pod too.
CREATE TABLE IF NOT EXISTS "agent_personalities" (
  "agent_user_id"    text NOT NULL,
  "personality_id"   uuid NOT NULL,
  "added_by_user_id" text,
  "created_at"       timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("agent_user_id", "personality_id")
);

CREATE INDEX IF NOT EXISTS "agent_personalities_personality_idx"
  ON "agent_personalities" ("personality_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'agent_personalities_agent_fk'
  ) THEN
    ALTER TABLE "agent_personalities" ADD CONSTRAINT "agent_personalities_agent_fk"
      FOREIGN KEY ("agent_user_id") REFERENCES "users"("id") ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'agent_personalities_personality_fk'
  ) THEN
    ALTER TABLE "agent_personalities" ADD CONSTRAINT "agent_personalities_personality_fk"
      FOREIGN KEY ("personality_id") REFERENCES "personalities"("id") ON DELETE CASCADE;
  END IF;
END $$;
