/**
 * THE FIRST COUNT of a goal's check nobody has graded, once an hour.
 *
 * A run carries the goal's counted check, the work is done and the owner said
 * yes, but the run is waiting at a step or was closed before it graded
 * anything. The goal then showed nothing, and the hourly re-check
 * (`goal-recheck.ts`) starts from a grade. So the pod counts such a check
 * itself, on the latest run that carries it.
 *
 * WRITES ONLY "MET". A count that does not reach the bar, or cannot be made, is
 * no news about a check nobody has tried: nothing is written and nobody is
 * told. From the first "met" on the re-check has it, and tells when it falls.
 * Nor is one that nothing at all would pass ("no invoice is overdue"): it says
 * nothing of work done, and is left to the run.
 *
 * ONLY WHAT WAS FINISHED SINCE THE GOAL BEGAN (`countSinceGoalBegan`): the pod
 * counts by itself here, and work done before the goal is not the goal's. A
 * thing in an open status is counted as it stands. A number field
 * (`entities.aggregate`) reads only the records dated since the goal began. A
 * count of another kind (throughput, what waits on a person) is left to the run.
 *
 * WHICH: `measure.check` naming the goal, on an open goal, whose latest started
 * run that carries it is not ACTIVE (paused, stale or ended), asked today as
 * the run has it. An active run grades itself, and the count is the project's:
 * an older record could move its step on before it did anything.
 * Never one with any grade on any run of the goal AGAINST THIS SAME CHECK
 * (statement and check as the run carries them), by a count, a judge or a
 * person: a grade of a check the goal has since changed (a higher bar, other
 * words) is of another check, and does not hide a new run's. Nor one a person decided on the goal. A goal no run has worked on is
 * not here: a grade belongs to a run.
 *
 * COST: one count per check, at most {@link GOAL_FIRST_COUNT_PER_TICK} an hour;
 * the next hour goes on where this one stopped, as the re-check does.
 */
import { createLogger } from "@synap-core/core";
import {
  drizzleSql,
  focusSessions,
  getDb,
  personTimeZone,
  projectTracks,
  sessionEvaluations,
} from "@synap/database";
import { PLANNED_SESSION_STATUS } from "@synap-core/types/focus-sessions";
import { todayInTimeZone } from "@synap-core/types/time";
import {
  LIVE_TRACK_STATUSES,
  sameCriterionCheck,
} from "@synap-core/types/units";
import {
  MEASURE_CHECK_VERB,
  compareMeasure,
  describeMeasure,
  type MeasureComparator,
} from "../capabilities/measure-check.js";
import {
  UNGRADED,
  correct,
  countSinceGoalBegan,
  decisionOn,
  type MeasuredGrade,
} from "./goal-measured.js";
import { stillAsked } from "./goal-recheck.js";

const logger = createLogger({ module: "goal-first-count" });

export const GOAL_FIRST_COUNT_PER_TICK = 100;

/** The last goal the previous tick counted for. */
let after: string | null = null;

/** Tests only. */
export function resetGoalFirstCountForTests(): void {
  after = null;
}

