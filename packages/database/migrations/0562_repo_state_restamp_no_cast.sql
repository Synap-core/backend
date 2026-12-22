-- Migration: 0562_repo_state_restamp_no_cast.sql
--
-- The back-stamp trigger function of `repo_state` (0556, re-created by 0559)
-- found the old key's newest other snapshot with
-- `COALESCE(e.session_id::text, '') = old_key`: a uuid cast to text on every
-- row of `events`, which no index can serve (the read-performance rule bans
-- it). It now compares the uuid itself, NULL-safe (`IS NOT DISTINCT FROM`
-- OLD.session_id: the old key '' is a NULL session). No time bound is added:
-- this runs only when a snapshot's session changes, the `type` index leads
-- the scan, and a bound would drop an older fallback snapshot's pointer.
--
-- Only the function changes; every other line is 0559's. The trigger (0559)
-- is untouched, and `old_key` stays: it is the repo_state key, text.
-- Idempotent: CREATE OR REPLACE.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION synap_project_repo_state_restamp()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  r       text := lower(NEW.data->>'repo');
  ws      text := COALESCE(NEW.workspace_id, '') || '|' || COALESCE(NEW.data->>'workspaceId', '');
  old_key text := COALESCE(OLD.session_id::text, '');
  newest  record;
BEGIN
  -- The old key's row is locked FIRST: two back-stamps of snapshots in one
  -- key would otherwise each see the other's move uncommitted and could
  -- leave the key pointing at an event of another session. The second waits
  -- here, then re-reads the pointer the first left.
  PERFORM 1 FROM repo_state
   WHERE repo = r AND user_id = NEW.user_id AND workspace_key = ws
     AND session_key = old_key
     FOR UPDATE;

  -- The new key: as the same row inserted would project (0548), newest wins.
  INSERT INTO repo_state AS rs
    (repo, user_id, workspace_key, session_key, event_id, event_at)
  VALUES (r, NEW.user_id, ws, COALESCE(NEW.session_id::text, ''), NEW.id, NEW."timestamp")
  ON CONFLICT (repo, user_id, workspace_key, session_key) DO UPDATE
    SET event_id = EXCLUDED.event_id, event_at = EXCLUDED.event_at
    WHERE (rs.event_at, rs.event_id) < (EXCLUDED.event_at, EXCLUDED.event_id);

  -- The old key, when it pointed at this event: its newest other snapshot.
  IF EXISTS (
    SELECT 1 FROM repo_state
     WHERE repo = r AND user_id = NEW.user_id AND workspace_key = ws
       AND session_key = old_key AND event_id = NEW.id
  ) THEN
    SELECT e.id, e."timestamp" INTO newest
      FROM events e
     WHERE e.type = 'dev.repo_snapshot'
       AND lower(e.data->>'repo') = r
       AND e.user_id = NEW.user_id
       AND COALESCE(e.workspace_id, '') || '|' || COALESCE(e.data->>'workspaceId', '') = ws
       AND e.session_id IS NOT DISTINCT FROM OLD.session_id
       AND e.id <> NEW.id
       AND COALESCE(e.data->>'trust', 'keyed') IN ('keyed', 'system')
     ORDER BY e."timestamp" DESC, e.id DESC
     LIMIT 1;
    IF FOUND THEN
      UPDATE repo_state
         SET event_id = newest.id, event_at = newest."timestamp"
       WHERE repo = r AND user_id = NEW.user_id AND workspace_key = ws
         AND session_key = old_key;
    ELSE
      DELETE FROM repo_state
       WHERE repo = r AND user_id = NEW.user_id AND workspace_key = ws
         AND session_key = old_key;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
