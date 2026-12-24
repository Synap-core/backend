-- 0469 — Agent duties: what an agent is for, chosen from a catalog
-- (founder decisions of 30 Nov 2026 on proposal 76e083c6, option A).
--
-- `agent_duties`: ONE row per duty the pod knows, built like
-- `agent_templates` (0404). `source = 'official'` rows are the Synap starter
-- duties (`OFFICIAL_AGENT_DUTIES`, @synap-core/types/agents; the seed below
-- is checked against it by migrations-0469.pglite.test.ts); `source = 'pod'`
-- rows are this pod's own, added by a person or a pod admin directly, or by
-- an agent through an approved `agentDuty/create` proposal.
--
-- `slug` is the value `users.agent_role` holds and a playbook's
-- `runner: { role }` names (the wire keeps `role`, decision D8). No FK from
-- `users.agent_role`: a value is checked by the doors that write it.
--
-- BACKFILL. Every `agent_role` already on the pod stays exactly as it is —
-- nothing is re-keyed (the 0395 identity, keys, history and grants keep
-- their value). A value that is an official slug is that duty; any other
-- value becomes a pod-local duty with the same slug, named after the agent
-- that holds it (its current name, e.g. "CRM worker" for a free-text job),
-- with no sentence yet (`sentence` NULL: the picker says it needs one).
--
-- Re-runnable: IF NOT EXISTS, ON CONFLICT DO NOTHING.

CREATE TABLE IF NOT EXISTS "agent_duties" (
  "id"                 uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug"               text    NOT NULL,
  "label"              text    NOT NULL,
  "sentence"           text,
  "skills"             jsonb   NOT NULL DEFAULT '[]',
  "write_mode"         text,
  "worker"             boolean NOT NULL DEFAULT false,
  "source"             text    NOT NULL DEFAULT 'pod',
  "created_by_user_id" text,
  "metadata"           jsonb   NOT NULL DEFAULT '{}',
  "created_at"         timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"         timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "agent_duties_slug_unique"
  ON "agent_duties" ("slug");

-- The official starter duties (D3: all of §3.3; "General" is no duty).
INSERT INTO "agent_duties"
  ("slug", "label", "sentence", "skills", "write_mode", "worker", "source")
VALUES
  ('developer', 'Developer',
   'Writes and fixes code in the repositories on its computer.',
   '["system/synap/focus-sessions","system/synap/work-flow"]',
   'create-with-undo', true, 'official'),
  ('reviewer', 'Reviewer',
   'Reads others’ work and says what must change; never ships.',
   '["system/synap/reading","system/synap/asks"]',
   'ask-first', true, 'official'),
  ('crm-worker', 'CRM keeper',
   'Keeps people, companies and deals in your pod up to date.',
   '["system/synap/crm","system/synap/multi-entity-capture"]',
   'ask-first', true, 'official'),
  ('researcher', 'Researcher',
   'Finds and reads sources, and files what it learned.',
   '["system/synap/reading","system/synap/capture"]',
   'create-with-undo', true, 'official'),
  ('editor', 'Editor',
   'Drafts and edits text for you to publish.',
   '["system/synap/content-os","system/synap/writing-titles"]',
   'ask-first', false, 'official'),
  ('video-render', 'Media renderer',
   'Renders and cuts video and audio with its computer’s tools.',
   '["system/synap/creative-loop"]',
   'create-with-undo', true, 'official')
ON CONFLICT ("slug") DO NOTHING;

-- Every other value already held becomes a pod-local duty, slug unchanged.
INSERT INTO "agent_duties" ("slug", "label", "sentence", "source", "metadata")
SELECT
  u."agent_role",
  left(min(coalesce(nullif(btrim(u."name"), ''), u."agent_role")), 80),
  NULL,
  'pod',
  '{"backfilledBy":"0469_agent_duties.sql"}'::jsonb
FROM "users" u
WHERE u."agent_role" IS NOT NULL AND btrim(u."agent_role") <> ''
GROUP BY u."agent_role"
ON CONFLICT ("slug") DO NOTHING;
