-- Migration: 0548_event_projections.sql
--
-- Two projections of the `events` log, written in the SAME transaction as
-- their event: design "One event log that scales" (revision 2, pod document
-- 4bf699b6, option L1, phases P2 and P3), pod session 22221308.
--
-- The events stay in `events` (nothing is copied out or removed). A
-- projection answers "the newest X per thing" in O(1) instead of asking the
-- log, which plans and scans every chunk of the window:
--
-- - `repo_state`: the newest `dev.repo_snapshot` per repo (and per writer,
--   space and session: the parts its visibility depends on). 8 keys on the
--   founder's pod for ~2,000 snapshot rows a day (MEASURED 18 Dec 2026).
-- - `session_activity`: the newest ACTIVITY event per session (and per
--   writer and space): a `.completed` event recorded in a session, the
--   session row's own bookkeeping excluded except its lifecycle bookends
--   (`session-liveness.ts` LIVENESS_LIFECYCLE_ACTIONS; the tripwire
--   `event-projections-parity` keeps the list below equal to it).
--
-- THE KEY is every column the reader's visibility floor and filters read
-- (`access/event-visibility.ts` eventVisibleWhere: the writer `user_id`, the
-- space as `COALESCE(workspace_id, data->>'workspaceId')` and the raw
-- `workspace_id` a key's space filter reads, both held by `workspace_key`;
-- the session; for a `focus_session` subject, that subject). Every event of
-- one key is visible to a reader or none is, so "the newest visible event"
-- over the log equals "the newest of each visible key": the same answer.
--
-- A projection row is a POINTER (event_id, event_at), never a copy of the
-- event: a reader joins the event by (id, timestamp) inside its own time
-- window and applies the same visibility floor it applies to the log, so the
-- projection can never show a reader an event the log would not.
--
-- WRITTEN BY TRIGGERS, so every writer of `events` (the outbox drain, the
-- repository append, the direct inserts, raw SQL) feeds them in its own
-- transaction without being edited. Each trigger's WHEN clause is evaluated
-- on every insert; the function runs only for the rows it projects. The
-- precedent is 0297's `trg_events_session_activity_notify`, the same
-- AFTER INSERT ... FOR EACH ROW WHEN shape. A per-stream physical table
-- (design option L2) would carry the same triggers.
--
-- Newest wins: an event can arrive out of order (`occurredAt` backdates an
-- observation), so the upsert keeps the later (event_at, event_id).
--
-- Backfill: after the triggers exist (in this transaction, so no insert is
-- missed between the two), from all history. MEASURED on the founder's pod
-- (read-only): 16 repo keys in 2.0 s, 6,314 session keys in 0.45 s; inserts
-- into `events` wait for that time (CREATE TRIGGER locks the table).
-- Idempotent: the tables, functions and triggers are created if missing, the
-- backfill upserts newest-wins.

CREATE TABLE IF NOT EXISTS "repo_state" (
  "repo"          text        NOT NULL,
  "user_id"       text        NOT NULL,
  "workspace_key" text        NOT NULL DEFAULT '',
  "session_key"   text        NOT NULL DEFAULT '',
  "event_id"      uuid        NOT NULL,
  "event_at"      timestamptz NOT NULL,
  PRIMARY KEY ("repo", "user_id", "workspace_key", "session_key")
);

CREATE TABLE IF NOT EXISTS "session_activity" (
  "session_id"    uuid        NOT NULL,
  "user_id"       text        NOT NULL,
  "workspace_key" text        NOT NULL DEFAULT '',
  "subject_key"   text        NOT NULL DEFAULT '',
  "event_id"      uuid        NOT NULL,
  "event_at"      timestamptz NOT NULL,
  PRIMARY KEY ("session_id", "user_id", "workspace_key", "subject_key")
);

CREATE OR REPLACE FUNCTION synap_project_repo_state()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO repo_state AS rs
    (repo, user_id, workspace_key, session_key, event_id, event_at)
  VALUES (
    lower(NEW.data->>'repo'),
    NEW.user_id,
    COALESCE(NEW.workspace_id, '') || '|' || COALESCE(NEW.data->>'workspaceId', ''),
    COALESCE(NEW.session_id::text, ''),
    NEW.id,
    NEW."timestamp"
  )
  ON CONFLICT (repo, user_id, workspace_key, session_key) DO UPDATE
    SET event_id = EXCLUDED.event_id, event_at = EXCLUDED.event_at
    WHERE (rs.event_at, rs.event_id) < (EXCLUDED.event_at, EXCLUDED.event_id);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION synap_project_session_activity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO session_activity AS sa
    (session_id, user_id, workspace_key, subject_key, event_id, event_at)
  VALUES (
    NEW.session_id,
    NEW.user_id,
    COALESCE(NEW.workspace_id, '') || '|' || COALESCE(NEW.data->>'workspaceId', ''),
    CASE WHEN NEW.subject_type = 'focus_session' THEN NEW.subject_id ELSE '' END,
    NEW.id,
    NEW."timestamp"
  )
  ON CONFLICT (session_id, user_id, workspace_key, subject_key) DO UPDATE
    SET event_id = EXCLUDED.event_id, event_at = EXCLUDED.event_at
    WHERE (sa.event_at, sa.event_id) < (EXCLUDED.event_at, EXCLUDED.event_id);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_events_project_repo_state ON events;
CREATE TRIGGER trg_events_project_repo_state
  AFTER INSERT ON events
  FOR EACH ROW
  WHEN (NEW.type = 'dev.repo_snapshot' AND NEW.data->>'repo' IS NOT NULL)
  EXECUTE FUNCTION synap_project_repo_state();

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

-- ── Backfill (newest wins, so a row the triggers already wrote stays) ──────
INSERT INTO repo_state AS rs
  (repo, user_id, workspace_key, session_key, event_id, event_at)
SELECT DISTINCT ON (k.repo, k.user_id, k.workspace_key, k.session_key)
  k.repo, k.user_id, k.workspace_key, k.session_key, k.id, k.ts
FROM (
  SELECT
    lower(e.data->>'repo') AS repo,
    e.user_id,
    COALESCE(e.workspace_id, '') || '|' || COALESCE(e.data->>'workspaceId', '') AS workspace_key,
    COALESCE(e.session_id::text, '') AS session_key,
    e.id,
    e."timestamp" AS ts
  FROM events e
  WHERE e.type = 'dev.repo_snapshot' AND e.data->>'repo' IS NOT NULL
) k
ORDER BY k.repo, k.user_id, k.workspace_key, k.session_key, k.ts DESC, k.id DESC
ON CONFLICT (repo, user_id, workspace_key, session_key) DO UPDATE
  SET event_id = EXCLUDED.event_id, event_at = EXCLUDED.event_at
  WHERE (rs.event_at, rs.event_id) < (EXCLUDED.event_at, EXCLUDED.event_id);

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
  WHERE e.session_id IS NOT NULL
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
