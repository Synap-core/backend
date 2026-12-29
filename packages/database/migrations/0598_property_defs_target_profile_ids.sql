-- 0598: a link field can point at several kinds.
--
-- An invoice's "Billed to" offers a company or a private person. A link field
-- (`value_type = 'entity_id'`) named ONE target kind (`target_profile_id`);
-- `target_profile_ids` now holds the whole list, first = `target_profile_id`,
-- which is kept as is for readers that predate the list.
--
-- NULL = the single target in `target_profile_id` (every def before this).
-- No backfill and no FK (Postgres has none on array elements): readers go
-- through `targetsOf` and keep only ids that still resolve to a kind.
-- Expand only. Idempotent.

ALTER TABLE "property_defs" ADD COLUMN IF NOT EXISTS "target_profile_ids" uuid[];
