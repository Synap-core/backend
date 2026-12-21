-- Migration: 0558_subject_entered_status_ext.sql
--
-- Extends `subject_entered_status` (0556) so the last two "when did it enter
-- its status" readers leave the unbounded events read (design "Events read
-- door B2", pod document 3e3f3145, option A; founder decision 3ecea0df: keep
-- both readers' semantics, and a status with no transition event stays
-- unknown):
--
--   - `thingsInColumns` `lastMove` (packages/api/src/services/lifecycle/
--     status-groups.ts): per entity, kind or role, the `occurredAt` of the
--     LATEST move by (recordedAt, timestamp, id).
--   - `collectEdgeEvidence` (packages/database/src/services/interactions/
--     interaction-evidence.ts): per touch, the newest move TO `sent` and TO
--     `replied`.
--
-- KEY. (subject_type, subject_id, role_key, to_status):
--   - `role_key`: the entity's role slug (`data.role`), '' for the kind's own
--     lifecycle. Always '' for a subject that is not an entity (a role is an
--     entity facet's), so `lastTransitionAt` still reads the same rows as
--     under 0556.
--   - `to_status`: '' is the per-subject "ANY status" row, the one 0556
--     already kept (its rows become exactly these: role_key '' and
--     to_status ''). `lastTransitionAt` reads it unchanged. A non-empty
--     `to_status` is the newest entry INTO that status (interaction-evidence).
--     A move with no `to` makes no status row: a status with no transition
--     event stays unknown, the reader falls back as before.
--
-- POINTERS. Every row: (entered_at, event_id), the newest by (timestamp, id),
-- as 0556 (`max(timestamp)`). The "any" row also holds the SECOND pointer, the
-- latest move by (recordedAt, timestamp, id): `move_*`, with `move_occurred_at`
-- = `occurredAt`. recordedAt / occurredAt default to the event's timestamp
-- when absent. They are cast by `synap_try_timestamptz`, which answers NULL
-- for a malformed string: a bad `data.recordedAt` can never fail an insert
-- into `events` (status-groups' own read cast unguarded, and would have
-- failed the read instead).
--
-- RE-HOLDS (`from` = `to`) stay skipped, as 0556. status-groups' log read did
-- not skip them; an ENTITY cannot re-hold through the door (applyStatusMove
-- answers `unchanged` and writes no event), only a focus session does, and a
-- focus session is no reader of the second pointer.
--
-- REBUILD. The projection can be rebuilt from the log: `TRUNCATE
-- subject_entered_status`, then run this file's SQL again (the backfill runs
-- once the table holds no status row and no second pointer). 0556's SQL alone
-- no longer works on a populated table: its ON CONFLICT key
-- (subject_type, subject_id) is gone, the key is now four columns.
--
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE, DROP ... IF EXISTS, and a
-- backfill that only moves a pointer to a newer event and runs once (it is
-- skipped when a status row or a second pointer already exists).

SET LOCAL lock_timeout = '5s';

-- LOCK ORDER: `events` first, then the projection. A writer of `events` holds
-- the events row, then its trigger writes the projection; taking the
-- projection first (the ALTERs below) and `events` second could deadlock with
-- it. DROP TRIGGER takes the lock on `events` (SHARE ROW EXCLUSIVE), held to
-- the end of this one transaction, so no insert runs between the drop here
-- and the CREATE TRIGGER below.
DROP TRIGGER IF EXISTS trg_events_project_subject_entered_status ON events;

ALTER TABLE subject_entered_status
  ADD COLUMN IF NOT EXISTS role_key         text        NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS to_status        text        NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS move_event_id    uuid,
  ADD COLUMN IF NOT EXISTS move_recorded_at timestamptz,
  ADD COLUMN IF NOT EXISTS move_event_at    timestamptz,
  ADD COLUMN IF NOT EXISTS move_occurred_at timestamptz;

ALTER TABLE subject_entered_status DROP CONSTRAINT IF EXISTS subject_entered_status_pkey;
ALTER TABLE subject_entered_status
  ADD PRIMARY KEY (subject_type, subject_id, role_key, to_status);

-- A timestamptz from text, NULL when it is not one (never an error).
CREATE OR REPLACE FUNCTION synap_try_timestamptz(v text)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
  IF v IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION synap_project_subject_entered_status()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  rk  text := CASE WHEN NEW.subject_type = 'entity'
                   THEN coalesce(NEW.data->>'role', '') ELSE '' END;
  rec timestamptz := coalesce(synap_try_timestamptz(NEW.data->>'recordedAt'), NEW."timestamp");
  occ timestamptz := coalesce(synap_try_timestamptz(NEW.data->>'occurredAt'), NEW."timestamp");