/** By goal, after `after`; a goal's checks are never split over two ticks. */
async function ungradedChecks(
  limit: number,
  /** This goal alone: the round's place is not used. */
  onlyGoal?: string
): Promise<{ checks: MeasuredGrade[]; more: boolean }> {
  const db = await getDb();
  // Graded already: a grade with no record of its check, or of this very one.
  // The SQL drops the exact twins; whether a record that differs (a hint
  // edited) is the same check is `sameCriterionCheck`'s, below.
  const result: unknown = await db.execute(drizzleSql`
    SELECT * FROM (
    SELECT DISTINCT ON (s.track_id, x.c->>'key')
           s.track_id AS "trackId",
           s.status AS "runStatus",
           s.id AS "sessionId",
           s.user_id AS "userId",
           x.c->>'key' AS "criterionKey",
           coalesce(x.c->>'statement', x.c->>'key') AS "statement",
           x.c#>>'{check,capability}' AS "capability",
           x.c#>'{check,params}' AS "params",
           x.c->'check' AS "check",
           ${UNGRADED}::text AS "verdict",
           NULL AS "before",
           t.user_id AS "goalUserId",
           t.criteria AS "asked",
           extract(epoch FROM t.created_at) * 1000 AS "goalBegan",
           (SELECT coalesce(jsonb_agg(e.criterion), '[]'::jsonb)
              FROM ${sessionEvaluations} e
              JOIN ${focusSessions} es ON es.id = e.session_id
             WHERE es.track_id = s.track_id
               AND e.criterion_key = x.c->>'key') AS "gradedAs"
    FROM ${focusSessions} s
    JOIN ${projectTracks} t ON t.id = s.track_id
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(s.criteria) = 'array'
           THEN s.criteria ELSE '[]'::jsonb END
    ) AS x(c)
    WHERE t.status IN (${drizzleSql.join(
      LIVE_TRACK_STATUSES.map((v) => drizzleSql`${v}`),
      drizzleSql`, `
    )})
      ${onlyGoal ? drizzleSql`AND s.track_id = ${onlyGoal}::uuid` : drizzleSql``}
      ${!onlyGoal && after ? drizzleSql`AND s.track_id > ${after}::uuid` : drizzleSql``}
      AND s.status NOT IN (${PLANNED_SESSION_STATUS}, 'scheduled')
      AND x.c#>>'{check,capability}' = ${MEASURE_CHECK_VERB}
      AND x.c#>>'{check,params,params,trackId}' = s.track_id::text
      AND NOT EXISTS (
        SELECT 1 FROM ${sessionEvaluations} e
        JOIN ${focusSessions} es ON es.id = e.session_id
        WHERE es.track_id = s.track_id AND e.criterion_key = x.c->>'key'
          AND (
            e.criterion IS NULL
            OR (
              trim(e.criterion->>'statement') = trim(coalesce(x.c->>'statement', x.c->>'key'))
              AND e.criterion->'check' = x.c->'check'
            )
          )
      )
    ORDER BY s.track_id, x.c->>'key', s.created_at DESC
    ) latest
    WHERE latest."runStatus" <> 'active'
    ORDER BY latest."trackId", latest."criterionKey"
    LIMIT ${limit}
  `);
  // `execute` resolves to the rows (postgres-js) or to `{ rows }` (pglite).
  const rows = (
    Array.isArray(result) ? result : (result as { rows: unknown[] }).rows
  ) as Array<MeasuredGrade & { gradedAs: unknown }>;
  const last = rows.at(-1)?.trackId;
  const whole = rows.filter((r) => r.trackId !== last);
  const more = rows.length === limit;
  const page = more && whole.length > 0 ? whole : rows;
  return {
    // The ONE rule of "the same check" (a hint edited is still the same one).
    checks: page
      .filter((r) => !gradedAsThis(r))
      .map(({ gradedAs: _graded, ...r }) => r),
    more,
  };
}

/** Was this very check graded already, by any run of the goal? */
function gradedAsThis(r: MeasuredGrade & { gradedAs: unknown }): boolean {
  const graded = Array.isArray(r.gradedAs) ? r.gradedAs : [];
  return graded.some((c: unknown) => {
    const g = c as { statement?: unknown; check?: unknown } | null;
    return (
      !!g &&
      typeof g.check === "object" &&
      g.check !== null &&
      sameCriterionCheck(
        r.criterionKey,
        {
          statement: typeof g.statement === "string" ? g.statement : "",
          check: g.check as MeasuredGrade["check"],
        },
        { statement: r.statement, check: r.check }
      )
    );
  });
}

/** Would a project where nothing was done pass it? */
function metByNothing(g: MeasuredGrade): boolean {
  const { comparator, threshold } = g.params as {
    comparator?: MeasureComparator;
    threshold: number;
  };
  return compareMeasure(0, comparator ?? "gte", threshold);
}

/** One check's failure never stops the others. A failed listing THROWS. */
export async function countUngradedChecks(
  limit: number = GOAL_FIRST_COUNT_PER_TICK,
  /** This goal alone, now: the hourly round keeps its place. */
  onlyGoal?: string
): Promise<{ checked: number; met: number; failed: number }> {
  const { checks, more } = await ungradedChecks(limit, onlyGoal);
  if (!onlyGoal) after = more ? (checks.at(-1)?.trackId ?? null) : null;
  let checked = 0;
  let met = 0;
  let failed = 0;
  for (const g of checks) {
    if (!stillAsked(g) || decisionOn(g.asked, g.criterionKey)) continue;
    if (metByNothing(g)) continue;
    checked++;
    try {
      const now = await countSinceGoalBegan(g);
      if (!now || !("passed" in now) || !now.passed) continue;
      const day = todayInTimeZone(
        await personTimeZone(await getDb(), g.userId)
      );
      const said = `Counted on ${day}. ${describeMeasure(now.detail)}`;
      if (await correct(g, now, said, null)) met++;
    } catch (err) {
      failed++;
      logger.error(
        { err, goalId: g.trackId, criterionKey: g.criterionKey },
        "goal first count: a count could not be read; tried again"
      );
    }
  }
  return { checked, met, failed };
}
