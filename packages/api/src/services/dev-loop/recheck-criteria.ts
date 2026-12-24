/**
 * CRITERIA RE-CHECK ON EVENTS — when a fact lands on a session's outcome (a
 * PR merged, an automation posting evidence), the criteria ABOUT that outcome
 * are graded again, instead of waiting for someone to call evaluate_session.
 *
 * "About" = the criterion checks the outcome (`outputKey`), or (an `evidence`
 * check) names it as its evidence key. Nothing else on the session is
 * re-graded.
 *
 * Through the ONE grading door, `evaluateSession`, narrowed to:
 *   - `evidence` checks, with the fact posted as the evidence;
 *   - `capability` checks, re-run (a verb that reads the world — a GitHub
 *     read, a deploy probe — answers better than the event);
 * never `judge` (an LLM call per event would spend on every replay; the
 * evidence door's `kinds: ["evidence"]` makes the same choice) and never
 * `human` (the owner's).
 */

import { db, and, eq, focusSessions } from "@synap/database";
import { readCriteria } from "@synap/playbooks";
import { isSessionFactCheck } from "../focus-sessions/evaluations/session-facts-spec.js";
import {
  evaluateSession,
  type EvaluateSessionResult,
  type PostedEvidence,
} from "../focus-sessions/evaluations/evaluate.js";

export type RecheckResult = { status: "no_criteria" } | EvaluateSessionResult;

/**
 * The check kinds an EVENT may grade — the ONE rule for every event-driven
 * re-grade (this re-check and the automation verb `reevaluate_criterion`,
 * `session-outcome-door.ts`): `evidence` and `capability`, never `judge` (an
 * LLM call per event) nor `human`.
 */
export const EVENT_GRADED_KINDS = ["evidence", "capability"] as const;

/** The criteria of a session that are about `outcomeKey`. Pure. */
export function criteriaAboutOutcome(
  criteria: ReturnType<typeof readCriteria>,
  outcomeKey: string
) {
  return criteria.filter(
    (c) =>
      c.outputKey === outcomeKey ||
      (c.check.kind === "evidence" && c.check.evidenceKey === outcomeKey)
  );
}

export async function recheckCriteriaForOutcome(input: {
  sessionId: string;
  userId: string;
  agentUserId?: string | null;
  outcomeKey: string;
  evidence: { passed: boolean; detail?: string };
}): Promise<RecheckResult> {
  const [row] = await db
    .select({ criteria: focusSessions.criteria })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, input.sessionId),
        eq(focusSessions.userId, input.userId)
      )
    )
    .limit(1);
  if (!row) return { status: "not_found" };
  const about = criteriaAboutOutcome(
    readCriteria(row.criteria),
    input.outcomeKey
  );
  if (about.length === 0) return { status: "no_criteria" };

  const evidence: PostedEvidence = {};
  for (const c of about) {
    if (c.check.kind === "evidence" && c.check.evidenceKey) {
      evidence[c.check.evidenceKey] = input.evidence;
    }
  }
  return evaluateSession({
    sessionId: input.sessionId,
    userId: input.userId,
    agentUserId: input.agentUserId ?? null,
    evidence,
    kinds: [...EVENT_GRADED_KINDS],
    criterionKeys: about.map((c) => c.key),
  });
}

/**
 * A fact about the session landed (a run ended, a pull request merged, a
 * deploy): its `session.facts` checks that are met NOW are graded, through the
 * same door. The event only says WHEN to look; what is recorded is read anew.
 *
 * Only a PASS is recorded here. A red run is news, not a try: graded on every
 * push it would spend the two tries by itself and hand the person a card while
 * the agent is still at work. `evaluate_session` records the fail.
 */
export async function recheckSessionFacts(input: {
  sessionId: string;
  /** Owner floor. */
  userId: string;
}): Promise<{ graded: string[] }> {
  const [session] = await db
    .select()
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, input.sessionId),
        eq(focusSessions.userId, input.userId)
      )
    )
    .limit(1);
  const checks = session
    ? readCriteria(session.criteria).filter((c) => isSessionFactCheck(c.check))
    : [];
  if (!session || checks.length === 0) return { graded: [] };
  // Loaded on use: the readers pull the event and pull-request graph.
  const { readSessionFact } =
    await import("../focus-sessions/evaluations/session-facts.js");
  const met: string[] = [];
  for (const c of checks) {
    if ((await readSessionFact(session, c)).met === true) met.push(c.key);
  }
  if (met.length === 0) return { graded: [] };
  const result = await evaluateSession({
    sessionId: input.sessionId,
    userId: input.userId,
    agentUserId: null,
    kinds: ["capability"],
    criterionKeys: met,
  });
  return {
    graded:
      result.status === "evaluated"
        ? result.results
            .filter((r) => r.status === "recorded")
            .map((r) => r.key)
        : [],
  };
}

/**
 * Read again the fact checks of the sessions a recorded fact is about: the
 * ones given, else the ones it names itself (`sessionsOfFact`). Returns them;
 * `null` when the fact is of a kind that names none (its own reaction says
 * which). Every session is tried; a failure then THROWS, so the job retries.
 */
export async function recheckFactsOf(
  fact: {
    eventType: string;
    eventId: string;
    userId: string;
    data: Record<string, unknown>;
  },
  about?: readonly string[]
): Promise<string[] | null> {
  let sessionIds = about ? [...about] : null;
  if (!sessionIds) {
    const { sessionsOfFact } =
      await import("../focus-sessions/evaluations/session-facts.js");
    sessionIds = await sessionsOfFact(fact);
  }
  if (!sessionIds) return null;
  const failed: string[] = [];
  for (const sessionId of sessionIds) {
    try {
      await recheckSessionFacts({ sessionId, userId: fact.userId });
    } catch (err) {
      failed.push(
        `${sessionId}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  if (failed.length > 0) {
    throw new Error(
      `fact re-check after ${fact.eventType} (event ${fact.eventId}) failed for ${failed.join("; ")}`
    );
  }
  return sessionIds;
}
