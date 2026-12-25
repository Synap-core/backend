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
 *     status are left as they are, and `metadata.recountedAt`, written after
 *     its owner was told, makes it once.
 *
 * A read that FAILED (the database was away) is not an answer: nothing is
 * recorded or said, and the check stays due.
 *
 * WHOSE RIGHTS: the run's owner's, as every grade of that run.
 *
 * WHO IS TOLD: the goal's owner, when a check that read as met does not pass.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  drizzleSql,
  eq,
  focusSessions,
  getDb,
  notifications,
  projectTracks,
  projects,
  sessionEvaluations,
} from "@synap/database";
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
import { goalOwnerToAsk } from "./goal-content.js";

const logger = createLogger({ module: "goal-recount" });

const notificationType = "track.recounted" as const;
export const GOAL_RECOUNTED_NOTIFICATION_TYPE = notificationType;

/** Checks of open goals, and of reached ones, one tick counts again. */
export const GOAL_RECOUNT_PER_TICK = 100;

/** `project_tracks.metadata`: a reached goal's checks were counted again. */
const RECOUNTED_AT = "recountedAt";

interface OneSpaceGrade {
  trackId: string;
  sessionId: string;
  userId: string;
  criterionKey: string;
  statement: string;
  params: Record<string, unknown>;
  verdict: string;
  before: string;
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
      : drizzleSql`t.status = 'completed' AND t.metadata->>'recountedAt' IS NULL`;
  const result: unknown = await db.execute(drizzleSql`
    SELECT * FROM (
      SELECT DISTINCT ON (s.track_id, e.criterion_key)
             s.track_id AS "trackId",
             s.id AS "sessionId",
             s.user_id AS "userId",
             e.criterion_key AS "criterionKey",
             coalesce(carried.c->>'statement', e.criterion_key) AS "statement",
             carried.c#>'{check,params}' AS "params",
             e.verdict AS "verdict",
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
  return (rows.length < limit || whole.length === 0 ? rows : whole).slice(0, 0);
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
    const lines = new Map<string, string[]>();
    const failed = new Set<string>();
    for (const g of await oneSpaceGrades(goals, limit)) {
      if (!lines.has(g.trackId)) lines.set(g.trackId, []);
      try {
        const now = await countNow(g);
        const before = Number(g.before);
        if (goals === "open") {
          const out = await evaluateSession({
            sessionId: g.sessionId,
            userId: g.userId,
            kinds: ["capability"],
            criterionKeys: [g.criterionKey],
            recount: { before, now },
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
          const line = describeRecount(
            before,
            "detail" in now ? now.detail : now
          );
          lines.get(g.trackId)!.push(`“${g.statement}”: ${line}`);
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
      // A reached goal is told as a whole, then marked: a failed read or a
      // notice that did not land leaves all of it for the next tick.
      if (reached && failed.has(trackId)) continue;
      if (wrong.length > 0) {
        corrected++;
        if (!(await tellOwner(trackId, wrong, reached)) && reached) continue;
      }
      if (reached) await markRecounted(trackId);
    }
  }
  return { recounted, corrected };
}

async function markRecounted(trackId: string): Promise<void> {
  const db = await getDb();
  const mark = JSON.stringify({ [RECOUNTED_AT]: new Date().toISOString() });
  await db
    .update(projectTracks)
    .set({
      metadata: drizzleSql`coalesce(${projectTracks.metadata}, '{}'::jsonb) || ${mark}::jsonb`,
    })
    .where(eq(projectTracks.id, trackId));
}

/** `true` = the owner has the notice, from now or from an earlier tick. */
async function tellOwner(
  trackId: string,
  lines: string[],
  reached: boolean
): Promise<boolean> {
  const groupKey = `${GOAL_RECOUNTED_NOTIFICATION_TYPE}:${trackId}:${reached ? "reached" : "open"}`;
  try {
    const db = await getDb();
    const [row] = await db
      .select({ track: projectTracks, workspaceId: projects.workspaceId })
      .from(projectTracks)
      .innerJoin(projects, eq(projects.id, projectTracks.projectId))
      .where(eq(projectTracks.id, trackId))
      .limit(1);
    if (!row) return true;
    const userId = await goalOwnerToAsk(row.track);
    if (reached) {
      const [already] = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, userId),
            eq(notifications.groupKey, groupKey)
          )
        )
        .limit(1);
      if (already) return true;
    }
    const { NotificationService } =
      await import("../../notifications/NotificationService.js");
    const id = await NotificationService.create({
      type: notificationType,
      userId,
      workspaceId: row.workspaceId,
      sourceType: "track",
      sourceId: trackId,
      groupKey,
      data: {
        trackId,
        trackName: row.track.name,
        lines: lines.join(" "),
        next: reached
          ? "The goal stays reached; reopen it if it is not."
          : "The goal is still open, and so is the check.",
      },
    });
    return Boolean(id);
  } catch (err) {
    logger.error({ err, goalId: trackId }, "goal recount: owner not told");
    return false;
  }
}
