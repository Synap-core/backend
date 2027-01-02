-- 0624: a saved view (views) has an object room, and a session can hold one.
--
-- 1. `channels_object_room_lens_uniq` (0279, 0602) covers 'view' too. Rebuilt
--    under the same name inside this file's transaction, so no write ever runs
--    without the arbiter. The merge below is a guard only (oldest wins).
-- 2. The owner's message in a HELD view room wakes the session in charge:
--    0602's function, with 'view' beside the other kinds.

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
    AND context_object_type = 'view'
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
    AND "context_object_type" IN ('document', 'entity', 'track', 'view');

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
     AND c.context_object_type IN ('document', 'entity', 'track', 'view');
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
