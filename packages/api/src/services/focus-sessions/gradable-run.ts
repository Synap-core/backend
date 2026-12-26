/**
 * Which ended runs may be graded now, and the claim that says so. Apart from
 * `grade-ended-run.ts` so the operator CLI (`grade-old-runs-cli.ts`) reads the
 * same rule without bundling the evaluation door.
 */
import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  isNull,
  playbookRuns,
  sessionEvaluations,
} from "@synap/database";
import { readCriteria } from "@synap/playbooks";
import { sessionKindWhere, startedByAutomation } from "./session-kind.js";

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
  /** The AI could not be reached: the run is not used up, a later batch may claim it. */
  retryable?: true;
}

/** The grading that claimed this run, if any: set = the judge was asked about it once. */
export const claimOfRow = drizzleSql`coalesce(${focusSessions.metadata}, '{}'::jsonb) -> ${ENDED_RUN_GRADE_METADATA_KEY}::text`;

/** No grading claimed this run, or the last one only met an AI outage. */
export const claimableRun = drizzleSql`(${claimOfRow} IS NULL OR coalesce(${claimOfRow} ->> 'retryable', '') = 'true')`;

/**
 * How the last run of a session stands, when the POD worked it (Synap AI, a
 * one-shot generate) or an automation started it, and it was claimed: a run
 * closed while still `queued` never started. Else null.
 */
export async function podRunStatus(session: {
  id: string;
  metadata: unknown;
}): Promise<string | null> {
  const [run] = await db
    .select({ status: playbookRuns.status, holder: playbookRuns.holder })
    .from(playbookRuns)
    .where(eq(playbookRuns.sessionId, session.id))
    .orderBy(
      drizzleSql`${playbookRuns.startedAt} DESC NULLS LAST`,
      desc(playbookRuns.id)
    )
    .limit(1);
  if (!run?.holder?.claimedAt) return null;
  const ranByPod =
    run.holder.kind === "synap_ai" || run.holder.kind === "machine";
  return ranByPod || startedByAutomation(session.metadata) ? run.status : null;
}

/**
 * The session's owner and the criteria to grade now, else null (see WHICH
 * RUNS and WHICH CRITERIA in `grade-ended-run.ts`).
 */
export async function gradableRun(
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
        claimableRun,
        // A pass in a goal asks its judge to decide: never for an old run.
        ...(backfill ? [isNull(focusSessions.trackId)] : [])
      )
    )
    .limit(1);
  const judged = readCriteria(session?.criteria).filter(
    (c) => c.check.kind === "judge"
  );
  if (!session || judged.length === 0) return null;
  const ended = await podRunStatus({
    id: sessionId,
    metadata: session.metadata,
  });
  if (ended !== "completed") return null;
  const rows = await db
    .select({ criterionKey: sessionEvaluations.criterionKey })
    .from(sessionEvaluations)
    .where(
      and(
        eq(sessionEvaluations.sessionId, sessionId),
        eq(sessionEvaluations.userId, session.userId)
      )
    );
  const graded = new Set(rows.map((r) => r.criterionKey));
  const criterionKeys = judged
    .map((c) => c.key)
    .filter((key) => !graded.has(key));
  return criterionKeys.length > 0
    ? { userId: session.userId, criterionKeys }
    : null;
}
