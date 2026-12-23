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
}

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
