/**
 * A playbook run the pod ran has ended: grade its criteria, once.
 *
 * THE DEFECT. Nothing asked for an evaluation when a run ended. Only an
 * `evaluate_session` call, posted evidence or a check gate grades, and a run
 * whose agent did none of them closed with every criterion unmeasured,
 * whichever door closed it (the ended-run sweep, a turn's end, the run
 * reaper). Its playbook's scorecard then had nothing to say.
 *
 * WHY ON THE CLOSE EVENT, not in the sweep: every way a run ends goes through
 * `completeFocusSession`, which owes one durable `focus_session.closed` fact.
 * The rule heard on it (`builtin:ended-run-is-graded`) only checks the row
 * and enqueues; the judge runs in a job.
 *
 * WHICH RUNS ({@link gradableRun}): a `run` session that closed `closed`,
 * whose last playbook run was claimed and `completed`, and that the pod ran
 * itself (Synap AI, a one-shot generate) or an automation started. So never a
 * cancelled, failed, timed-out or unclaimed run, and never a session a person
 * closed. The scorecard counts only `closed` runs. A session an AGENT closed
 * itself, whoever worked it, has its own rule alone (`agent-close-grade.ts`):
 * what it grades is said there.
 *
 * WHICH CRITERIA: only those the AI judge reads, and only the ones nobody
 * graded yet. NEVER a capability check: this grading has no agent, so the
 * capability gate would read it as the owner's own run (its owner bypass) and
 * execute a verb the run's agent may have been refused. A criterion with any
 * earlier grade keeps it: it is not paid for twice.
 *
 * ONCE PER RUN: `metadata.endedRunGrade` is claimed by a compare-and-set
 * BEFORE anything is spent, so a retried job, a redelivered event or a second
 * sweep never pays the judge twice. The claim is born `not_graded` ("did not
 * finish") and is replaced by the outcome, so a crash, an error or a judge
 * that could not run reads on the row with its reason. Its criteria stay not
 * judged, never failed. Nothing grades it again by itself. When the AI was
 * unavailable (an outage, no credits), the outcome is `retryable`: the run is
 * not used up, and a later batch (`old-run-batch.ts`) may claim it.
 *
 * Through the ONE evaluation door, which hands the person nothing. The run is already closed, so no gate resumes and no step advances.
 */
import { createLogger } from "@synap-core/core";
import { and, db, drizzleSql, eq, focusSessions } from "@synap/database";
import { factJobId, getBoss } from "@synap/events";
import {
  ENDED_RUN_GRADE_QUEUE,
  type EndedRunGradeJobData,
} from "@synap/jobs/workers/ended-run-grade-worker.js";
import { gradableAgentClose } from "./agent-close-grade.js";
import { evaluateSession } from "./evaluations/evaluate.js";
import {
  ENDED_RUN_GRADE_METADATA_KEY,
  claimableRun,
  gradableRun,
  type EndedRunGrade,
} from "./gradable-run.js";
import { aiWaitOf, describeAiFailure } from "../../utils/ai-failure.js";

const logger = createLogger({ module: "grade-ended-run" });

const UNFINISHED_REASON = "The grading started and did not finish.";
const REASON_MAX = 500;

/** Merge the claim or its outcome into the row's metadata. */
function gradeMetadataSql(grade: EndedRunGrade) {
  const patch = JSON.stringify({ [ENDED_RUN_GRADE_METADATA_KEY]: grade });
  return drizzleSql`coalesce(${focusSessions.metadata}, '{}'::jsonb) || ${patch}::jsonb`;
}

/**
 * ONE rule per close. An agent closed it: only what the close said
 * (`agent-close-grade.ts`), also on a run the pod works itself, else a check of
 * a stage never reached would be graded after the agent was told it is not.
 */
function dueOf(sessionId: string, backfill?: true, agentClose?: true) {
  return agentClose
    ? gradableAgentClose(sessionId)
    : gradableRun(sessionId, backfill);
}

export type GradeEndedRunResult = { status: "skipped" } | EndedRunGrade;

