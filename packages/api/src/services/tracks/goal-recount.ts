/**
 * COUNT AGAIN what a goal's checks counted in one space only.
 *
 * Until 2026-12-25 a goal's counted check (`measure.check` naming the goal)
 * read the RUN's space, not the project across spaces. Two wrongs stay behind
 * on goals that ran: a pass that was never true ("none is overdue", counted
 * where there are none) and is never measured again, and a fail that was never
 * true, whose spent tries stop the check for good.
 *
 * WHICH: per goal and criterion, the LATEST measured grade, when it holds a
 * number with no `scope` (`MeasureDetail.scope`, written since). A run or a
 * criterion a person graded is left alone: their word is final.
 *
 *   · An OPEN goal: counted again through the one evaluation door
 *     (`evaluateSession`, `recount`) on the run that gave the grade. The old
 *     grade stays; the new one says the day and both numbers. That new grade
 *     is what makes it once.
 *   · A goal already REACHED: its passes are counted again, its grades and its
 *     status are left as they are, and the mark on it
 *     (`goal-recount-mark.ts`) makes it once.
 *
 * A read that FAILED (the database was away) is not an answer: nothing is
 * recorded or said, and the check stays due.
 *
 * WHOSE RIGHTS: the run's owner's, as every grade of that run.
 *
 * WHO IS TOLD: the goal's owner, when a check that read as met does not pass:
 * a fact owed with the mark, and a built-in rule (`goal-recount-notice.ts`).
 */
