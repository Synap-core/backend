/**
 * An approval may have changed what a goal's checks count: the goal is counted
 * again shortly after, off the request path.
 *
 * Enqueued by the api's `count_goal` effect (`builtin:approved-change-is-counted`).
 * The count lives in @synap/api, which @synap/jobs cannot import, so apps/api
 * fills the runner slot at boot (the ended-run-grade pattern). An unfilled slot
 * THROWS, so the job is retried, never read as done.
 */
import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";
import { db, drizzleSql } from "@synap/database";

const logger = createLogger({ module: "goal-count-worker" });

export const GOAL_COUNT_QUEUE = "goal-count";

/** What the approval changes is written by then; the hourly sweep is the floor. */
export const GOAL_COUNT_DELAY_SECONDS = 30;

export interface GoalCountJobData {
  trackId: string;
}

/**
 * Does another count of this goal still wait? Then it sees this approval too.
 * Ten approvals in a row are ten jobs and one count, the LAST one's: a
 * singleton key would keep the first, which runs too early for the others.
 */
async function anotherWaits(trackId: string, jobId: string): Promise<boolean> {
  const res: unknown = await db.execute(drizzleSql`
    SELECT 1 FROM pgboss.job
    WHERE name = ${GOAL_COUNT_QUEUE}
      AND data ->> 'trackId' = ${trackId}
      AND state IN ('created', 'retry')
      AND id <> ${jobId}::uuid
    LIMIT 1`);
  // postgres.js answers the rows, PGlite an object holding them.
  const rows = Array.isArray(res) ? res : (res as { rows: unknown[] }).rows;
  return rows.length > 0;
}

export type GoalCounter = (
  trackId: string
) => Promise<{ checked: number; changed: number; failed: number }>;

let goalCounter: GoalCounter | null = null;

export function registerGoalCounter(fn: GoalCounter): void {
  goalCounter = fn;
}

export async function handleGoalCount(
  job: Pick<PgBoss.Job, "id" | "data">
): Promise<void> {
  if (!goalCounter) {
    throw new Error("goal counter not registered: the job did not run");
  }
  const { trackId } = (job.data ?? {}) as Partial<GoalCountJobData>;
  if (!trackId) {
    logger.warn({ data: job.data }, "goal-count: malformed job, dropped");
    return;
  }
  if (await anotherWaits(trackId, job.id)) return;
  const out = await goalCounter(trackId);
  if (out.failed > 0) {
    throw new Error(`${out.failed} of the goal's counts could not be read`);
  }
  logger.info({ trackId, ...out }, "goal-count done");
}