BEGIN
  -- The "any status" row: the newest entry (0556) and the latest move.
  INSERT INTO subject_entered_status AS s
    (subject_type, subject_id, role_key, to_status, event_id, entered_at,
     move_event_id, move_recorded_at, move_event_at, move_occurred_at)
  VALUES (NEW.subject_type, NEW.subject_id, rk, '', NEW.id, NEW."timestamp",
          NEW.id, rec, NEW."timestamp", occ)
  ON CONFLICT (subject_type, subject_id, role_key, to_status) DO UPDATE
    SET event_id = CASE WHEN (s.entered_at, s.event_id) < (EXCLUDED.entered_at, EXCLUDED.event_id)
                        THEN EXCLUDED.event_id ELSE s.event_id END,
        entered_at = CASE WHEN (s.entered_at, s.event_id) < (EXCLUDED.entered_at, EXCLUDED.event_id)
                          THEN EXCLUDED.entered_at ELSE s.entered_at END,
        move_event_id = CASE WHEN s.move_event_id IS NULL
                               OR (s.move_recorded_at, s.move_event_at, s.move_event_id)
                                < (EXCLUDED.move_recorded_at, EXCLUDED.move_event_at, EXCLUDED.move_event_id)
                             THEN EXCLUDED.move_event_id ELSE s.move_event_id END,
        move_recorded_at = CASE WHEN s.move_event_id IS NULL
                                  OR (s.move_recorded_at, s.move_event_at, s.move_event_id)
                                   < (EXCLUDED.move_recorded_at, EXCLUDED.move_event_at, EXCLUDED.move_event_id)
                                THEN EXCLUDED.move_recorded_at ELSE s.move_recorded_at END,
        move_event_at = CASE WHEN s.move_event_id IS NULL
                               OR (s.move_recorded_at, s.move_event_at, s.move_event_id)
                                < (EXCLUDED.move_recorded_at, EXCLUDED.move_event_at, EXCLUDED.move_event_id)
                             THEN EXCLUDED.move_event_at ELSE s.move_event_at END,
        move_occurred_at = CASE WHEN s.move_event_id IS NULL
                                  OR (s.move_recorded_at, s.move_event_at, s.move_event_id)
                                   < (EXCLUDED.move_recorded_at, EXCLUDED.move_event_at, EXCLUDED.move_event_id)
                                THEN EXCLUDED.move_occurred_at ELSE s.move_occurred_at END
    WHERE (s.entered_at, s.event_id) < (EXCLUDED.entered_at, EXCLUDED.event_id)
       OR s.move_event_id IS NULL
       OR (s.move_recorded_at, s.move_event_at, s.move_event_id)
        < (EXCLUDED.move_recorded_at, EXCLUDED.move_event_at, EXCLUDED.move_event_id);

  -- The status row: the newest entry INTO `to`. No `to` (or an empty one: '' is
  -- the any-status row's key), no row.
  IF NEW.data->>'to' IS NOT NULL AND NEW.data->>'to' <> '' THEN
    INSERT INTO subject_entered_status AS s
      (subject_type, subject_id, role_key, to_status, event_id, entered_at)
    VALUES (NEW.subject_type, NEW.subject_id, rk, NEW.data->>'to', NEW.id, NEW."timestamp")
    ON CONFLICT (subject_type, subject_id, role_key, to_status) DO UPDATE
      SET event_id = EXCLUDED.event_id, entered_at = EXCLUDED.entered_at
      WHERE (s.entered_at, s.event_id) < (EXCLUDED.entered_at, EXCLUDED.event_id);
  END IF;
  RETURN NULL;
END;
$$;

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
    AND (NEW.subject_type <> 'entity' OR NEW.data->>'role' IS DISTINCT FROM '')
    AND NOT coalesce((NEW.data->>'from') = (NEW.data->>'to'), false)
  )
  EXECUTE FUNCTION synap_project_subject_entered_status();