import { createLogger } from "@synap-core/core";
import {
  drizzleSql,
  eq,
  focusSessions,
  getDb,
  personTimeZone,
  projectTracks,
  projects,
  sessionEvaluations,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { todayInTimeZone } from "@synap-core/types/time";
import { LIVE_TRACK_STATUSES } from "@synap-core/types/units";
import {
  MEASURE_CHECK_VERB,
  describeRecount,
  type MeasureDetail,
} from "../capabilities/measure-check.js";
import {
  isNotMeasurable,
  runMeasureCheck,
} from "../capabilities/measure-check-read.js";
import { evaluateSession } from "../focus-sessions/evaluations/evaluate.js";
import { goalCountOf } from "./goal-count-reader.js";
import {
  RECOUNTED_KEY,
  readRecounted,
  type GoalRecounted,
  type RecountedLine,
} from "./goal-recount-mark.js";

const logger = createLogger({ module: "goal-recount" });

/** Checks of open goals, and of reached ones, one tick counts again. */
export const GOAL_RECOUNT_PER_TICK = 100;

interface OneSpaceGrade {
  trackId: string;
  sessionId: string;
  userId: string;
  criterionKey: string;
  capability: string;
  statement: string;
  params: Record<string, unknown>;
  verdict: string;
  before: string;
  /** The judge said yes to this criterion on the goal itself. */
  accepted: boolean;
}

/** The checks whose latest measured grade counted one space. THROWS. */
async function oneSpaceGrades(
  goals: "open" | "reached",
  limit: number
): Promise<OneSpaceGrade[]> {
  const db = await getDb();
  const ofGoals =
    goals === "open"
      ? drizzleSql`t.status IN (${drizzleSql.join(
          LIVE_TRACK_STATUSES.map((s) => drizzleSql`${s}`),
          drizzleSql`, `
        )})`
      : drizzleSql`t.status = 'completed' AND coalesce(t.metadata#>>'{recounted,reached}', '') <> 'true'`;
  const result: unknown = await db.execute(drizzleSql`
    SELECT * FROM (
      SELECT DISTINCT ON (s.track_id, e.criterion_key)
             s.track_id AS "trackId",
             s.id AS "sessionId",
             s.user_id AS "userId",
             e.criterion_key AS "criterionKey",
             coalesce(carried.c->>'statement', e.criterion_key) AS "statement",
             carried.c#>>'{check,capability}' AS "capability",
             carried.c#>'{check,params}' AS "params",
             e.verdict AS "verdict",
             EXISTS (
               SELECT 1 FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(t.criteria) = 'array'
                      THEN t.criteria ELSE '[]'::jsonb END
               ) AS y(c)
               WHERE y.c->>'key' = e.criterion_key
                 AND y.c#>>'{acceptance,decision}' = 'accepted'
             ) AS "accepted",
             e.evidence#>>'{result,value}' AS "before",
             e.evidence#>>'{result,scope}' AS "scope"
      FROM ${sessionEvaluations} e
      JOIN ${focusSessions} s ON s.id = e.session_id
      JOIN ${projectTracks} t ON t.id = s.track_id
      JOIN LATERAL (
        SELECT x.c FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(s.criteria) = 'array'
               THEN s.criteria ELSE '[]'::jsonb END
        ) AS x(c)
        WHERE x.c->>'key' = e.criterion_key
          AND x.c#>>'{check,capability}' = ${MEASURE_CHECK_VERB}
          AND x.c#>>'{check,params,params,trackId}' = s.track_id::text
        LIMIT 1
      ) carried ON true
      WHERE ${ofGoals}
        AND e.evaluator_kind = 'capability'
        AND e.evaluator_id = ${MEASURE_CHECK_VERB}
        AND NOT EXISTS (
          SELECT 1 FROM ${sessionEvaluations} h
          WHERE h.session_id = e.session_id
            AND h.criterion_key = e.criterion_key
            AND h.evaluator_kind = 'human'
        )
      ORDER BY s.track_id, e.criterion_key, e.created_at DESC,
               e.attempt DESC NULLS LAST
    ) latest
    WHERE latest."before" IS NOT NULL
      AND latest."scope" IS NULL
      ${goals === "reached" ? drizzleSql`AND latest."verdict" = 'pass'` : drizzleSql``}
    ORDER BY latest."trackId"
    LIMIT ${limit}
  `);
  // `execute` resolves to the rows (postgres-js) or to `{ rows }` (pglite).
  const rows = (
    Array.isArray(result) ? result : (result as { rows: unknown[] }).rows
  ) as OneSpaceGrade[];
  // A full page may stop inside a goal: that goal waits, so it is told whole.
  const last = rows.at(-1)?.trackId;
  const whole = rows.filter((r) => r.trackId !== last);
  return rows.length < limit || whole.length === 0 ? rows : whole;
}

/**
 * The check, counted now. A read that FAILED throws: nothing is recorded or
 * said, and the check is still due.
 */
async function countNow(
  g: OneSpaceGrade
): Promise<{ passed: boolean; detail: MeasureDetail } | { reason: string }> {
  try {
    return await runMeasureCheck(g.params, {
      userId: g.userId,
      workspaceId: null,
    });
  } catch (err) {
    if (!isNotMeasurable(err)) throw err;
    return { reason: err.message };
  }
}

/**
 * Count again, and tell the owners. One check's failure never stops the
 * others; it is still due at the next tick. A failed listing THROWS.
 */
export async function recountGoalChecks(
  limit: number = GOAL_RECOUNT_PER_TICK
): Promise<{ recounted: number; corrected: number }> {
  let recounted = 0;
  let corrected = 0;
  for (const goals of ["open", "reached"] as const) {
    const lines = new Map<string, RecountedLine[]>();
    const failed = new Set<string>();
    for (const g of await oneSpaceGrades(goals, limit)) {
      if (!lines.has(g.trackId)) lines.set(g.trackId, []);
      try {
        const now = await countNow(g);
        // Any later grade but a pass takes a person's yes back
        // (`deriveGoalCriteria`). A lower count may; "it cannot be counted"
        // says nothing against their yes. The check stays due.
        if (goals === "open" && g.accepted && !("passed" in now)) continue;
        const count = goalCountOf(g);
        const db = await getDb();
        const said = describeRecount(
          Number(g.before),
          "detail" in now ? now.detail : now,
          todayInTimeZone(await personTimeZone(db, g.userId))
        );
        if (goals === "open") {
          const out = await evaluateSession({
            sessionId: g.sessionId,
            userId: g.userId,
            kinds: ["capability"],
            criterionKeys: [g.criterionKey],
            recount: { said, now },
          });
          const recorded =
            out.status === "evaluated" &&
            out.results.some(
              (r) => r.key === g.criterionKey && r.status === "recorded"
            );
          if (!recorded) continue;
        }
        recounted++;
        if (g.verdict === "pass" && !("passed" in now && now.passed)) {
          lines.get(g.trackId)!.push({
            statement: g.statement,
            counted: said,
            profileSlug: count?.profileSlug ?? "",
            ...(count?.status ? { status: count.status } : {}),
          });
        }
      } catch (err) {
        failed.add(g.trackId);
        logger.error(
          { err, goalId: g.trackId, criterionKey: g.criterionKey },
          "goal recount: one check failed"
        );
      }
    }
    for (const [trackId, wrong] of lines) {
      const reached = goals === "reached";
      // A reached goal is told as a whole: a failed read leaves all of it for
      // the next tick. An open one is marked only to be told.
      if (reached ? failed.has(trackId) : wrong.length === 0) continue;
      if (wrong.length > 0) corrected++;
      try {
        await markAndTell(trackId, wrong, reached);
      } catch (err) {
        logger.error({ err, goalId: trackId }, "goal recount: owner not told");
      }
    }
  }
  return { recounted, corrected };
}

/**
 * Mark the goal and owe its owner's notice, in ONE transaction, so a crash
 * leaves both or neither. The fact is the goal's own update; the built-in rule
 * `builtin:recounted-goal-told` listens to its `recounted`. A goal told while
 * reached is not told again. THROWS: a reached goal then stays due; on an open
 * one the corrected grade already stands, and only the notice is missing.
 */
async function markAndTell(
  trackId: string,
  lines: RecountedLine[],
  reached: boolean
): Promise<void> {
  const db = await getDb();
  const mark: GoalRecounted = {
    at: new Date().toISOString(),
    reached,
    lines,
  };
  const owed = await db.transaction(async (tx) => {
    const [goal] = await tx
      .select({
        projectId: projectTracks.projectId,
        userId: projectTracks.userId,
        metadata: projectTracks.metadata,
        workspaceId: projects.workspaceId,
      })
      .from(projectTracks)
      .innerJoin(projects, eq(projects.id, projectTracks.projectId))
      .where(eq(projectTracks.id, trackId))
      .for("update", { of: projectTracks });
    if (!goal || readRecounted(goal.metadata)?.reached) return null;
    await tx
      .update(projectTracks)
      .set({
        metadata: drizzleSql`coalesce(${projectTracks.metadata}, '{}'::jsonb) || ${JSON.stringify({ [RECOUNTED_KEY]: mark })}::jsonb`,
      })
      .where(eq(projectTracks.id, trackId));
    if (lines.length === 0) return null;
    return oweEvent(tx, {
      subjectType: "track",
      action: "update",
      subjectId: trackId,
      userId: goal.userId,
      workspaceId: goal.workspaceId,
      data: {
        trackId,
        projectId: goal.projectId,
        recounted: reached ? "reached" : "open",
      },
      source: "system",
      delivery: "full",
    });
  });
  if (owed) await dispatchOwed(owed);
}
