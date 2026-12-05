/**
 * work.time_in_stage — how long work sits in one stage.
 *
 * Measures: the hours a work session (`./population.ts`) spent in a stage,
 *   for every stage EXIT inside the window: an exit is the next entry of the
 *   session's stage ledger (`focus_sessions.stage_history`, 0382, oldest
 *   first; the one writer is `appendSessionStageHistory`,
 *   `@synap/database` `utils/session-stage-history.ts`, entries
 *   `{stageKey, fromStage, enteredAt, ...}`). The time is next.enteredAt -
 *   this.enteredAt. A close is not a stage exit (the ledger records stages
 *   entered only).
 * Value: the median (p50) in hours; breakdown {p50, p90, exits}. The
 *   percentiles are computed in SQL, one read, bounded by the window on the
 *   exit time; a session closed before the window is not read at all.
 * Window: 30 days. Cadence: daily (the ledger is jsonb, no index serves it).
 * Mark: neutral. Null when no stage was left in the window.
 * Sample: the open work sessions that have sat longest in their current
 *   stage ("in Review for 6 days").
 */

import { and, db, drizzleSql, focusSessions, inArray } from "@synap/database";
import { IN_FLIGHT_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { rowsOf } from "../../../../utils/execute-rows.js";
import type {
  MetricContext,
  MetricDefinition,
  MetricSampleRef,
  MetricValue,
} from "../types.js";
import { sessionLabelSql, windowOf, workSessionWhere } from "./population.js";

const WINDOW_DAYS = 30;
const SAMPLE_MAX = 10;
/** The statuses of a session still being worked: active, paused (not stale). */
const OPEN_STATUSES = IN_FLIGHT_SESSION_STATUSES;

export interface TimeInStageStats {
  exits: number;
  /** Hours; null when `exits` is 0. */
  p50: number | null;
  p90: number | null;
}

export interface LongestInStage {
  id: string;
  label: string;
  stage: string;
  days: number;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** PURE: the reading of the stats and the longest-sitting sessions. */
export function shapeTimeInStage(
  s: TimeInStageStats,
  longest: readonly LongestInStage[] = []
): MetricValue {
  const sample: MetricSampleRef[] = longest.slice(0, SAMPLE_MAX).map((l) => ({
    kind: "session",
    id: l.id,
    label: l.label,
    note: `in ${l.stage} for ${Math.floor(l.days)} ${Math.floor(l.days) === 1 ? "day" : "days"}`,
  }));
  if (s.exits === 0 || s.p50 === null) {
    return {
      value: null,
      mark: "neutral",
      reason: `No work session left a stage in the last ${WINDOW_DAYS} days.`,
      breakdown: { exits: 0 },
      ...(sample.length > 0 ? { sample } : {}),
    };
  }
  const p50 = round1(s.p50);
  const p90 = round1(s.p90 ?? s.p50);
  return {
    value: p50,
    mark: "neutral",
    reason: `Over the ${s.exits} stage moves of the last ${WINDOW_DAYS} days, work sat ${p50} hours in a stage at the median, ${p90} hours for the slowest tenth.`,
    breakdown: { p50, p90, exits: s.exits },
    ...(sample.length > 0 ? { sample } : {}),
  };
}

export async function readTimeInStage(
  ctx: MetricContext
): Promise<MetricValue> {
  const { since, until } = windowOf(ctx.now, WINDOW_DAYS);
  const ledger = focusSessions.stageHistory;
  const [statRows, longestRows] = await Promise.all([
    db.execute(drizzleSql`
      with moves as (
        select
          (h.e ->> 'enteredAt')::timestamptz as entered,
          (lead(h.e ->> 'enteredAt') over (partition by ${focusSessions.id} order by h.ord))::timestamptz as left_at
        from ${focusSessions}
          cross join lateral jsonb_array_elements(${ledger}) with ordinality as h(e, ord)
        where ${workSessionWhere()}
          -- A session closed before the window has no stage exit in it: it
          -- is never exploded. (A reopen clears closed_at; updated_at is
          -- not a bound: one stage writer does not move it.)
          and (${focusSessions.closedAt} is null or ${focusSessions.closedAt} >= ${since}::timestamptz)
          and jsonb_typeof(${ledger}) = 'array'
          and jsonb_array_length(${ledger}) >= 2
      )
      select
        count(*)::int as "exits",
        percentile_cont(0.5) within group (order by extract(epoch from (left_at - entered)) / 3600.0) as "p50",
        percentile_cont(0.9) within group (order by extract(epoch from (left_at - entered)) / 3600.0) as "p90"
      from moves
      where left_at >= ${since}::timestamptz and left_at < ${until}::timestamptz`),
    db
      .select({
        id: focusSessions.id,
        label: sessionLabelSql(),
        stage: drizzleSql<string>`coalesce((select s ->> 'name' from jsonb_array_elements(case when jsonb_typeof(${focusSessions.stages}) = 'array' then ${focusSessions.stages} else '[]'::jsonb end) s where s ->> 'key' = ${focusSessions.currentStage} limit 1), ${focusSessions.currentStage})`,
        days: drizzleSql<number>`extract(epoch from (${until}::timestamptz - (${ledger} -> -1 ->> 'enteredAt')::timestamptz)) / 86400.0`,
      })
      .from(focusSessions)
      .where(
        and(
          workSessionWhere(),
          inArray(focusSessions.status, [...OPEN_STATUSES]),
          drizzleSql`${focusSessions.currentStage} is not null`,
          drizzleSql`jsonb_typeof(${ledger}) = 'array'`,
          drizzleSql`jsonb_array_length(${ledger}) >= 1`
        )
      )
      .orderBy(drizzleSql`(${ledger} -> -1 ->> 'enteredAt')::timestamptz asc`)
      .limit(SAMPLE_MAX),
  ]);
  const s = rowsOf<{
    exits: number;
    p50: number | string | null;
    p90: number | string | null;
  }>(statRows)[0];
  if (!s) throw new Error("time_in_stage: the stats read returned no row");
  const num = (v: number | string | null) => (v === null ? null : Number(v));
  return shapeTimeInStage(
    { exits: Number(s.exits), p50: num(s.p50), p90: num(s.p90) },
    longestRows.map((r) => ({
      id: r.id,
      label: String(r.label ?? "A session"),
      stage: String(r.stage),
      days: Number(r.days),
    }))
  );
}

export const timeInStageMetric: MetricDefinition = {
  key: "work.time_in_stage",
  section: "work",
  label: "Time in a stage",
  unit: "hours",
  cadence: "daily",
  windowDays: WINDOW_DAYS,
  subject: "session",
  read: readTimeInStage,
};
