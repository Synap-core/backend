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
 * The reactor only checks the row and enqueues; the judge runs in a job.
 *
 * WHICH RUNS ({@link gradableRun}): a `run` session that closed `closed`,
 * whose last playbook run was claimed and `completed`, and that the pod ran
 * itself (Synap AI, a one-shot generate) or an automation started. So never a
 * cancelled, failed, timed-out or unclaimed run, and never a session an
 * outside agent or a person works: they grade their own work through
 * `evaluate_session` before they close it. The scorecard counts only `closed`
 * runs.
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
 * that could not run reads on the row with its reason. Such a run is not
 * graded again by itself: its criteria stay not judged, never failed, and
 * `evaluate_session` can still grade them.
 *
 * Through the ONE evaluation door, with no `escalate`: it hands the person
 * nothing. The run is already closed, so no gate resumes and no step advances.
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  isNull,
  playbookRuns,
} from "@synap/database";
import { registerReactor, type Reactor } from "@synap/events";
import {
  ENDED_RUN_GRADE_QUEUE,
  type EndedRunGradeJobData,
} from "@synap/jobs/workers/ended-run-grade-worker.js";
import { readCriteria } from "@synap/playbooks";
import {
  FOCUS_SESSION_CLOSE_ACTION,
  FOCUS_SESSION_SUBJECT_TYPE,
} from "./close-event.js";
import { evaluateSession } from "./evaluations/evaluate.js";
import { listSessionEvaluations } from "./evaluations/record.js";
import { sessionKindWhere, startedByAutomation } from "./session-kind.js";

const logger = createLogger({ module: "grade-ended-run" });

/** The claim on `focus_sessions.metadata`: this run's one automatic grading. */
export const ENDED_RUN_GRADE_METADATA_KEY = "endedRunGrade";

/** What {@link ENDED_RUN_GRADE_METADATA_KEY} holds: how that grading went. */
export interface EndedRunGrade {
  /** When the run was claimed (ISO). */
  at: string;
  status: "graded" | "partly_graded" | "not_graded";
  /** Criteria that got a verdict. */
  recorded: number;
  /** Criteria that could not be graded, and why. */
  notJudged: string[];
  reason?: string;
}

const UNFINISHED_REASON = "The grading started and did not finish.";
const REASON_MAX = 500;

const unclaimed = drizzleSql`NOT (coalesce(${focusSessions.metadata}, '{}'::jsonb) ? ${ENDED_RUN_GRADE_METADATA_KEY}::text)`;

/**
 * The session's owner and the criteria to grade now, else null (see WHICH
 * RUNS and WHICH CRITERIA).
 */
async function gradableRun(
  sessionId: string,
  backfill = false
): Promise<{ userId: string; criterionKeys: string[] } | null> {
  const [session] = await db
    .select({
      userId: focusSessions.userId,
      metadata: focusSessions.metadata,
      criteria: focusSessions.criteria,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, sessionId),
        eq(focusSessions.status, "closed"),
        sessionKindWhere("run"),
        unclaimed,
        // A pass in a goal asks its judge to decide: never for an old run.
        ...(backfill ? [isNull(focusSessions.trackId)] : [])
      )
    )
    .limit(1);
  const judged = readCriteria(session?.criteria).filter(
    (c) => c.check.kind === "judge"
  );
  if (!session || judged.length === 0) return null;
  const [run] = await db
    .select({ status: playbookRuns.status, holder: playbookRuns.holder })
    .from(playbookRuns)
    .where(eq(playbookRuns.sessionId, sessionId))
    .orderBy(
      drizzleSql`${playbookRuns.startedAt} DESC NULLS LAST`,
      desc(playbookRuns.id)
    )
    .limit(1);
  // A run closed while still `queued` is stamped `completed` too: only a
  // claimed one ever started.
  if (run?.status !== "completed" || !run.holder?.claimedAt) return null;
  const ranByPod =
    run.holder.kind === "synap_ai" || run.holder.kind === "machine";
  if (!(ranByPod || startedByAutomation(session.metadata))) return null;
  const graded = new Set(
    (await listSessionEvaluations({ sessionId, userId: session.userId })).map(
      (r) => r.criterionKey
    )
  );
  const criterionKeys = judged
    .map((c) => c.key)
    .filter((key) => !graded.has(key));
  return criterionKeys.length > 0
    ? { userId: session.userId, criterionKeys }
    : null;
}

/** Merge the claim or its outcome into the row's metadata. */
function gradeMetadataSql(grade: EndedRunGrade) {
  const patch = JSON.stringify({ [ENDED_RUN_GRADE_METADATA_KEY]: grade });
  return drizzleSql`coalesce(${focusSessions.metadata}, '{}'::jsonb) || ${patch}::jsonb`;
}

export type GradeEndedRunResult = { status: "skipped" } | EndedRunGrade;

/** The `ended-run-grade` job (apps/api fills the @synap/jobs slot with it). */
export async function gradeEndedRun({
  sessionId,
  backfill,
}: EndedRunGradeJobData): Promise<GradeEndedRunResult> {
  const due = await gradableRun(sessionId, backfill);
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
        unclaimed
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

export const endedRunGradeReactor: Reactor = {
  id: "ended-run-grade",
  match: (payload) =>
    payload.subjectType === FOCUS_SESSION_SUBJECT_TYPE &&
    payload.action === FOCUS_SESSION_CLOSE_ACTION &&
    !!payload.subjectId,
  async handler(payload, { boss }) {
    const sessionId = payload.subjectId;
    // Read here too, so the many closes that are no such run queue no job.
    if (!sessionId || !(await gradableRun(sessionId))) return;
    await boss.send(
      ENDED_RUN_GRADE_QUEUE,
      { sessionId } satisfies EndedRunGradeJobData,
      { retryLimit: 3, retryDelay: 60 }
    );
  },
};

let registered = false;

/** Register the reactor. Called by apps/api's side-effect-reactors starter, in every role. */
export function registerEndedRunGradeReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(endedRunGradeReactor);
}
