-- Migration: 0551_property_semantic_role.sql
--
-- PROPERTY ROLE (founder decision D1, pod session 171ed5f8, 18 Dec 2026): a
-- kind declares ONCE which property says what an app needs to show its
-- records without knowing the kind: `at | start | end | due` (the temporal
-- role, 0477), `status` (the lifecycle, 0319) and, here, `amount | reference
-- | title | identifier` (`utils/property-role.ts`).
--
-- One store per meaning: the temporal roles stay in `temporal_role` (they
-- feed the index and the time window), `status` is `is_lifecycle`; this
-- column holds only the four others, on the profile → property link, next to
-- them.
--
-- 1. The column and its CHECK (the four values only).
-- 2. One property per role per profile (a partial unique index).
--
-- Additive and forward-only: a nullable column nobody reads before this
-- release, no backfill, no constraint over the existing columns (a link
-- holding one role at most is the declare doors' rule), so the previous
-- release runs on this schema unchanged. Idempotent.

ALTER TABLE "profile_properties" ADD COLUMN IF NOT EXISTS "semantic_role" text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profile_properties_semantic_role_check') THEN
    ALTER TABLE "profile_properties" ADD CONSTRAINT "profile_properties_semantic_role_check"
      CHECK ("semantic_role" IS NULL OR "semantic_role" IN ('amount','reference','title','identifier'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "profile_properties_one_semantic_role_uniq"
  ON "profile_properties" ("profile_id", "semantic_role")
  WHERE "semantic_role" IS NOT NULL;
