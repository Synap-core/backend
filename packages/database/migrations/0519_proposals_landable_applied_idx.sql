-- Migration: 0519_proposals_landable_applied_idx.sql
--
-- The needs-you "turn it on" read (api `signals/landed-needs.ts`,
-- listLandedNeedsPerson) reads the applied proposals of the last 7 days that
-- can land an automation or a playbook. No index served it: on the founder's
-- pod (14 Dec 2026, pg_stat_statements) it ran 41,220 times at 301 ms mean,
-- and its plan was a parallel seq scan of all 95,644 proposals (17,921
-- buffers) for 178 matching rows (finding d6a044f9).
--
-- Partial: only those rows (3,388 of 95,644), newest update first. The
-- predicate is the literal LANDABLE_APPLIED_PREDICATE (database
-- `schema/proposals.ts`), which the read puts verbatim in its WHERE, so the
-- planner proves it in a generic plan too.
--
-- Plain CREATE INDEX (not CONCURRENTLY: the runner wraps each migration in a
-- transaction). Idempotent.

CREATE INDEX IF NOT EXISTS "idx_proposals_landable_applied"
  ON "proposals" ("updated_at" DESC)
  WHERE "status" IN ('approved', 'auto_approved') AND ("target_type" IN ('automation', 'playbook') OR ("data" -> 'materialized') ?| ARRAY['automationIds', 'playbookIds'] OR ("data" -> 'landed') @> '[{"kind":"automation"}]'::jsonb OR ("data" -> 'landed') @> '[{"kind":"playbook"}]'::jsonb);