-- Backfill, once: every transition so far (about 126k rows on the founder's
-- pod), set-based. Guarded: a pod that already holds a status row or a second
-- pointer is not scanned again.
DO $backfill$
BEGIN
  IF EXISTS (
    SELECT 1 FROM subject_entered_status
     WHERE to_status <> '' OR move_event_id IS NOT NULL
  ) THEN
    RETURN;
  END IF;

  -- The "any" rows: the newest entry, and the latest move.
  WITH t AS (
    SELECT e.subject_type, e.subject_id,
           CASE WHEN e.subject_type = 'entity' THEN coalesce(e.data->>'role', '') ELSE '' END AS role_key,
           e.id, e."timestamp" AS ts,
           coalesce(synap_try_timestamptz(e.data->>'recordedAt'), e."timestamp") AS rec,
           coalesce(synap_try_timestamptz(e.data->>'occurredAt'), e."timestamp") AS occ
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
       AND (e.subject_type <> 'entity' OR e.data->>'role' IS DISTINCT FROM '')
       AND NOT coalesce((e.data->>'from') = (e.data->>'to'), false)
  ),
  entered AS (
    SELECT DISTINCT ON (subject_type, subject_id, role_key)
           subject_type, subject_id, role_key, id, ts
      FROM t
     ORDER BY subject_type, subject_id, role_key, ts DESC, id DESC
  ),
  moved AS (
    SELECT DISTINCT ON (subject_type, subject_id, role_key)
           subject_type, subject_id, role_key, id, ts, rec, occ
      FROM t
     ORDER BY subject_type, subject_id, role_key, rec DESC, ts DESC, id DESC
  )
  INSERT INTO subject_entered_status AS s
    (subject_type, subject_id, role_key, to_status, event_id, entered_at,
     move_event_id, move_recorded_at, move_event_at, move_occurred_at)
  SELECT en.subject_type, en.subject_id, en.role_key, '', en.id, en.ts,
         mv.id, mv.rec, mv.ts, mv.occ
    FROM entered en
    JOIN moved mv USING (subject_type, subject_id, role_key)
  ON CONFLICT (subject_type, subject_id, role_key, to_status) DO UPDATE
    SET event_id = CASE WHEN (s.entered_at, s.event_id) < (EXCLUDED.entered_at, EXCLUDED.event_id)
                        THEN EXCLUDED.event_id ELSE s.event_id END,
        entered_at = CASE WHEN (s.entered_at, s.event_id) < (EXCLUDED.entered_at, EXCLUDED.event_id)
                          THEN EXCLUDED.entered_at ELSE s.entered_at END,
        move_event_id = CASE WHEN s.move_event_id IS NULL
                               OR (s.move_recorded_at, s.move_event_at, s.move_event_id)
                                < (EXCLUDED.move_recorded_at, EXCLUDED.move_event_at, EXCLUDED.move_event_id)
                             THEN EXCLUDED.move_event_id ELSE s.move_event_id END,
        move_recorded_at = CASE WHEN s.move_event_id IS NULL
                                  OR (s.move_recorded_at, s.move_event_at, s.move_event_id)
                                   < (EXCLUDED.move_recorded_at, EXCLUDED.move_event_at, EXCLUDED.move_event_id)
                                THEN EXCLUDED.move_recorded_at ELSE s.move_recorded_at END,
        move_event_at = CASE WHEN s.move_event_id IS NULL
                               OR (s.move_recorded_at, s.move_event_at, s.move_event_id)
                                < (EXCLUDED.move_recorded_at, EXCLUDED.move_event_at, EXCLUDED.move_event_id)
                             THEN EXCLUDED.move_event_at ELSE s.move_event_at END,
        move_occurred_at = CASE WHEN s.move_event_id IS NULL
                                  OR (s.move_recorded_at, s.move_event_at, s.move_event_id)
                                   < (EXCLUDED.move_recorded_at, EXCLUDED.move_event_at, EXCLUDED.move_event_id)
                                THEN EXCLUDED.move_occurred_at ELSE s.move_occurred_at END;

  -- The status rows: the newest entry INTO each status.
  INSERT INTO subject_entered_status AS s
    (subject_type, subject_id, role_key, to_status, event_id, entered_at)
  SELECT DISTINCT ON (e.subject_type, e.subject_id, rk, e.data->>'to')
         e.subject_type, e.subject_id,
         CASE WHEN e.subject_type = 'entity' THEN coalesce(e.data->>'role', '') ELSE '' END AS rk,
         e.data->>'to', e.id, e."timestamp"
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
     AND (e.subject_type <> 'entity' OR e.data->>'role' IS DISTINCT FROM '')
     AND NOT coalesce((e.data->>'from') = (e.data->>'to'), false)
     AND e.data->>'to' IS NOT NULL
     AND e.data->>'to' <> ''
   ORDER BY e.subject_type, e.subject_id, rk, e.data->>'to', e."timestamp" DESC, e.id DESC
  ON CONFLICT (subject_type, subject_id, role_key, to_status) DO UPDATE
    SET event_id = EXCLUDED.event_id, entered_at = EXCLUDED.entered_at
    WHERE (s.entered_at, s.event_id) < (EXCLUDED.entered_at, EXCLUDED.event_id);
END;
$backfill$;
