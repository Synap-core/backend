-- Migration: 0554_subject_entered_status.sql
--
-- Two event-log projection fixes (design "One event log that scales", pod
-- document 4bf699b6, option L1).
--
-- 1. `subject_entered_status`: when each subject last ENTERED its status,
--    as a pointer to its newest transition event. `lastTransitionAt`
--    (packages/api/src/services/status/status-facts.ts: orient's status
--    read, start-here, the goal rollups) read it from the log with no time
--    bound, because it wants the newest move ever. On the events hypertable
--    every such read planned every chunk: about 75 ms of planning per call
--    on the founder's pod, 1.6% of all statement time (19 Dec 2026). The rule
--    is the read's, unchanged:
--      - a transition event, of any `<subject>.transition.completed` type
--        (TRANSITION_EVENT_TYPES, @synap/events; the tripwire
--        `subject-entered-status-parity` holds the list below equal to it);
--      - an entity's own lifecycle only: a role's move (`data.role`) is the
--        facet's;
--      - an entry, not a re-hold: `from` = `to` is no entry.
--    Newest wins: a row moves only to a later (timestamp, id). Transition
--    events are never updated or deleted by a writer (no writer of `events`
--    outside tests does either, 20 Dec 2026), so the trigger is insert-only.
--    Deliberate: should retention ever drop old chunks (no trigger fires),
--    a subject keeps its last known entry instead of reading "unmeasured".
--
-- 2. `repo_state` (0548) follows a snapshot stamped with a session AFTER it
--    was written (finding e107b425). 0548's trigger fires AFTER INSERT only:
--    a back-stamp (`backStampEventSession`, packages/jobs/src/workers/steps/
--    playbook-run.ts) of a `dev.repo_snapshot` would leave the pointer under
--    the no-session key while the read floor judges the event by its new
--    session. Not seen on the founder's pod (19 Dec 2026: no snapshot with a
--    session in 60 days, every pointer agrees with its event), so this is a
--    guard. On such a move the snapshot projects under its new key (newest
--    wins), and the old key, when it pointed at this event, points at that
--    key's newest other snapshot, or goes when there is none. That one read
--    of the log has no time bound: it runs only on this rare move.
--
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE, DROP TRIGGER IF EXISTS, and
-- a backfill that only moves a row to a newer event.

CREATE TABLE IF NOT EXISTS subject_entered_status (
  subject_type text        NOT NULL,
  subject_id   text        NOT NULL,
  event_id     uuid        NOT NULL,
  entered_at   timestamptz NOT NULL,
  PRIMARY KEY (subject_type, subject_id)
);

CREATE OR REPLACE FUNCTION synap_project_subject_entered_status()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO subject_entered_status AS s
    (subject_type, subject_id, event_id, entered_at)
  VALUES (NEW.subject_type, NEW.subject_id, NEW.id, NEW."timestamp")
  ON CONFLICT (subject_type, subject_id) DO UPDATE
    SET event_id = EXCLUDED.event_id, entered_at = EXCLUDED.entered_at
    WHERE (s.entered_at, s.event_id) < (EXCLUDED.entered_at, EXCLUDED.event_id);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_events_project_subject_entered_status ON events;
CREATE TRIGGER trg_events_project_subject_entered_status
  AFTER INSERT ON events
  FOR EACH ROW
  WHEN (
    NEW.type IN (
      'entity.transition.completed',
      'track.transition.completed',
      'focus_session.transition.completed',
      'playbook_run.transition.completed',
      'proposal.transition.completed',
      'slot.transition.completed',
      'link.transition.completed'
    )
    AND NEW.subject_type IS NOT NULL
    AND NEW.subject_id IS NOT NULL
    AND (NEW.subject_type <> 'entity' OR NEW.data->>'role' IS NULL)
    AND NOT coalesce((NEW.data->>'from') = (NEW.data->>'to'), false)
  )
  EXECUTE FUNCTION synap_project_subject_entered_status();

-- Backfill: every transition so far (about 126k rows on the founder's pod).
INSERT INTO subject_entered_status AS s
  (subject_type, subject_id, event_id, entered_at)
SELECT DISTINCT ON (e.subject_type, e.subject_id)
  e.subject_type, e.subject_id, e.id, e."timestamp"
FROM events e
WHERE e.type IN (
    'entity.transition.completed',
    'track.transition.completed',
    'focus_session.transition.completed',
    'playbook_run.transition.completed',
    'proposal.transition.completed',
    'slot.transition.completed',
    'link.transition.completed'
  )
  AND e.subject_type IS NOT NULL
  AND e.subject_id IS NOT NULL
  AND (e.subject_type <> 'entity' OR e.data->>'role' IS NULL)
  AND NOT coalesce((e.data->>'from') = (e.data->>'to'), false)
ORDER BY e.subject_type, e.subject_id, e."timestamp" DESC, e.id DESC
ON CONFLICT (subject_type, subject_id) DO UPDATE
  SET event_id = EXCLUDED.event_id, entered_at = EXCLUDED.entered_at
  WHERE (s.entered_at, s.event_id) < (EXCLUDED.entered_at, EXCLUDED.event_id);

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
  )
  EXECUTE FUNCTION synap_project_repo_state_restamp();
