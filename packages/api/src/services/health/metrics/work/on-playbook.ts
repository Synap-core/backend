/**
 * work.on_playbook — the share of work sessions started on a playbook.
 *
 * Measures: of the work sessions (`./population.ts`) STARTED in the window
 *   (`started_at`), the share that carry a `playbook_id`, split (founder Q6:
 *   show both) into CHOSEN and INHERITED. Inherited = bound by the parent
 *   rung of the binding ladder (`metadata.boundBy.rung = 'parent'`,
 *   `services/focus-sessions/bind-on-facts.ts`; rungs explicit, subject,
 *   parent, main-red). Every other playbook, a playbook set with no `boundBy`
 *   included, is chosen.
 * Window: 7 days. Mark: neutral (shown, not judged). Null when no work
 *   session started.
 * Source: `focus_sessions.playbook_id` and `metadata.boundBy`; one grouped
 *   read.
 */

import { db, drizzleSql, focusSessions } from "@synap/database";
import { rowsOf } from "../../../../utils/execute-rows.js";
import { BOUND_BY_METADATA_KEY } from "../../../focus-sessions/bind-on-facts.js";
import type { MetricContext, MetricDefinition, MetricValue } from "../types.js";
import { pct, startedInWindow } from "./population.js";

const WINDOW_DAYS = 7;
/** The rung that means "the parent's playbook, inherited". */
const INHERITED_RUNG = "parent";

export interface OnPlaybookCounts {
  started: number;
  chosen: number;
  inherited: number;
}

/** PURE: the reading of the counts. */
export function shapeOnPlaybook(c: OnPlaybookCounts): MetricValue {
  const onPlaybook = c.chosen + c.inherited;
  const breakdown = {
    started: c.started,
    onPlaybook,
    chosen: c.chosen,
    inherited: c.inherited,
  };
  if (c.started === 0) {
    return {
      value: null,
      mark: "neutral",
      reason: `No work session started in the last ${WINDOW_DAYS} days.`,
      breakdown,
    };
  }
  return {
    value: onPlaybook / c.started,
    numerator: onPlaybook,
    denominator: c.started,
    mark: "neutral",
    reason:
      `${pct(onPlaybook, c.started)} of the ${c.started} work sessions started in the last ${WINDOW_DAYS} days follow a playbook: ` +
      `${pct(c.chosen, c.started)} chose it, ${pct(c.inherited, c.started)} inherited it from their parent session.`,
    breakdown,
  };
}

const rungSql = drizzleSql.raw(`'{${BOUND_BY_METADATA_KEY},rung}'`);

export async function readOnPlaybook(ctx: MetricContext): Promise<MetricValue> {
  const rows = rowsOf<OnPlaybookCounts>(
    await db.execute(drizzleSql`
      select
        count(*)::int as "started",
        count(*) filter (where ${focusSessions.playbookId} is not null
          and ${focusSessions.metadata} #>> ${rungSql} is distinct from ${drizzleSql.raw(`'${INHERITED_RUNG}'`)})::int as "chosen",
        count(*) filter (where ${focusSessions.playbookId} is not null
          and ${focusSessions.metadata} #>> ${rungSql} = ${drizzleSql.raw(`'${INHERITED_RUNG}'`)})::int as "inherited"
      from ${focusSessions}
      where ${startedInWindow(ctx, WINDOW_DAYS)}`)
  );
  const c = rows[0];
  if (!c) throw new Error("on_playbook: the count read returned no row");
  return shapeOnPlaybook({
    started: Number(c.started),
    chosen: Number(c.chosen),
    inherited: Number(c.inherited),
  });
}

export const onPlaybookMetric: MetricDefinition = {
  key: "work.on_playbook",
  section: "work",
  label: "Work started on a playbook",
  unit: "rate",
  cadence: "live",
  windowDays: WINDOW_DAYS,
  subject: "session",
  read: readOnPlaybook,
};
