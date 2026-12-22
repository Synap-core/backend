-- 0560 — a grant's lineage to a BUILT-IN role (founder decision D1, 22 Dec
-- 2026: "record the built-in role on the grant").
--
--   preset_id  the `GRANT_PRESETS` id (`agent-read-propose`, …) the grant was
--              given from, e.g. by `access.change {kind:'role', presetId}`.
--              `role_id` (0307) is a uuid with a foreign key to `grant_roles`
--              and so cannot name a preset: before this column, "Normal, then
--              customised" read exactly like a hand-made grant. Lineage only:
--              the permissions bind, never the preset. NULL = no built-in
--              role (a stored role's grant, or a hand-made one).
--
-- At most one lineage per grant: a grant comes from a stored role OR a
-- built-in one. Code that predates this column never writes preset_id, so
-- the check cannot refuse a write it makes.
--
-- No backfill: a grant without lineage keeps being matched by value.
--
-- Fresh installs get this from 0000_baseline_schema.sql.

ALTER TABLE "grants" ADD COLUMN IF NOT EXISTS "preset_id" text;

DO $$ BEGIN
  ALTER TABLE "grants" ADD CONSTRAINT "grants_one_lineage_check"
    CHECK ("role_id" IS NULL OR "preset_id" IS NULL);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
