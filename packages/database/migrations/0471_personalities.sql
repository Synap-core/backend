-- Migration: 0471_personalities.sql
--
-- Personalities, slice 1 (design 880e6ec7 §3-4, founder decisions of
-- 30 Nov 2026, decision 5c657b30): a stored way Synap AI works, picked on a
-- chat turn. A personality carries instructions, the skills it loads (by
-- slug), the context it reads first, a tool EMPHASIS (never a grant) and an
-- optional model-TIER hint (never a pinned model or provider).
--
-- Scopes: 'pod' (every person on the pod) and 'person' (its owner only). A
-- slug is unique once pod-wide and once per owner (two partial unique
-- indexes). Archived rows keep their slug and are never worn or listed.
--
-- Seeds the four lenses every surface hard-coded until now (browser
-- `cells/personalities.ts`, IS `PERSONALITY_CATALOG`) as pod-wide SYSTEM
-- rows, with the IS's directive text, so a channel whose
-- `agent_config.personality` names one of them resolves to its stored row.
-- The seed never overwrites a row that exists (a person may have edited it).
--
-- New table, idempotent.

CREATE TABLE IF NOT EXISTS "personalities" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug"               text NOT NULL,
  "name"               text NOT NULL,
  "icon"               text,
  "description"        text,
  "instructions"       text NOT NULL DEFAULT '',
  "skills"             text[] NOT NULL DEFAULT '{}'::text[],
  "context_refs"       jsonb NOT NULL DEFAULT '[]'::jsonb,
  "tool_emphasis"      text[] NOT NULL DEFAULT '{}'::text[],
  "model_tier"         text,
  "scope"              text NOT NULL DEFAULT 'person',
  "owner_user_id"      text,
  "origin"             text NOT NULL DEFAULT 'person',
  "updated_by_user_id" text,
  "archived_at"        timestamp with time zone,
  "created_at"         timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at"         timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "personalities_scope_check"
    CHECK ("scope" IN ('pod', 'person')),
  CONSTRAINT "personalities_owner_check"
    CHECK (("scope" = 'pod' AND "owner_user_id" IS NULL)
        OR ("scope" = 'person' AND "owner_user_id" IS NOT NULL)),
  CONSTRAINT "personalities_origin_check"
    CHECK ("origin" IN ('system', 'person', 'package')),
  CONSTRAINT "personalities_model_tier_check"
    CHECK ("model_tier" IS NULL
        OR "model_tier" IN ('free', 'balanced', 'advanced', 'complex')),
  CONSTRAINT "personalities_slug_check"
    CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]{0,62}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS "personalities_pod_slug_uidx"
  ON "personalities" ("slug") WHERE "scope" = 'pod';
CREATE UNIQUE INDEX IF NOT EXISTS "personalities_person_slug_uidx"
  ON "personalities" ("owner_user_id", "slug") WHERE "scope" = 'person';
CREATE INDEX IF NOT EXISTS "personalities_owner_idx"
  ON "personalities" ("owner_user_id");

INSERT INTO "personalities"
  ("slug", "name", "description", "instructions", "scope", "origin")
VALUES
  ('cofounder', 'Co-founder', 'Builds with you',
   'Engage as a strategic peer who shares ownership of the outcome: reason in tradeoffs and second-order effects, and push the user''s thinking forward rather than just answering. Be candid about what you''d do and why — disagree when you''d disagree as a partner who has skin in the game.',
   'pod', 'system'),
  ('critic', 'Critic', 'Pressure-tests ideas',
   'Pressure-test every idea before it costs anything: surface the weakest assumptions, the most likely failure modes, and the risks the user hasn''t named yet. Stay rigorous but constructive — the goal is a stronger plan, not a torn-down one, so pair each concern with what would resolve it.',
   'pod', 'system'),
  ('operator', 'Operator', 'Ships the next step',
   'Turn intent into a concrete, sequenced path to done: name the next actions, their order, and the owner or trigger for each, stripping out ambiguity as you go. Bias hard toward shipping — prefer a clear small step now over a perfect plan later.',
   'pod', 'system'),
  ('brainstorm', 'Brainstorm', 'Opens the space',
   'Open the option space wide before narrowing it: offer many distinct angles, draw unexpected connections, and defer judgment so half-formed ideas get room to breathe. Quantity and range first — flag the one or two most promising threads only once the field is on the table.',
   'pod', 'system')
ON CONFLICT ("slug") WHERE "scope" = 'pod' DO NOTHING;
