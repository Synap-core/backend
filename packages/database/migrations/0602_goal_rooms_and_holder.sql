-- 0602: a goal (project_tracks) has an object room, and a session can hold one.
--
-- 1. `channels_object_room_lens_uniq` (0279) covers 'track' too. Rebuilt under
--    the same name inside this file's transaction, so no write ever runs
--    without the arbiter. No pod door minted a GROUP channel stamped 'track'
--    before this; the merge below is a guard only (oldest wins, as 0279).
-- 2. `channels_room_holder_idx`: the rooms a session holds
--    (`metadata.holder.sessionId`), read on every change-feed wake.

WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY context_object_id,
                        COALESCE(metadata ->> 'lensWorkspaceId', '')
           ORDER BY created_at ASC, id ASC
         ) AS rn
  FROM channels
  WHERE channel_type = 'group'
    AND status = 'active'
    AND context_object_type = 'track'
    AND context_object_id IS NOT NULL
)
UPDATE channels c
SET status = 'merged', updated_at = now()
FROM ranked r
WHERE c.id = r.id AND r.rn > 1;

DROP INDEX IF EXISTS "channels_object_room_lens_uniq";
CREATE UNIQUE INDEX IF NOT EXISTS "channels_object_room_lens_uniq"
  ON "channels" (
    "context_object_type",
    "context_object_id",
    (COALESCE("metadata" ->> 'lensWorkspaceId', ''))
  )
  WHERE "channel_type" = 'group'
    AND "status" = 'active'
    AND "context_object_type" IN ('document', 'entity', 'track');

CREATE INDEX IF NOT EXISTS "channels_room_holder_idx"
  ON "channels" (("metadata" -> 'holder' ->> 'sessionId'))
  WHERE ("metadata" -> 'holder') IS NOT NULL;
