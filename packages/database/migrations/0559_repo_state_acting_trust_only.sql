-- Migration: 0559_repo_state_acting_trust_only.sql
--
-- `repo_state` (0548) projects the newest `dev.repo_snapshot` per repo. It
-- must project only snapshots a hold may ACT on (connected sources, wave 1,
-- slice 2; decision bc17d17f).
--
-- Why: a snapshot from a source that holds only a shared secret is recorded
-- with `data.trust = 'asserted'` and no hold, Wait or blocker acts on it. A
-- `main:` hold reads the newest snapshot through this projection, then drops
-- the rows it does not act on. When the pointer moved to an `asserted`
-- snapshot, the keyed one it replaced was no longer reachable, so the hold
-- saw NOTHING until the next keyed snapshot. The projection now skips a
-- snapshot a hold would not act on, so the pointer stays on the newest one
-- it would.
--
-- The rule is an ALLOW-LIST, as the reader's: `data.trust` `keyed` or
-- `system`, or none recorded (a row written before 0555 stamped it, which
-- always acted). A level this migration does not know acts on nothing.
--
-- This migration is THE current definition of the `repo_state` trigger: it
-- re-creates 0548's trigger with the new WHEN (the tripwire
-- `event-projections-parity` reads the newest file that attaches the
-- function). The function is 0548's, unchanged.
--
-- Backfill: a pointer that stands on a snapshot a hold would not act on moves
-- to the newest one it would (from the last 30 days: a hold reads snapshots
-- since its own pause, which is never older), or goes when there is none.
-- Idempotent: the trigger is dropped first, the repair does nothing once no
-- pointer stands on such a snapshot.

SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS trg_events_project_repo_state ON events;
CREATE TRIGGER trg_events_project_repo_state
  AFTER INSERT ON events
  FOR EACH ROW
  WHEN (
    NEW.type = 'dev.repo_snapshot'
    AND NEW.data->>'repo' IS NOT NULL
    AND COALESCE(NEW.data->>'trust', 'keyed') IN ('keyed', 'system')
  )
  EXECUTE FUNCTION synap_project_repo_state();

-- The back-stamp trigger of 0556 follows the same rule: it fires only for a
-- snapshot a hold would act on, and the newest other snapshot it falls back
-- to is one too.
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
       AND COALESCE(e.session_id::text, '') = old_key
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

DROP TRIGGER IF EXISTS trg_events_project_repo_state_restamp ON events;
CREATE TRIGGER trg_events_project_repo_state_restamp
  AFTER UPDATE OF session_id ON events
  FOR EACH ROW
  WHEN (
    OLD.session_id IS DISTINCT FROM NEW.session_id
    AND NEW.type = 'dev.repo_snapshot'
    AND NEW.data->>'repo' IS NOT NULL
    AND COALESCE(NEW.data->>'trust', 'keyed') IN ('keyed', 'system')
  )
  EXECUTE FUNCTION synap_project_repo_state_restamp();

-- Repair 1: a pointer on such a snapshot moves to the newest acting one.
UPDATE repo_state rs
   SET event_id = k.id, event_at = k.ts
  FROM (
    SELECT DISTINCT ON (s.repo, s.user_id, s.workspace_key, s.session_key)
      s.repo, s.user_id, s.workspace_key, s.session_key, s.id, s.ts
    FROM (
      SELECT
        lower(e.data->>'repo') AS repo,
        e.user_id,
        COALESCE(e.workspace_id, '') || '|' || COALESCE(e.data->>'workspaceId', '') AS workspace_key,
        COALESCE(e.session_id::text, '') AS session_key,
        e.id,
        e."timestamp" AS ts
      FROM events e
      WHERE e.type = 'dev.repo_snapshot'
        AND e.data->>'repo' IS NOT NULL
        AND e."timestamp" > now() - interval '30 days'
        AND COALESCE(e.data->>'trust', 'keyed') IN ('keyed', 'system')
    ) s
    ORDER BY s.repo, s.user_id, s.workspace_key, s.session_key, s.ts DESC, s.id DESC
  ) k
 WHERE rs.repo = k.repo
   AND rs.user_id = k.user_id
   AND rs.workspace_key = k.workspace_key
   AND rs.session_key = k.session_key
   AND EXISTS (
     SELECT 1 FROM events p
      WHERE p.id = rs.event_id
        AND p."timestamp" = rs.event_at
        AND COALESCE(p.data->>'trust', 'keyed') NOT IN ('keyed', 'system')
   );

-- Repair 2: a pointer still on such a snapshot (no acting one to move to) goes.
DELETE FROM repo_state rs
 WHERE EXISTS (
   SELECT 1 FROM events p
    WHERE p.id = rs.event_id
      AND p."timestamp" = rs.event_at
      AND COALESCE(p.data->>'trust', 'keyed') NOT IN ('keyed', 'system')
 );
