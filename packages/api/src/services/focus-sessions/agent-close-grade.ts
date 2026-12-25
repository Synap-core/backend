/**
 * WHICH CHECKS THE POD GRADES WHEN AN AGENT CLOSES ITS OWN SESSION.
 *
 * Measured 25 Dec 2026: an outside AI closed ten sessions without asking for a
 * grade once, and wrote that they would be judged afterwards. The pod graded
 * only runs it worked itself (`gradable-run.ts`). Now both are graded the same
 * way: once, after the close, through the same job (`grade-ended-run.ts`).
 *
 * Only what the close would have wanted: required, read by the AI judge, never
 * graded, of a stage the session reached; and only for a session that follows
 * a playbook or works in a goal. Never the person's check, never a counted or
 * capability one (this grading has no agent, see `grade-ended-run.ts`). A check
 * the judge could not grade before has its own retry (`held-grade.ts`).
 *
 * The close's words read the same list, so they never promise another one.
 */
import {
  isCriterionRequired,
  readCriteria,
  type SessionCriterion,
} from "@synap/playbooks";
import { and, db, eq, focusSessions, type FocusSession } from "@synap/database";
import { readHeldGrade } from "@synap-core/types/focus-sessions";
import { listSessionEvaluations } from "./evaluations/record.js";
import {
  ENDED_RUN_GRADE_METADATA_KEY,
  claimableRun,
  type EndedRunGrade,
} from "./gradable-run.js";

export type AgentClosedSession = Pick<
  FocusSession,
  | "id"
  | "criteria"
  | "metadata"
  | "playbookId"
  | "trackId"
  | "currentStage"
  | "stages"
>;

export async function judgedAtAgentClose(
  session: AgentClosedSession,
  /** The criteria that have a grade, whatever it says. */
  graded: ReadonlySet<string>
): Promise<string[]> {
  if (!session.playbookId && !session.trackId) return [];
  // This session's one grading after a close is used up.
  const claim = (session.metadata as Record<string, unknown> | null)?.[
    ENDED_RUN_GRADE_METADATA_KEY
  ] as EndedRunGrade | undefined;
  if (claim && claim.retryable !== true) return [];
  const held = new Set(readHeldGrade(session.metadata)?.keys);
  const left: SessionCriterion[] = readCriteria(session.criteria).filter(
    (c) =>
      c.check.kind === "judge" &&
      isCriterionRequired(c) &&
      !graded.has(c.key) &&
      !held.has(c.key)
  );
  if (left.length === 0) return [];
  const { criteriaNotReached } = await import("./evaluations/evaluate.js");
  // Read as open: a stage the session never entered has no work to grade.
  const ahead = await criteriaNotReached(
    { ...session, status: "active" },
    left,
    undefined
  );
  return left.map((c) => c.key).filter((key) => !ahead.has(key));
}

/** The closed session's owner and those checks, else null: the job's read. */
export async function gradableAgentClose(
  sessionId: string
): Promise<{ userId: string; criterionKeys: string[] } | null> {
  const [session] = await db
    .select()
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, sessionId),
        eq(focusSessions.status, "closed"),
        claimableRun
      )
    )
    .limit(1);
  if (!session) return null;
  const { userId } = session;
  const rows = await listSessionEvaluations({ sessionId, userId });
  const criterionKeys = await judgedAtAgentClose(
    session,
    new Set(rows.map((r) => r.criterionKey))
  );
  return criterionKeys.length > 0 ? { userId, criterionKeys } : null;
}
