-- Migration: 0550_session_agent_clock.sql
--
-- The needs-you agent clock's events terms as a projection of the `events`
-- log, written in the SAME transaction as their event: design "One event log
-- that scales" (pod document 4bf699b6, phase P3), finding bd3aae2b, pod
-- session e10afc2f.
--
-- Per session: `write_at`, the newest event an agent wrote on it
-- (`agent_user_id IS NOT NULL`), and `work_at`, the newest of those that is
-- not the asking itself (NEEDS_YOU_ASKING_EVENT_TYPES,
-- @synap-core/types/needs-you/rule; `session-agent-clock.pglite.test.ts`
-- keeps every list below equal to it). Exactly
-- the two maxima `sessionAgentEventClocks` (needs-you-predicate.ts) computed
-- over the log for a page with no time bound: the reader that SHOWS the
-- clock (`readSessionAgentWorkAt`: the runs feed, the liveness card). That
-- read planned and decompressed every chunk of the hypertable, the events
-- are not segmented by session (MEASURED on the founder's pod, 19 Dec 2026:
-- one session, plan 108 ms + exec 98 ms, 84,638 agent rows read for 15).
--
-- The clock has no visibility floor (it reads every agent event of a
-- session the caller already holds), so the key is the session alone and the
-- row holds the two instants, not a pointer to an event.
--
-- Written by triggers, so every writer of `events` feeds it unedited:
--   - INSERT: newest wins (`GREATEST` skips a NULL `work_at`).
--   - UPDATE of a column the clock reads (the playbook run's back-stamp of
--     `session_id` on its trigger event, `playbook-run.ts`): the new row is
--     added as an insert is; a row that counted before is recomputed on its
--     old session, the one case a maximum can go down.
--   - DELETE of a row that counted: its session is recomputed.
-- A recompute reads that one session's agent events, all time; nothing in
-- the code today updates or deletes a counted row.
--
-- Backfill after the triggers exist (one transaction, so no insert is missed
-- between the two). MEASURED on the founder's pod (read-only, 19 Dec 2026):
-- 3,537 sessions from 32,056 agent events, ~0.5 s; inserts into `events`
-- wait for that time (CREATE TRIGGER locks the table). Idempotent.

CREATE TABLE IF NOT EXISTS "session_agent_clock" (
  "session_id" uuid        PRIMARY KEY,
  "write_at"   timestamptz NOT NULL,
  "work_at"    timestamptz
);

-- The exact maxima of one session over the log, under a lock on its row so a
-- concurrent insert's upsert waits and then applies on top.
CREATE OR REPLACE FUNCTION synap_session_agent_clock_recompute(sid uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  w timestamptz;
  k timestamptz;
BEGIN
  PERFORM 1 FROM session_agent_clock WHERE session_id = sid FOR UPDATE;
  SELECT max(e."timestamp"),
         max(e."timestamp") FILTER (
           WHERE e.type NOT IN ('focus_session.slot_asked.completed'))
    INTO w, k
    FROM events e
   WHERE e.session_id = sid AND e.agent_user_id IS NOT NULL;
  IF w IS NULL THEN
    DELETE FROM session_agent_clock WHERE session_id = sid;
  ELSE
    INSERT INTO session_agent_clock (session_id, write_at, work_at)
    VALUES (sid, w, k)
    ON CONFLICT (session_id) DO UPDATE
      SET write_at = EXCLUDED.write_at, work_at = EXCLUDED.work_at;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION synap_project_session_agent_clock()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE')
     AND OLD.session_id IS NOT NULL AND OLD.agent_user_id IS NOT NULL THEN
    PERFORM synap_session_agent_clock_recompute(OLD.session_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE')
     AND NEW.session_id IS NOT NULL AND NEW.agent_user_id IS NOT NULL THEN
    INSERT INTO session_agent_clock AS c (session_id, write_at, work_at)
    VALUES (
      NEW.session_id,
      NEW."timestamp",
      CASE WHEN NEW.type NOT IN ('focus_session.slot_asked.completed')
           THEN NEW."timestamp" END
    )
    ON CONFLICT (session_id) DO UPDATE
      SET write_at = GREATEST(c.write_at, EXCLUDED.write_at),
          work_at = GREATEST(c.work_at, EXCLUDED.work_at);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_events_project_session_agent_clock ON events;
CREATE TRIGGER trg_events_project_session_agent_clock
  AFTER INSERT ON events
  FOR EACH ROW
  WHEN (NEW.session_id IS NOT NULL AND NEW.agent_user_id IS NOT NULL)
  EXECUTE FUNCTION synap_project_session_agent_clock();

DROP TRIGGER IF EXISTS trg_events_session_agent_clock_update ON events;
CREATE TRIGGER trg_events_session_agent_clock_update
  AFTER UPDATE OF session_id, agent_user_id, type, "timestamp" ON events
  FOR EACH ROW
  WHEN (
    (OLD.session_id IS NOT NULL AND OLD.agent_user_id IS NOT NULL)
    OR (NEW.session_id IS NOT NULL AND NEW.agent_user_id IS NOT NULL)
  )
  EXECUTE FUNCTION synap_project_session_agent_clock();

DROP TRIGGER IF EXISTS trg_events_session_agent_clock_delete ON events;
CREATE TRIGGER trg_events_session_agent_clock_delete
  AFTER DELETE ON events
  FOR EACH ROW
  WHEN (OLD.session_id IS NOT NULL AND OLD.agent_user_id IS NOT NULL)
  EXECUTE FUNCTION synap_project_session_agent_clock();

-- ── Backfill (exact maxima; newest wins over a row a trigger already wrote) ──
INSERT INTO session_agent_clock AS c (session_id, write_at, work_at)
SELECT e.session_id,
       max(e."timestamp"),
       max(e."timestamp") FILTER (
         WHERE e.type NOT IN ('focus_session.slot_asked.completed'))
  FROM events e
 WHERE e.session_id IS NOT NULL AND e.agent_user_id IS NOT NULL
 GROUP BY e.session_id
ON CONFLICT (session_id) DO UPDATE
  SET write_at = GREATEST(c.write_at, EXCLUDED.write_at),
      work_at = GREATEST(c.work_at, EXCLUDED.work_at);
