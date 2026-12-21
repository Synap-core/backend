-- Migration: 0558_repo_state_acting_trust_only.sql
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
