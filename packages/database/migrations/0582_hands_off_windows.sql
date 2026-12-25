-- Migration: 0582_hands_off_windows.sql
--
-- Hands-off windows (founder, 25 Dec 2026): for at most 7 days, the pod answers
-- a deploy approval on the person's behalf. Its own table, never a
-- governance_rules row: the human-gate floor is unchanged.
--
-- The two hard limits are held here too, whatever the code does: at most 168
-- hours from opening, and one window not ended per person.
--
-- Written only by packages/api services/proposals/hands-off-window.ts, from the
-- person's own signed-in session. Additive and idempotent. Also in
-- 0000_baseline_schema.sql and schema-coherence.ts.

CREATE TABLE IF NOT EXISTS "hands_off_windows" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    text NOT NULL,
  "actions"    text[] NOT NULL,
  "repos"      text[] NOT NULL,
  "opened_at"  timestamptz NOT NULL DEFAULT now(),
  "expires_at" timestamptz NOT NULL,
  "ended_at"   timestamptz,
  CONSTRAINT "hands_off_windows_length_check"
    CHECK ("expires_at" > "opened_at"
       AND "expires_at" <= "opened_at" + interval '168 hours'),
  CONSTRAINT "hands_off_windows_scope_check"
    CHECK (cardinality("actions") > 0
       AND "actions" <@ ARRAY['merge','publish','deploy']::text[]
       AND cardinality("repos") > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_hands_off_windows_open"
  ON "hands_off_windows" ("user_id") WHERE "ended_at" IS NULL;
