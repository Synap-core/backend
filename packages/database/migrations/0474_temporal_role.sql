-- Migration: 0474_temporal_role.sql
--
-- TEMPORAL ROLE (decision 34706bfd, option A, founder 2026-12-04): a kind
-- declares ONCE which of its date properties say when its records happen —
-- `at | start | end | due` — on its profile → property link, next to
-- `is_lifecycle`. A history date (decidedAt, checked-at) carries no role.
--
-- The role is what puts a date property in `entity_property_index.value_ts`
-- (it replaces the hard-coded `dueDate` / `startTime` / `endTime` list in
-- PropertyIndexService) and what the cross-kind window read matches on.
--
-- 1. The column, its CHECK, and one property per role per profile.
-- 2. `synap_try_timestamptz(text)`: a date stored in JSONB that is not a date
--    is NULL, never an error that fails a whole read or this backfill.
-- 3. Seed: the links the hard-coded list indexed (`dueDate`, `startTime`,
--    `endTime`) and the system `event` kind's `startDate` / `endDate` get the
--    role their name already meant, so nothing indexed before stops being
--    indexed. Every other kind declares its own (catalog follow-up lanes).
--    Fill-only: a link that already has a role, or a profile that already
--    holds that role, is left alone. A base def wins over an overlay twin;
--    `startDate` over `startTime`, `endDate` over `endTime`.
-- 4. Backfill `entity_property_index` for every temporal def, from the
--    records' own properties (the index is a projection of them), for the
--    declaring profile and its descendants. An overlay def covers only records
--    in its own workspace (the lens the writer indexes through).
-- Idempotent.

ALTER TABLE "profile_properties" ADD COLUMN IF NOT EXISTS "temporal_role" text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_properties_temporal_role_check') THEN
    ALTER TABLE "profile_properties" ADD CONSTRAINT "profile_properties_temporal_role_check"
      CHECK ("temporal_role" IS NULL OR "temporal_role" IN ('at','start','end','due'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "profile_properties_one_temporal_role_uniq"
  ON "profile_properties" ("profile_id", "temporal_role")
  WHERE "temporal_role" IS NOT NULL;

CREATE OR REPLACE FUNCTION synap_try_timestamptz(v text) RETURNS timestamptz
  LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF v IS NULL OR v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN
    RETURN NULL;
  END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

WITH candidates AS (
  SELECT pp.profile_id,
         pp.property_def_id,
         CASE pd.slug
           WHEN 'dueDate'   THEN 'due'
           WHEN 'startDate' THEN 'start'
           WHEN 'startTime' THEN 'start'
           WHEN 'endDate'   THEN 'end'
           WHEN 'endTime'   THEN 'end'
         END AS role,
         (CASE WHEN pd.slug IN ('startTime', 'endTime') THEN 1 ELSE 0 END) AS name_rank,
         (CASE WHEN pd.workspace_id IS NULL THEN 0 ELSE 1 END) AS layer_rank
    FROM profile_properties pp
    JOIN property_defs pd ON pd.id = pp.property_def_id
   WHERE pd.value_type = 'date'
     AND pd.slug IN ('dueDate', 'startDate', 'startTime', 'endDate', 'endTime')
     AND pp.temporal_role IS NULL
),
picked AS (
  SELECT DISTINCT ON (profile_id, role) profile_id, property_def_id, role
    FROM candidates
   ORDER BY profile_id, role, name_rank, layer_rank, property_def_id
)
UPDATE profile_properties pp
   SET temporal_role = picked.role
  FROM picked
 WHERE pp.profile_id = picked.profile_id
   AND pp.property_def_id = picked.property_def_id
   AND NOT EXISTS (
     SELECT 1 FROM profile_properties other
      WHERE other.profile_id = picked.profile_id
        AND other.temporal_role = picked.role
   );

WITH RECURSIVE chain AS (
  SELECT id AS profile_id, id AS ancestor_id, 0 AS depth FROM profiles
  UNION ALL
  SELECT c.profile_id, p.parent_profile_id, c.depth + 1
    FROM chain c
    JOIN profiles p ON p.id = c.ancestor_id
   WHERE p.parent_profile_id IS NOT NULL AND c.depth < 16
),
temporal AS (
  SELECT DISTINCT c.profile_id, pd.id AS def_id, pd.slug, pd.workspace_id
    FROM chain c
    JOIN profile_properties pp
      ON pp.profile_id = c.ancestor_id AND pp.temporal_role IS NOT NULL
    JOIN property_defs pd ON pd.id = pp.property_def_id AND pd.value_type = 'date'
)
INSERT INTO entity_property_index (entity_id, property_def_id, value_ts)
SELECT e.id, t.def_id, synap_try_timestamptz(e.properties ->> t.slug)
  FROM entities e
  JOIN temporal t ON t.profile_id = e.profile_id
 WHERE e.deleted_at IS NULL
   AND (t.workspace_id IS NULL OR t.workspace_id = e.workspace_id)
   AND synap_try_timestamptz(e.properties ->> t.slug) IS NOT NULL
ON CONFLICT (entity_id, property_def_id) DO UPDATE
   SET value_ts = EXCLUDED.value_ts, value_text = NULL, value_num = NULL,
       value_bool = NULL, value_entity_id = NULL, value_jsonb = NULL;
