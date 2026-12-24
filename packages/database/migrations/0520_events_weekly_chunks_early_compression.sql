-- Migration: 0520_events_weekly_chunks_early_compression.sql
--
-- New `events` chunks span 7 days again (0460 set 30), and a chunk compresses
-- 2 days after its range ends (0237 set 7). Session f43d415c, finding e59b8323.
--
-- Why now. 0460 widened chunks to 30 days because every read without a constant
-- time bound planned over every chunk (~100 ms on a 46-chunk pod). Those reads
-- are bounded now (backend #1895, #1896, #1905, #1906), so a read plans only the
-- chunks of its window, and the 30-day chunk's cost shows instead: with
-- compression after 7 days, up to ~37 days of events stay uncompressed. On the
-- founder's pod (14 Dec 2026, MEASURED): the chunk opened 3 Dec held 151,393
-- rows in 133 MB heap + 48 MB indexes after 11 days (~16.5 MB a day), ~600 MB
-- by its end, and a pod-wide page sorted over that whole hot chunk. With 7-day
-- chunks compressed 2 days after they close, at most ~9 days (~150 MB there)
-- stay uncompressed; compressed chunks shrink 5.9x (612 MB -> 104 MB measured).
-- A year-long read of named subjects plans ~52 chunks: 8-34 ms of planning
-- measured with today's mix of weekly chunks.
--
-- PRECONDITION. Compression must run at all: on the founder's pod the
-- compression job failed every run from 21 Nov 2026 (TimescaleDB 2.28.3 under
-- PostgreSQL 15.20; deploy/runbooks/timescaledb-update.md updates it). This
-- migration does not fix that; on a pod whose job fails it changes nothing
-- harmful, and `synap doctor` (timescaledb-jobs) says the job fails.
--
-- `set_chunk_time_interval` changes FUTURE chunks only: the open chunk keeps its
-- 30-day range. The policy is replaced in place (remove + add), so one job runs.
-- Guarded like 0237 and 0460: on a Postgres without TimescaleDB, or where
-- `events` is not a hypertable, it does nothing; a failure warns and keeps the
-- previous settings. Idempotent.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'timescaledb') THEN
    RAISE NOTICE '0520: timescaledb absent: events is a plain table, no chunk policy to set.';
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM timescaledb_information.hypertables
    WHERE hypertable_name = 'events'
      AND hypertable_schema = current_schema()
  ) THEN
    RAISE WARNING '0520: events is NOT a hypertable, chunk policy not set.';
    RETURN;
  END IF;

  PERFORM set_chunk_time_interval('events', INTERVAL '7 days');
  RAISE NOTICE '0520: new events chunks span 7 days.';

  IF EXISTS (
    SELECT 1 FROM timescaledb_information.hypertables
    WHERE hypertable_name = 'events'
      AND hypertable_schema = current_schema()
      AND compression_enabled
  ) THEN
    PERFORM remove_compression_policy('events', if_exists => true);
    PERFORM add_compression_policy('events', INTERVAL '2 days', if_not_exists => true);
    RAISE NOTICE '0520: events chunks compress 2 days after their range ends.';
  ELSE
    RAISE WARNING '0520: compression is not enabled on events; policy not changed.';
  END IF;

EXCEPTION WHEN OTHERS THEN
  RAISE WARNING '0520: could not set the events chunk policy: % (%). The previous interval and policy stay.', SQLERRM, SQLSTATE;
END $$;
