/**
 * CRITERIA THE AI JUDGE COULD NOT GRADE, kept and graded again.
 *
 * Before, only the caller of `evaluateSession` heard that the judge could not
 * run. The session said "not checked", nothing asked again, and an agent was
 * left with work it could not finish (measured 25 Dec 2026: five leads done,
 * five sessions open). Now the session records which criteria wait and why
 * (`metadata.heldGrade`), and a Wait grades them again.
 *
 * NOT A SECOND RETRY: the Wait is one row of the table a held check gate waits
 * in, fired by the same evaluator (`@synap/jobs` workers/waits.ts) under the
 * same claim. `regrade_gate` serves a PAUSED session; `regrade_checks`, here,
 * serves the criteria of one that goes on, or has closed.
 *
 * WHEN: a payer's state waits for the pod to see AI back (`ai:available`);
 * anything else, a date ({@link HELD_GRADE_RETRY_MS}). A pod with NO AI
 * service asks nobody: once a day it only looks whether one was connected.
 * Past {@link GIVE_UP_AFTER_MS} it stops, and the record says so (`stopped`):
 * the person grades by hand or has it graded again, whenever they like
 * (`focusSessions.evaluate`, `synap_evaluate_session`: both start anew).
 *
 * It says nothing to anybody by itself, and it is never a verdict: a criterion
 * held here is not met, so no gate, step or goal moves because of it.
 */
import {
  and,
  createWait,
  db,
  drizzleSql,
  eq,
  focusSessions,
  waits,
} from "@synap/database";
import {
  HELD_GRADE_METADATA_KEY,
  readHeldGrade,
  type HeldGrade,
} from "@synap-core/types/focus-sessions";
import { HOLD_AI_MOVES } from "@synap-core/types/lifecycle";
import type { WaitEffectOutside } from "@synap/jobs/workers/waits.js";
import { createLogger, isUnsetIntelligenceEndpoint } from "@synap-core/core";
import {
  aiWaitOf,
  describeAiFailure,
  type AiFailureClass,
} from "../../utils/ai-failure.js";
import { resolveIntelligenceService } from "../../utils/intelligence-routing.js";
import { mergeSessionMetadata } from "./session-metadata.js";

const logger = createLogger({ module: "focus-sessions/held-grade" });

/** The door that makes these Waits (`waits.origin`), and their part. */
export const HELD_GRADE_WAIT_ORIGIN = "grade";
const HELD_GRADE_WAIT_PART = "criteria";

const HOUR_MS = 60 * 60_000;
/** How long until a judge that could not run is asked again. */
export const HELD_GRADE_RETRY_MS = HOUR_MS;
/** How often a pod with no AI service looks whether it has one. */
export const NO_SERVICE_LOOK_MS = 24 * HOUR_MS;
/** After this the pod stops by itself: an outage, or no service at all. */
export const GIVE_UP_AFTER_MS = 7 * 24 * HOUR_MS;
export const NO_SERVICE_GIVE_UP_MS = 30 * 24 * HOUR_MS;

/** One result of an evaluation, as this file reads it. */
interface Result {
  key: string;
  status: "recorded" | "skipped";
  reason?: string;
  failureClass?: AiFailureClass;
}

/** What the caller of an evaluation is told about the criteria held. */
export interface HeldGradeNotice {
  criteria: string[];
  reason: string;
  next: string;
}

function noticeOf(held: HeldGrade): HeldGradeNotice {
  return {
    criteria: held.keys,
    reason: held.reason,
    next: held.stopped
      ? "Leave these. The pod tried for days and stopped. They do not hold your close, and they do not count as met. The person can grade them by hand, or synap_evaluate_session asks the judge again."
      : `Leave these. The pod grades them by itself ${
          held.noService
            ? "once an AI service is connected"
            : "when the AI is back"
        }. Go on with the work, or close the session: they do not hold your close, and they do not count as met. The person can grade them by hand.`,
  };
}

/**
 * After an evaluation: keep the criteria whose judge could not run, let go of
 * those that got a verdict. Returns what is still held, for the caller's
 * reply. A failed write costs the retry, never the evaluation it follows.
 */
export async function keepHeldGrades(
  session: {
    id: string;
    userId: string;
    workspaceId: string | null;
    metadata: unknown;
  },
  results: readonly Result[],
  now: Date = new Date()
): Promise<HeldGradeNotice | undefined> {
  const missed = results.filter(
    (r) => r.status === "skipped" && r.failureClass
  );
  const graded = new Set(
    results.filter((r) => r.status === "recorded").map((r) => r.key)
  );
  const before = readHeldGrade(session.metadata);
  if (missed.length === 0 && !before) return undefined;
  const keys = [
    ...new Set([...(before?.keys ?? []), ...missed.map((r) => r.key)]),
  ].filter((k) => !graded.has(k));
  try {
    if (keys.length === 0) {
      await letGo(session.id);
      return undefined;
    }
    if (before && missed.length === 0) {
      const rest = { ...before, keys };
      if (keys.length < before.keys.length) await store(session.id, rest);
      return noticeOf(rest);
    }
    const classes = missed.map((r) => r.failureClass!);
    const noService = classes.includes("no_service");
    // The count starts anew once the pod had given up, or after a gap longer
    // than any retry: it was waiting for credits, not trying.
    const trying =
      before &&
      !before.stopped &&
      !gaveUp(before, now) &&
      now.getTime() - Date.parse(before.at) < 2 * NO_SERVICE_LOOK_MS;
    const since = trying ? before.since : now.toISOString();
    const held: HeldGrade = {
      keys,
      reason: describeAiFailure(classes[0]!, { advice: false }).message,
      ...(noService ? { noService: true as const } : {}),
      since,
      at: now.toISOString(),
    };
    await store(session.id, held);
    await waitForGrade(session, classes, noService, now);
    return noticeOf(held);
  } catch (err) {
    logger.error(
      { err, sessionId: session.id },
      "criteria the judge could not grade were NOT kept for a retry"
    );
    return undefined;
  }
}

