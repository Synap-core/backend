-- 0589: perf intervals recorded before the stats_reset fix hold lifetime totals.
--
-- From 0570 until 10d7efa26d a microsecond difference made every snapshot read
-- as a reset, so each 10-minute interval stored everything pg_stat_statements
-- had counted since it was last reset (live pod: 137 intervals, 23-24 Dec 2026).
-- Those intervals are marked `unavailable` with the reason, so the report leaves
-- them out and says how many. Nothing is deleted: totals and statement rows stay.
--
-- The mark: nearly every statement "restarted", in an interval AND in one that
-- touches it. The bug did this to every snapshot (live: 99-100%, at most 6% in
-- the good ones); a real pg_stat_statements_reset does it to one interval only.
-- No date bound: a pod may have run the faulty release at any later time.
-- Missed: a lone faulty interval between two gaps. Safe to run again.
UPDATE "perf_intervals" p
   SET "status" = 'unavailable',
       "reason" = 'recorded before the stats_reset fix: it holds lifetime totals, not this interval'
 WHERE p."status" = 'measured'
   AND p."statements" > 0
   AND p."reset_statements" >= 0.8 * p."statements"
   AND EXISTS (
     SELECT 1 FROM "perf_intervals" n
      WHERE (n."ended_at" = p."started_at" OR n."started_at" = p."ended_at")
        AND n."statements" > 0
        AND n."reset_statements" >= 0.8 * n."statements"
   );
