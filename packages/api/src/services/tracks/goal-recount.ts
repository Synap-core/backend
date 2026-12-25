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
 * number with no `scope` (`MeasureDetail.scope`, written since). The recount
 * adds a grade of its own, so a check is counted again once and never twice.
 *
 * HOW: through the one evaluation door (`evaluateSession`, `recount`), as the
 * run's owner, on the run that gave the grade. The old grade stays; the new
 * one says it was counted again. A person's grade is final and is left alone.
 *
 * WHO IS TOLD: the goal's owner, when a check that read as met no longer
 * passes. A goal already ended is never reopened here: it is said.
 */
import { createLogger } from "@synap-core/core";
import {
  drizzleSql,
  eq,
  focusSessions,
  getDb,
  projectTracks,
  projects,
  sessionEvaluations,
} from "@synap/database";
import { trackStatusCategory } from "@synap-core/types/units";
import { MEASURE_CHECK_VERB } from "../capabilities/measure-check.js";
import { evaluateSession } from "../focus-sessions/evaluations/evaluate.js";
import { goalOwnerToAsk } from "./goal-content.js";

const logger = createLogger({ module: "goal-recount" });

const notificationType = "track.recounted" as const;
export const GOAL_RECOUNTED_NOTIFICATION_TYPE = notificationType;

/** Checks one tick counts again; the rest wait for the next. */
export const GOAL_RECOUNT_PER_TICK = 200;

interface OneSpaceGrade {
  trackId: string;
  sessionId: string;
  userId: string;
  criterionKey: string;
  statement: string | null;
  verdict: string;
}

/** The goals' checks whose latest measured grade counted one space. THROWS. */
async function oneSpaceGrades(limit: number): Promise<OneSpaceGrade[]> {
  const db = await getDb();
  const result: unknown = await db.execute(drizzleSql`
    SELECT * FROM (
      SELECT DISTINCT ON (s.track_id, e.criterion_key)
             s.track_id AS "trackId",
             s.id AS "sessionId",
             s.user_id AS "userId",
             e.criterion_key AS "criterionKey",
             carried.c->>'statement' AS "statement",
             e.verdict AS "verdict",
             e.evidence AS "evidence"
      FROM ${sessionEvaluations} e
      JOIN ${focusSessions} s ON s.id = e.session_id
      JOIN LATERAL (
        SELECT t.c FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(s.criteria) = 'array'
               THEN s.criteria ELSE '[]'::jsonb END
        ) AS t(c)
        WHERE t.c->>'key' = e.criterion_key
          AND t.c#>>'{check,params,params,trackId}' = s.track_id::text
        LIMIT 1
      ) carried ON true
      WHERE s.track_id IS NOT NULL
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
    WHERE latest."evidence"#>>'{result,value}' IS NOT NULL
      AND latest."evidence"#>>'{result,scope}' IS NULL
    LIMIT ${limit}
  `);
  // `execute` resolves to the rows (postgres-js) or to `{ rows }` (pglite).
  return (
    Array.isArray(result) ? result : (result as { rows: unknown[] }).rows
  ) as OneSpaceGrade[];
}

/**
 * Count again, and tell the owners. One check's failure never stops the
 * others; it is still due at the next tick. A failed listing THROWS.
 */
export async function recountGoalChecks(
  limit: number = GOAL_RECOUNT_PER_TICK
): Promise<{ recounted: number; corrected: number }> {
  let recounted = 0;
  const noLongerMet = new Map<string, string[]>();
  for (const g of await oneSpaceGrades(limit)) {
    try {
      const out = await evaluateSession({
        sessionId: g.sessionId,
        userId: g.userId,
        kinds: ["capability"],
        criterionKeys: [g.criterionKey],
        recount: true,
      });
      const now =
        out.status === "evaluated"
          ? out.results.find((r) => r.key === g.criterionKey)
          : undefined;
      if (now?.status !== "recorded") continue;
      recounted++;
      if (g.verdict === "pass" && now.verdict !== "pass") {
        noLongerMet.set(g.trackId, [
          ...(noLongerMet.get(g.trackId) ?? []),
          g.statement ?? g.criterionKey,
        ]);
      }
    } catch (err) {
      logger.error(
        { err, goalId: g.trackId, criterionKey: g.criterionKey },
        "goal recount: one check failed"
      );
    }
  }
  for (const [trackId, statements] of noLongerMet) {
    await tellOwner(trackId, statements);
  }
  return { recounted, corrected: noLongerMet.size };
}

async function tellOwner(trackId: string, statements: string[]) {
  try {
    const db = await getDb();
    const [row] = await db
      .select({ track: projectTracks, workspaceId: projects.workspaceId })
      .from(projectTracks)
      .innerJoin(projects, eq(projects.id, projectTracks.projectId))
      .where(eq(projectTracks.id, trackId))
      .limit(1);
    if (!row) return;
    const { NotificationService } =
      await import("../../notifications/NotificationService.js");
    const category = trackStatusCategory(row.track.status);
    const ended = category === "done" || category === "lost";
    await NotificationService.create({
      type: notificationType,
      userId: await goalOwnerToAsk(row.track),
      workspaceId: row.workspaceId,
      sourceType: "track",
      sourceId: trackId,
      groupKey: `${GOAL_RECOUNTED_NOTIFICATION_TYPE}:${trackId}`,
      data: {
        trackId,
        trackName: row.track.name,
        criteria: statements.map((s) => `“${s}”`).join(", "),
        next: ended
          ? "The goal stays ended; reopen it if it is not done."
          : "The goal is still open and the check is open again.",
      },
    });
  } catch (err) {
    logger.error({ err, goalId: trackId }, "goal recount: owner not told");
  }
}
