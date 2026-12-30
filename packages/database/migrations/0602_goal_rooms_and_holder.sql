-- 0602: a goal (project_tracks) has an object room, and a session can hold one.
--
-- 1. `channels_object_room_lens_uniq` (0279) covers 'track' too. Rebuilt under
--    the same name inside this file's transaction, so no write ever runs
--    without the arbiter. No pod door minted a GROUP channel stamped 'track'
--    before this; the merge below is a guard only (oldest wins, as 0279).
-- 2. `channels_room_holder_idx`: the rooms a session holds
--    (`metadata.holder.sessionId`), read on every change-feed wake.
-- 3. The owner's message in a HELD room wakes the session in charge at once:
--    0341's function, with the holder beside the session whose own room it is.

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

CREATE OR REPLACE FUNCTION synap_notify_session_owner_message()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  sid uuid;
  holder text;
BEGIN
  FOR sid IN
    SELECT id FROM focus_sessions
     WHERE channel_id = NEW.channel_id
       AND user_id = NEW.user_id
  LOOP
    PERFORM pg_notify('focus_session_changed', sid::text);
  END LOOP;

  SELECT c.metadata -> 'holder' ->> 'sessionId' INTO holder
    FROM channels c
   WHERE c.id = NEW.channel_id
     AND c.channel_type = 'group'
     AND c.context_object_type IN ('document', 'entity', 'track');
  IF holder ~ '^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$' THEN
    PERFORM pg_notify('focus_session_changed', fs.id::text)
       FROM focus_sessions fs
      WHERE fs.id = holder::uuid
        AND fs.user_id = NEW.user_id
        AND fs.status = 'active';
  END IF;
  RETURN NULL;
END;
$$;
