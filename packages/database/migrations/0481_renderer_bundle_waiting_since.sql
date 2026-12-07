-- 0481 — renderer bundle updates: the soak counts from the OLDEST version the
-- pod has waited on, not from the newest publish.
--
-- Before, the update pass soaked a new version from the NEWEST version's
-- publish date (1 h fast, 24 h stable). Synap publishes a changed bundle more
-- often than every 24 h, so on the stable channel each new version restarted
-- the soak and the pod never updated ("soak starvation", 6 Dec 2026).
--
--   waiting_since_version, waiting_since_published_at — the first version
--     newer than the installed one that the pass saw and did not hold, and its
--     publish date. Once it has soaked, the pass applies the NEWEST version
--     (the control plane serves only non-retired ones as newest). Cleared when
--     the pod is current, after an install, and while the waiting version is
--     held.
--
-- Pod-level table: no owner, no space.

ALTER TABLE "renderer_bundle_updates" ADD COLUMN IF NOT EXISTS "waiting_since_version" text;
ALTER TABLE "renderer_bundle_updates" ADD COLUMN IF NOT EXISTS "waiting_since_published_at" timestamptz;
