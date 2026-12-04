/**
 * work.filed_into_goal — the share of work sessions filed into a goal.
 *
 * Measures: of the work sessions (`./population.ts`) STARTED in the window,
 *   the share that carry a `track_id` (a goal; `idx_focus_sessions_track_id`).
 * Window: 7 days. Mark: neutral. Null when no work session started.
 * Source: `focus_sessions.track_id`; one grouped read.
 */

import { db, drizzleSql, focusSessions } from "@synap/database";
import { rowsOf } from "../../../../utils/execute-rows.js";
import type { MetricContext, MetricDefinition, MetricValue } from "../types.js";
import { pct, startedInWindow } from "./population.js";

const WINDOW_DAYS = 7;

export interface FiledIntoGoalCounts {
  started: number;
  filed: number;
}

/** PURE: the reading of the counts. */
export function shapeFiledIntoGoal(c: FiledIntoGoalCounts): MetricValue {
  const breakdown = { started: c.started, filed: c.filed };
  if (c.started === 0) {
    return {
      value: null,
      mark: "neutral",
      reason: `No work session started in the last ${WINDOW_DAYS} days.`,
      breakdown,
    };
  }
  return {
    value: c.filed / c.started,
    numerator: c.filed,
    denominator: c.started,
    mark: "neutral",
    reason: `${pct(c.filed, c.started)} of the ${c.started} work sessions started in the last ${WINDOW_DAYS} days are filed into a goal.`,
    breakdown,
  };
}

export async function readFiledIntoGoal(
  ctx: MetricContext
): Promise<MetricValue> {
  const c = rowsOf<FiledIntoGoalCounts>(
    await db.execute(drizzleSql`
      select
        count(*)::int as "started",
        count(*) filter (where ${focusSessions.trackId} is not null)::int as "filed"
      from ${focusSessions}
      where ${startedInWindow(ctx, WINDOW_DAYS)}`)
  )[0];
  if (!c) throw new Error("filed_into_goal: the count read returned no row");
  return shapeFiledIntoGoal({
    started: Number(c.started),
    filed: Number(c.filed),
  });
}

export const filedIntoGoalMetric: MetricDefinition = {
  key: "work.filed_into_goal",
  section: "work",
  label: "Work filed into a goal",
  unit: "rate",
  cadence: "live",
  windowDays: WINDOW_DAYS,
  subject: "session",
  read: readFiledIntoGoal,
};
