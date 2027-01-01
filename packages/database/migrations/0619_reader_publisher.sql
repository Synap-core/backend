-- 0619: which catalog a link reader's package came from (design 0d156604)
--
-- A reader verb declares the links it reads (`skills.url_patterns`). This
-- records beside them the catalog the package was installed from, written by
-- the installer whatever the package says: `synap` = the official catalog,
-- another id = a catalog added on this pod, NULL = applied by hand, or not
-- recorded yet. The palette sends a pasted link from one choice only to an
-- official reader; any other opens its form first.
--
-- NOT part of what an approval covers: it can only make the palette ask more.
--
-- Official readers installed before this column are marked by the pod's own
-- reconcile (the comparator reads it), with no change to what they run.
--
-- Fresh installs get the column from 0000_baseline_schema.sql; this file is
-- for pods that already booted.

ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "url_patterns_source" text;
