-- Migration: 0549_session_activity_on_back_stamp.sql
--
-- `session_activity` (0548) also follows an event stamped with its session
-- AFTER it was written (finding 52c3d4bd; design "One event log that
-- scales", pod document 4bf699b6, option L1).
--
-- 0548's triggers fire AFTER INSERT only. The playbook-run worker stamps the
-- event that triggered a run with the run's session once the session exists
-- (`backStampEventSession`, packages/jobs/src/workers/steps/playbook-run.ts:
-- `UPDATE events SET session_id = $1 WHERE id = $2 AND session_id IS NULL`),
-- so that event never reached `session_activity`, and liveness, which reads
-- the projection instead of the log since 0548, missed it.
--
-- This migration is THE current definition of the session activity rule in
-- SQL: it re-creates 0548's insert trigger unchanged beside the new update
-- trigger, so the tripwire `event-projections-parity` reads every copy of the
-- rule in one file (the newest that attaches `synap_project_session_activity`)
-- and holds it equal to SESSION_ACTIVITY_RULE (session-liveness.ts). A later
-- change to the rule re-creates both triggers again, in a newer migration.
--
-- The function is 0548's, unchanged: it reads NEW only, so an UPDATE row
-- projects exactly as the same row inserted would. The update trigger fires
-- only when `session_id` changes to a session (`UPDATE OF session_id` plus
-- `OLD.session_id IS DISTINCT FROM NEW.session_id`) and the row passes the
-- rule. A move from one session to another leaves the old session's pointer
-- in place: no writer moves an event between sessions (the back-stamp is
-- guarded on NULL).
--
-- Backfill: 0548's session_activity backfill again, bounded to events since
-- 18 Dec 2026 (0548 merged 19 Dec 2026 04:51 UTC, its backfill read all
-- history; a day of lead covers a back-stamped event older than the deploy,
-- as SESSION_ACTIVITY_LEAD_MS does in the liveness read). Newest wins, so a
-- row the triggers wrote stays. Idempotent: triggers dropped first, the
-- backfill upserts newest-wins.

DROP TRIGGER IF EXISTS trg_events_project_session_activity ON events;
CREATE TRIGGER trg_events_project_session_activity
  AFTER INSERT ON events
  FOR EACH ROW
  WHEN (
    NEW.session_id IS NOT NULL
    AND NEW.type LIKE '%.completed'
    AND NOT (
      NEW.subject_type IN ('focus_session', 'session')
      AND split_part(NEW.type, '.', 2) NOT IN (
        'create', 'start', 'close', 'complete', 'cancel', 'revert'
      )
    )
  )
  EXECUTE FUNCTION synap_project_session_activity();

DROP TRIGGER IF EXISTS trg_events_project_session_activity_upd ON events;
CREATE TRIGGER trg_events_project_session_activity_upd
  AFTER UPDATE OF session_id ON events
  FOR EACH ROW
  WHEN (
    OLD.session_id IS DISTINCT FROM NEW.session_id
    AND NEW.session_id IS NOT NULL
    AND NEW.type LIKE '%.completed'
    AND NOT (
      NEW.subject_type IN ('focus_session', 'session')
      AND split_part(NEW.type, '.', 2) NOT IN (
        'create', 'start', 'close', 'complete', 'cancel', 'revert'
      )
    )
  )
  EXECUTE FUNCTION synap_project_session_activity();

-- ── Backfill since 0548 (newest wins) ───────────────────────────────────────
INSERT INTO session_activity AS sa
  (session_id, user_id, workspace_key, subject_key, event_id, event_at)
SELECT DISTINCT ON (k.session_id, k.user_id, k.workspace_key, k.subject_key)
  k.session_id, k.user_id, k.workspace_key, k.subject_key, k.id, k.ts
FROM (
  SELECT
    e.session_id,
    e.user_id,
    COALESCE(e.workspace_id, '') || '|' || COALESCE(e.data->>'workspaceId', '') AS workspace_key,
    CASE WHEN e.subject_type = 'focus_session' THEN e.subject_id ELSE '' END AS subject_key,
    e.id,
    e."timestamp" AS ts
  FROM events e
  WHERE e."timestamp" >= TIMESTAMPTZ '2026-12-18 00:00:00+00'
    AND e.session_id IS NOT NULL
    AND e.type LIKE '%.completed'
    AND NOT (
      e.subject_type IN ('focus_session', 'session')
      AND split_part(e.type, '.', 2) NOT IN (
        'create', 'start', 'close', 'complete', 'cancel', 'revert'
      )
    )
) k
ORDER BY k.session_id, k.user_id, k.workspace_key, k.subject_key, k.ts DESC, k.id DESC
ON CONFLICT (session_id, user_id, workspace_key, subject_key) DO UPDATE
  SET event_id = EXCLUDED.event_id, event_at = EXCLUDED.event_at
  WHERE (sa.event_at, sa.event_id) < (EXCLUDED.event_at, EXCLUDED.event_id);