/** The `ended-run-grade` job (apps/api fills the @synap/jobs slot with it). */
export async function gradeEndedRun({
  sessionId,
  backfill,
  agentClose,
}: EndedRunGradeJobData): Promise<GradeEndedRunResult> {
  const due = await dueOf(sessionId, backfill, agentClose);
  if (!due) return { status: "skipped" };
  const { userId, criterionKeys } = due;
  const at = new Date().toISOString();
  const notGraded = (reason: string): EndedRunGrade => ({
    at,
    status: "not_graded",
    recorded: 0,
    notJudged: criterionKeys,
    reason: reason.slice(0, REASON_MAX),
  });
  const [claimed] = await db
    .update(focusSessions)
    .set({ metadata: gradeMetadataSql(notGraded(UNFINISHED_REASON)) })
    .where(
      and(
        eq(focusSessions.id, sessionId),
        eq(focusSessions.status, "closed"),
        claimableRun
      )
    )
    .returning({ id: focusSessions.id });
  if (!claimed) return { status: "skipped" };

  let grade: EndedRunGrade;
  try {
    const out = await evaluateSession({
      sessionId,
      userId,
      kinds: ["judge"],
      criterionKeys,
      backfill,
    });
    const results = out.status === "evaluated" ? out.results : [];
    const missed = results.filter((r) => r.status === "skipped");
    const outage = missed.some((r) => {
      if (!r.failureClass) return false;
      const failure = describeAiFailure(r.failureClass);
      return failure.retryable || aiWaitOf([failure.code]) !== undefined;
    });
    const recorded = results.length - missed.length;
    grade =
      recorded === 0
        ? notGraded(missed[0]?.reason ?? "Nothing was left to grade.")
        : {
            at,
            status: missed.length > 0 ? "partly_graded" : "graded",
            recorded,
            notJudged: missed.map((r) => r.key),
            ...(missed[0]?.reason
              ? { reason: missed[0].reason.slice(0, REASON_MAX) }
              : {}),
          };
    if (outage) grade.retryable = true;
  } catch (err) {
    // Not re-thrown: the run is claimed, so a retry would only skip it.
    grade = notGraded(
      `The grading stopped on an error: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (grade.status !== "graded") {
    logger.warn(
      { sessionId, ...grade },
      "ended run: criteria could not be graded; they stay not judged"
    );
  }
  await db
    .update(focusSessions)
    .set({ metadata: gradeMetadataSql(grade) })
    .where(eq(focusSessions.id, sessionId));
  return grade;
}

/**
 * Is this close one to grade, and by whose rule? `close` is the close fact's
 * own data. An agent's close carries the list it promised (`gradedAfterClose`),
 * empty too: no promise without a job, and no job without a promise.
 */
export async function endedRunDue(
  sessionId: string,
  close: Readonly<Record<string, unknown>>
): Promise<{ agentClose?: true } | null> {
  const promised = close.gradedAfterClose;
  if (Array.isArray(promised) && promised.length === 0) return null;
  const agentClose = Array.isArray(promised) ? true : undefined;
  if (!(await dueOf(sessionId, undefined, agentClose))) return null;
  return agentClose ? { agentClose } : {};
}

/**
 * Queue the grading of this ended run, when it is one to grade (the
 * `builtin:ended-run-is-graded` rule, `services/reactions/grade-ended-run-effect.ts`).
 * Read here too, so the many closes that are no such run queue no job. The
 * job id comes from the close fact, so a second delivery queues no second job.
 */
export async function enqueueEndedRunGrade(
  sessionId: string,
  factId: string,
  agentClose?: true
): Promise<boolean> {
  if (!(await dueOf(sessionId, undefined, agentClose))) return false;
  await getBoss().send(
    ENDED_RUN_GRADE_QUEUE,
    {
      sessionId,
      ...(agentClose ? { agentClose } : {}),
    } satisfies EndedRunGradeJobData,
    {
      id: factJobId(factId, ENDED_RUN_GRADED_RULE_ID, ENDED_RUN_GRADE_QUEUE, 0),
      retryLimit: 3,
      retryDelay: 60,
    }
  );
  return true;
}

const ENDED_RUN_GRADED_RULE_ID = "builtin:ended-run-is-graded";
