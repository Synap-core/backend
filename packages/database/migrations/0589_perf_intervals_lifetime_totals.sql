-- 0589: perf intervals recorded before the stats_reset fix hold lifetime totals.
--
-- From 0570 until 10d7efa26d a microsecond difference made every snapshot read
-- as a reset, so each 10-minute interval stored everything pg_stat_statements
-- had counted since it was last reset (live pod: 137 intervals, 23-24 Dec 2026).
-- Those intervals are marked `unavailable` with the reason, so the report leaves
-- them out and says how many. Nothing is deleted: totals and statement rows stay.
--
-- The mark: nearly every statement "restarted" (live: 99-100% in the bad ones,
-- at most 6% in the others), bounded to the days the bug could run so that a
-- real pg_stat_statements_reset later is never caught. Safe to run again.
UPDATE "perf_intervals"
   SET "status" = 'unavailable',
       "reason" = 'recorded before the stats_reset fix: it holds lifetime totals, not this interval'
 WHERE "status" = 'measured'
   AND "ended_at" < '2026-12-25T00:00:00Z'
   AND "statements" > 0
   AND "reset_statements" >= 0.9 * "statements";
