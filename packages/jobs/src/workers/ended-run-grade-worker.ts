/**
 * Ended-run grading: a playbook run the pod ran has ended, so its criteria are
 * graded once, off the request path.
 *
 * Enqueued by the api-side `ended-run-grade` reactor on the session's close
 * event. The rule (which runs, once per run) and the evaluation door live in
 * @synap/api, which @synap/jobs cannot import, so apps/api fills the runner
 * slot at boot (the session-recall pattern).
 *
 * RETRIES ARE SAFE: the runner claims the run on its row before it spends
 * anything, so a job that runs twice grades once. An unfilled slot THROWS, so
 * a job picked up before boot filled it is retried, never read as done.
 */
import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";
import { db, drizzleSql } from "@synap/database";
import { getBoss } from "@synap/events";

const logger = createLogger({ module: "ended-run-grade-worker" });

export const ENDED_RUN_GRADE_QUEUE = "ended-run-grade";

export interface EndedRunGradeJobData {
  sessionId: string;
  /**
   * The run ended before automatic grading existed and is graded late. Its
   * grades are marked (`BACKFILL_GRADE_EVIDENCE`), so the lessons scan asks
   * nobody anything because of them; a run filed in a goal is refused, since a
   * pass there asks the goal's judge to decide.
   */
  backfill?: true;
  /**
   * An agent closed the session itself: its checks nobody graded are graded
   * once (api `agent-close-grade.ts`), whoever worked the run.
   */
  agentClose?: true;
}

/** Below a fresh grade's 0: pg-boss works the highest priority first. */
const BACKFILL_PRIORITY = -1;

type Boss = Pick<PgBoss, "send" | "cancel">;

/** The backfill jobs not finished yet; `queuedOnly` leaves out the one running. */
async function openBackfillJobIds(queuedOnly = false): Promise<string[]> {
  const res: unknown = await db.execute(drizzleSql`
    SELECT id FROM pgboss.job
    WHERE name = ${ENDED_RUN_GRADE_QUEUE}
      AND data ->> 'backfill' = 'true'
      AND (state IN ('created', 'retry')
        OR (state = 'active' AND NOT ${queuedOnly}::boolean))`);
  // postgres.js answers the rows, PGlite an object holding them.
  const rows = Array.isArray(res) ? res : (res as { rows: unknown[] }).rows;
  return (rows as Array<{ id: string }>).map((r) => r.id);
}

/** The queue of old-run grades. The caller starts pg-boss (`startBoss`). */
export const backfillQueue = {
  unfinished: async () => (await openBackfillJobIds()).length,
  /** One job per run, behind every fresh grade. */
  async send(sessionIds: readonly string[], boss: Boss = getBoss()) {
    for (const sessionId of sessionIds) {
      await boss.send(
        ENDED_RUN_GRADE_QUEUE,
        { sessionId, backfill: true } satisfies EndedRunGradeJobData,
        { retryLimit: 3, retryDelay: 60, priority: BACKFILL_PRIORITY }
      );
    }
  },
  /** Cancel what waits; a grade already running finishes. Returns how many. */
  async stop(boss: Boss = getBoss()): Promise<number> {
    const ids = await openBackfillJobIds(true);
    if (ids.length > 0) await boss.cancel(ENDED_RUN_GRADE_QUEUE, ids);
    return ids.length;
  },
};

export type EndedRunGrader = (
  input: EndedRunGradeJobData
) => Promise<{ status: string }>;

let endedRunGrader: EndedRunGrader | null = null;

export function registerEndedRunGrader(fn: EndedRunGrader): void {
  endedRunGrader = fn;
}

export async function handleEndedRunGrade(job: PgBoss.Job): Promise<void> {
  if (!endedRunGrader) {
    throw new Error("ended-run grader not registered: the job did not run");
  }
  const data = job.data as EndedRunGradeJobData;
  if (!data?.sessionId) {
    logger.warn({ data }, "ended-run-grade: malformed job payload, dropped");
    return;
  }
  const result = await endedRunGrader(data);
  logger.info(
    { sessionId: data.sessionId, status: result.status },
    "ended-run-grade done"
  );
}
