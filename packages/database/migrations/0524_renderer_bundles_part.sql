-- 0524: which PART of a renderer bundle a pod runs (design 543b45b7, pod
-- health W3 lane D; founder, 14 Dec 2026: "a public part of the same bundle,
-- no plan needed, Apache-2.0").
--
-- The bundle build emits two definitions from one manifest: the FULL bundle
-- (every cell, PolyForm Noncommercial, a pod covered by a Synap plan pulls it
-- from `/internal/renderer-bundles`) and its PUBLIC PART (the cells marked
-- public, Apache-2.0, any pod reads it from the catalog's public reads as
-- `synap-renderers-public`). Both install as the one pack `synap-renderers`.
--
--   renderer_bundles.part — 'public' when the installed definition is the
--     public part, NULL for a full bundle (every row before 0524). Written by
--     the install from the definition's own `part`. The pod reads it so a
--     pod whose plan ended keeps its full bundle and is never moved down to
--     the public part, whose smaller kit would break the cells it drops.
--
-- Pod-level table: no owner, no space. Nullable: no backfill.

ALTER TABLE "renderer_bundles" ADD COLUMN IF NOT EXISTS "part" text;