async function store(sessionId: string, held: HeldGrade): Promise<void> {
  await db
    .update(focusSessions)
    .set({
      metadata: mergeSessionMetadata({ [HELD_GRADE_METADATA_KEY]: held }),
    })
    .where(eq(focusSessions.id, sessionId));
}

/** The person graded this one: it waits for no judge. The grade stands either way. */
export async function releaseHeldGrade(
  sessionId: string,
  criterionKey: string
): Promise<void> {
  try {
    const [row] = await db
      .select({
        id: focusSessions.id,
        userId: focusSessions.userId,
        workspaceId: focusSessions.workspaceId,
        metadata: focusSessions.metadata,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .limit(1);
    if (row && readHeldGrade(row.metadata)?.keys.includes(criterionKey)) {
      await keepHeldGrades(row, [{ key: criterionKey, status: "recorded" }]);
    }
  } catch (err) {
    logger.warn({ err, sessionId }, "a held grade was not released");
  }
}

/** Nothing waits for the judge any more: the record goes. */
async function letGo(sessionId: string): Promise<void> {
  await db
    .update(focusSessions)
    .set({
      metadata: drizzleSql`coalesce(${focusSessions.metadata}, '{}'::jsonb) - ${HELD_GRADE_METADATA_KEY}::text`,
    })
    .where(eq(focusSessions.id, sessionId));
}

/**
 * Has the pod tried long enough? Counted from the first failed try to the
 * last, so weeks spent waiting for credits, when nobody is asked, are not
 * tries. With no service there are no tries: the days themselves count.
 */
const gaveUp = (held: HeldGrade, now: Date): boolean =>
  held.noService
    ? now.getTime() - Date.parse(held.since) > NO_SERVICE_GIVE_UP_MS
    : Date.parse(held.at) - Date.parse(held.since) > GIVE_UP_AFTER_MS;

/** One Wait per session, whatever its date: the one waiting serves them all. */
async function waitForGrade(
  session: { id: string; userId: string; workspaceId: string | null },
  classes: readonly AiFailureClass[],
  noService: boolean,
  now: Date
): Promise<void> {
  const [waiting] = await db
    .select({ id: waits.id })
    .from(waits)
    .where(
      and(
        eq(waits.subjectType, "focus_session"),
        eq(waits.subjectId, session.id),
        eq(waits.origin, HELD_GRADE_WAIT_ORIGIN),
        eq(waits.state, "waiting")
      )
    )
    .limit(1);
  if (waiting) return;
  const payer =
    aiWaitOf(classes.map((c) => describeAiFailure(c).code)) === "payer";
  const made = await createWait(
    db,
    {
      userId: session.userId,
      workspaceId: session.workspaceId,
      subjectType: "focus_session",
      subjectId: session.id,
      subjectPart: HELD_GRADE_WAIT_PART,
      until: payer
        ? { moves: HOLD_AI_MOVES }
        : {
            date: new Date(
              now.getTime() +
                (noService ? NO_SERVICE_LOOK_MS : HELD_GRADE_RETRY_MS)
            ).toISOString(),
          },
      then: { kind: "regrade_checks" },
      origin: HELD_GRADE_WAIT_ORIGIN,
    },
    now
  );
  if (made.status === "invalid") throw new Error(made.message);
}

/** The Wait's effect: ask the judge again for what is still held. */
export const regradeChecksWaitEffect: WaitEffectOutside = {
  origins: [HELD_GRADE_WAIT_ORIGIN],
  // A judge call may take minutes; no second runner starts within it.
  leaseSeconds: 600,
  // A grade moves no status by itself: it is not a link of a chain.
  moves: false,
  async run({ wait, now }) {
    const [session] = await db
      .select({
        status: focusSessions.status,
        workspaceId: focusSessions.workspaceId,
        metadata: focusSessions.metadata,
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, wait.subjectId),
          eq(focusSessions.userId, wait.userId)
        )
      )
      .limit(1);
    const held = readHeldGrade(session?.metadata);
    if (!session || !held) return { status: "lost", outcomeCode: "graded" };
    // Work that was called off is not graded.
    if (session.status === "cancelled" || session.status === "failed") {
      return { status: "lost", outcomeCode: "session_ended" };
    }
    if (gaveUp(held, now)) {
      // Never a silent end: the session says it was not graded, and what can be done.
      await store(wait.subjectId, { ...held, stopped: true });
      return { status: "lost", outcomeCode: "gave_up" };
    }
    if (held.noService) {
      const service = await resolveIntelligenceService({
        userId: wait.userId,
        workspaceId: session.workspaceId ?? undefined,
      });
      if (isUnsetIntelligenceEndpoint(service.endpoint)) {
        return { status: "again", afterSeconds: NO_SERVICE_LOOK_MS / 1000 };
      }
    }
    const { evaluateSession } = await import("./evaluations/evaluate.js");
    const out = await evaluateSession({
      sessionId: wait.subjectId,
      userId: wait.userId,
      kinds: ["judge"],
      criterionKeys: held.keys,
    });
    if (
      out.status === "evaluated" &&
      out.results.some((r) => r.status === "skipped" && r.failureClass)
    ) {
      return { status: "again", afterSeconds: HELD_GRADE_RETRY_MS / 1000 };
    }
    // Graded now, or not the judge's any more (the person graded it, a gate's
    // own check did, the criterion was withdrawn).
    await letGo(wait.subjectId);
    return { status: "applied" };
  },
};
