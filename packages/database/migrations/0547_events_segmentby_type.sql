-- Migration: 0547_events_segmentby_type.sql
--
-- `events` chunks compressed from now on are segmented by (subject_type, type)
-- instead of (user_id, subject_type). Design "One event log that scales"
-- (revision 2, pod document 4bf699b6, option L1, phase P4), pod session
-- 22221308.
--
-- Why. The hot reads of the log filter on `type` (dev facts, CI runs, session
-- asks, repo snapshots). A compressed segment is the unit a filter on a
-- segment column skips WITHOUT decompressing; with `type` in the segment, a
-- read of one type decompresses only that type's batches.
--
-- Why not (user_id, subject_type, type). MEASURED on the founder's pod
-- (TimescaleDB 2.28.5, PostgreSQL 15.20, 18 Dec 2026, read-only), rows per
-- segment in the last two compressed chunks (54,140 and 60,856 rows):
--   (user_id, subject_type)        today:  55 / 68 segments, median 26 / 24.5 rows
--   (user_id, subject_type, type):        121 / 142 segments, median 11 / 14 rows
--   (subject_type, type):                 109 / 111 segments, median 13 / 19 rows
-- The median segment is far under ~1000 rows whichever we pick (most types
-- are rare); the rows themselves sit in big segments (the median ROW lives
-- in a segment of 9,611 / 12,078 rows with (subject_type, type)). `user_id`
-- adds segments that grow with the number of members, and buys no filter:
-- the visibility predicate every reader adds is `user_id = $me OR
-- workspace_id IN (…)`, an OR that cannot prune on user_id. So it goes.
--
-- Existing chunks are NOT rewritten: TimescaleDB keeps compression settings
-- per chunk (the founder's pod: one settings row per compressed chunk, 46),
-- so only chunks compressed after this migration use the new segments. The
-- orderby stays `timestamp DESC`.
--
-- Guarded like 0520: no TimescaleDB, `events` not a hypertable, or
-- compression not enabled: nothing to do. A version that refuses to change
-- the settings while compressed chunks exist raises; this block then WARNS
-- and keeps the previous settings, so the migration never fails a pod: the
-- pod keeps (user_id, subject_type), which is correct, only less selective.
-- Idempotent.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'timescaledb') THEN
    RAISE NOTICE '0547: timescaledb absent: events is a plain table, nothing to segment.';
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM timescaledb_information.hypertables
    WHERE hypertable_name = 'events'
      AND hypertable_schema = current_schema()
      AND compression_enabled
  ) THEN
    RAISE WARNING '0547: events is not a compressed hypertable, segmentby not changed.';
    RETURN;
  END IF;

  ALTER TABLE events SET (
    timescaledb.compress_segmentby = 'subject_type, type',
    timescaledb.compress_orderby = 'timestamp DESC'
  );
  RAISE NOTICE '0547: events chunks compressed from now on segment by (subject_type, type).';

EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '0547: could not change the events segmentby: % (%). The previous settings stay.', SQLERRM, SQLSTATE;
END $$;
