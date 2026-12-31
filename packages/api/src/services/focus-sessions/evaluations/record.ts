/**
 * recordSessionEvaluation — THE ONE WRITE DOOR for `session_evaluations`.
 *
 * A session carries binary criteria (`focus_sessions.criteria`); each grade is
 * an append-only row here, never a field on the session. Every writer — the
 * evidence door, `evaluateSession`, the human `grade` door — comes through this
 * function, so the four rules below cannot fork between them:
 *
 *   1. HUMAN IS FINAL over every machine. Only the session owner, acting as a
 *      human (no agent key), may write a `human` row. They may grade AGAIN (a
 *      wrong Fail is correctable, founder 28 Dec 2026): the new row is appended,
 *      the earlier one stays as history, and the latest human row counts
 *      (`latestEvaluationPerCriterion`). Once one exists for a criterion,
 *      non-human rows for it are refused — the projection would ignore them
 *      anyway, and a row that can never count is noise that burns an attempt.
 *   2. BOUNDED RETRIES. At most `MAX_NON_HUMAN_ATTEMPTS` non-human rows per
 *      criterion per session; the next is refused (`attempts_exhausted`). A
 *      judge `unmeasured` does not count there; it has its own bound,
 *      `MAX_CLIPPED_JUDGE_VERDICTS` ({@link criterionAttempts}). ONE pass is
 *      accepted after the bound: a fact the POD recorded (`session.facts`),
 *      which also closes the card the bound filed. Evidence an agent posts
 *      never is ({@link RecordSessionEvaluationParams.podRecorded}).
 *   3. THE AGENT KEEPS IT (founder decision 472bad3b, 24 Dec 2026). When the
 *      LAST allowed non-human attempt on a REQUIRED criterion is not a pass,
 *      the row is `exhausted`: the criterion stays the AGENT's work, and the
 *      caller shows it as news in the session room (`evaluate.ts`). Nothing
 *      is filed for the person: the agent proves it (a fact the pod recorded)
 *      or closes with a reason (`close-not-done.ts`). A slot filed before this
 *      rule reads as the session's (`isCheckTheAgentKeeps`).
 *   4. NO SELF-GRADING. A `judge` row whose evaluator is the agent that worked
 *      the session (its caller, its roster, or the model it ran on) is refused.
 *
 * Serialised on the session row (`FOR UPDATE`) so two concurrent evaluations
 * cannot both read "1 attempt so far" and write a third.
 */

import { oweSessionNeedsYou } from "../needs-you-raised.js";
import {
  db,
  focusSessions,
  getTableColumns,
  sessionEvaluations,
  and,
  asc,
  eq,
  inArray,
} from "@synap/database";
import type { FocusSession } from "@synap/database";
import {
  isCriterionRequired,
  readCriteria,
  type ExpectedOutput,
  type SessionCriterion,
  type SlotAnswerValue,
  type SlotAsk,
} from "@synap/playbooks";
import {
  CRITERION_SLOT_KIND,
  computeSessionVerdict,
  isTerminalSessionStatus,
  latestEvaluationPerCriterion,
  type EvaluationVerdict,
  type EvaluatorKind,
  type SessionVerdict,
} from "@synap-core/types/focus-sessions";
import {
  isCheckTheAgentKeeps,
  sameCriterionCheck,
  type CriterionCheckContract,
} from "@synap-core/types/units";
import { createLogger } from "@synap-core/core";
import { updateExpectedOutputsLocked } from "../delegate-output.js";
import { fileAskList } from "../file-ask-list.js";
import { oweSlotsAsked } from "../slot-asked-event.js";
import { dispatchOwed, type OwedEvent } from "@synap/events";
import { reconcileOwedSince } from "../update-session.js";
import { normalizeExpectedLabel } from "../expected-label.js";
import { attestExpectedOutput } from "../satisfy-expected-output.js";
import { isSessionFactCheck } from "./session-facts-spec.js";
import { isMeasureDetail } from "../../capabilities/measure-check.js";

/** Non-human attempts allowed per criterion per session. */
export const MAX_NON_HUMAN_ATTEMPTS = 2;

/**
 * Judge `unmeasured` verdicts allowed per criterion before it is spent anyway
 * (finding d294ec18). Such a verdict says the judge could not see enough of
 * the work (its material was cut, or the proof was not in it), not that the
 * work misses the criterion, so it does not spend one of the
 * {@link MAX_NON_HUMAN_ATTEMPTS}.
 * It has its own bound so a criterion whose work never fits the material is
 * not re-judged forever.
 */
export const MAX_CLIPPED_JUDGE_VERDICTS = 2;

/**
 * The `evidence` of a judge row whose material had to be cut. Written only by
 * `evaluate.ts` on a judge verdict: says WHY it saw too little. It changes no
 * count ({@link isJudgeUnmeasured}).
 */
export const CLIPPED_MATERIAL_EVIDENCE = { materialClipped: true } as const;

/**
 * True for a judge row that answered `unmeasured`: it could not see the proof.
 * Only a `judge` row counts: an agent's posted evidence lands on `evidence`
 * rows, so it cannot claim the exemption.
 */
export function isJudgeUnmeasured(
  row: Pick<SessionEvaluationRow, "evaluatorKind" | "verdict">
): boolean {
  return row.evaluatorKind === "judge" && row.verdict === "unmeasured";
}

/** A judge grade given late to an old run (`BACKFILL_GRADE_EVIDENCE`, `@synap/jobs`). */
function isBackfillGrade(row: {
  evaluatorKind: string;
  evidence?: unknown;
}): boolean {
  return (
    row.evaluatorKind === "judge" &&
    (row.evidence as { backfill?: unknown } | null | undefined)?.backfill ===
      true
  );
}

/** A goal's count made again across its project (`tracks/goal-recount.ts`). */
export const RECOUNT_EVIDENCE = { recount: true } as const;

type GradeKindAndEvidence = { evaluatorKind: string; evidence?: unknown };

/** Only a `capability` row counts: evidence an agent posts cannot claim it. */
function isRecount(row: GradeKindAndEvidence): boolean {
  return (
    row.evaluatorKind === "capability" &&
    (row.evidence as { recount?: unknown } | null | undefined)?.recount === true
  );
}

/** A measure's number that was counted without the project's other spaces. */
function isOneSpaceCount(row: GradeKindAndEvidence): boolean {
  const result = (row.evidence as { result?: unknown } | null | undefined)
    ?.result;
  return (
    row.evaluatorKind === "capability" &&
    isMeasureDetail(result) &&
    result.scope === undefined
  );
}

/**
 * THE rule for how far a criterion's non-human checks have gone, read by the
 * write door (refusal and `exhausted`) and `pendingCriteria` (what can still
 * be checked, also for the close door). `attempts` = non-human rows
 * that count; `clipped` = judge-unmeasured rows (it saw too little);
 * `spentBy` = which bound is reached, `null` while the agent can still check;
 * `spentAt` = the rows of the bound reached (the counted checks for
 * `attempts`, the clipped verdicts for `clipped`), never the two added: a
 * clipped verdict is not a failed check, so "checked N times and still not
 * passing" counts only the counted ones. A grade given late to an old run
 * counts for neither: nobody was working on the criterion. Nor does the pod's
 * own recount, nor, once there is one, the wrong counts it corrects.
 */
export function criterionAttempts(
  rows: ReadonlyArray<
    Pick<SessionEvaluationRow, "evaluatorKind" | "verdict" | "evidence">
  >
): {
  attempts: number;
  clipped: number;
  spentBy: "attempts" | "clipped" | null;
  spentAt: number;
} {
  let attempts = 0;
  let clipped = 0;
  const recounted = rows.some(isRecount);
  for (const r of rows) {
    if (r.evaluatorKind === "human" || isBackfillGrade(r)) continue;
    if (isRecount(r) || (recounted && isOneSpaceCount(r))) continue;
    if (isJudgeUnmeasured(r)) clipped++;
    else attempts++;
  }
  const spentBy =
    attempts >= MAX_NON_HUMAN_ATTEMPTS
      ? "attempts"
      : clipped >= MAX_CLIPPED_JUDGE_VERDICTS
        ? "clipped"
        : null;
  return {
    attempts,
    clipped,
    spentBy,
    spentAt: spentBy === "clipped" ? clipped : attempts,
  };
}

const logger = createLogger({ module: "criterion-evaluations" });

/** Longest criterion statement quoted in a grade's `why` (500-char cap). */
export const CRITERION_WHY_STATEMENT_MAX = 400;

export type SessionEvaluationRow = Omit<
  typeof sessionEvaluations.$inferSelect,
  "criterion"
>;

/**
 * An evaluation as every door returns it. What it graded (`criterion`, 0571)
 * stays out: only the goal's own reads compare it (`goal-content.ts`).
 */
function evaluationColumns() {
  const { criterion: _criterion, ...columns } =
    getTableColumns(sessionEvaluations);
  return columns;
}

export interface RecordSessionEvaluationParams {
  sessionId: string;
  /** Owner floor — the session must belong to this user. */
  userId: string;
  /** Set when an AGENT drives the write. A human row may never carry one. */
  agentUserId?: string | null;
  criterionKey: string;
  verdict: EvaluationVerdict;
  evaluatorKind: EvaluatorKind;
  /** agent id / capability verb / model id; defaulted for human + evidence rows. */
  evaluatorId?: string | null;
  evidence?: Record<string, unknown>;
  rationale?: string | null;
  /**
   * The grade was read from facts the pod recorded (`session.facts`). Set by
   * `evaluateSession` alone, never from a wire input. A PASS then stands after
   * the attempts are spent and closes the criterion's card, but only while the
   * criterion IS that check and every spent attempt was made on the same one
   * ({@link passesOnPodFact}): re-declaring a spent criterion as an easier fact
   * does not get past the bound.
   */
  podRecorded?: boolean;
  /**
   * The pod counted a goal's check again (`evaluateSession`'s `recount`, never
   * a wire input): recorded whatever was spent, and a pass closes the card the
   * wrong counts filed.
   */
  recount?: boolean;
  /**
   * Run in the grade's own transaction, just before the row is written: a
   * reason refuses the grade, and what it writes lands with the grade or not
   * at all. The session's row is locked by then, so it must not WAIT for
   * another lock.
   */
  inWrite?: (tx: EvaluationTx) => Promise<string | null>;
}

export type EvaluationTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The checks spent before this pass were all this very check. Pure. */
export function passesOnPodFact(
  criterion: Pick<SessionCriterion, "key" | "statement" | "check">,
  prior: ReadonlyArray<{ criterion?: unknown }>
): boolean {
  return (
    isSessionFactCheck(criterion.check) &&
    prior.every((r) => {
      // Null on a row older than 0571: what it graded is unknown.
      const graded = r.criterion as CriterionCheckContract | null;
      return !!graded && sameCriterionCheck(criterion.key, graded, criterion);
    })
  );
}

export type RecordSessionEvaluationResult =
  | { status: "not_found" }
  | { status: "unknown_criterion" }
  | { status: "refused"; reason: string }
  | { status: "attempts_exhausted"; attempts: number }
  | {
      status: "recorded";
      evaluation: SessionEvaluationRow;
      /**
       * True when this row spent the LAST non-human attempt on a REQUIRED
       * criterion without a pass. It stays the agent's (rule 3).
       */
      exhausted: boolean;
      /**
       * Which bound this row reached when `exhausted`: the attempts, or the
       * judge's verdicts over clipped material ({@link criterionAttempts}).
       */
      exhaustedBy?: "attempts" | "clipped";
    };

/** The label of a criterion's grade slot. */
export function criterionSlotLabel(criterion: SessionCriterion): string {
  const label = `Check: ${criterion.statement}`;
  return label.length > 120 ? `${label.slice(0, 119)}…` : label;
}

/**
 * Everything that WORKED the session and therefore may not judge it: the
 * acting agent, the invited roster, and the model the session ran on when the
 * producer recorded one (`metadata.modelId`).
 */
export function workingIdentities(
  session: Pick<FocusSession, "agentIds" | "metadata">,
  agentUserId?: string | null
): Set<string> {
  const ids = new Set<string>(session.agentIds ?? []);
  if (agentUserId) ids.add(agentUserId);
  const modelId = (session.metadata as { modelId?: unknown } | null)?.modelId;
  if (typeof modelId === "string" && modelId) ids.add(modelId);
  return ids;
}

export async function recordSessionEvaluation(
  params: RecordSessionEvaluationParams
): Promise<RecordSessionEvaluationResult> {
  const { sessionId, userId, criterionKey, evaluatorKind } = params;
  const agentUserId = params.agentUserId ?? null;

  if (evaluatorKind === "human" && agentUserId) {
    return {
      status: "refused",
      reason:
        "Only the session owner can grade a criterion as a human — an agent cannot.",
    };
  }

  const outcome = await db.transaction(async (tx) => {
    const [session] = await tx
      .select()
      .from(focusSessions)
      .where(
        and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
      )
      .for("update");
    if (!session) return { status: "not_found" as const };
    // An old run's late grade is read again under the row lock, after the
    // judge answered. Meanwhile the session may have joined a goal (a pass
    // there asks the goal's judge) or been continued (a pass could advance its
    // live step).
    if (isBackfillGrade(params)) {
      const moved = session.trackId
        ? "is in a goal now"
        : !isTerminalSessionStatus(session.status)
          ? "was continued"
          : null;
      if (moved) {
        return {
          status: "refused" as const,
          reason: `This session ${moved}: an old run is not graded there.`,
        };
      }
    }

    const criterion = readCriteria(session.criteria).find(
      (c) => c.key === criterionKey
    );
    if (!criterion) return { status: "unknown_criterion" as const };

    const prior = await tx
      .select({
        evaluatorKind: sessionEvaluations.evaluatorKind,
        verdict: sessionEvaluations.verdict,
        evidence: sessionEvaluations.evidence,
        criterion: sessionEvaluations.criterion,
      })
      .from(sessionEvaluations)
      .where(
        and(
          eq(sessionEvaluations.sessionId, sessionId),
          eq(sessionEvaluations.criterionKey, criterionKey)
        )
      );
    const spent = criterionAttempts(prior);
    const onPodFact =
      params.podRecorded === true &&
      evaluatorKind === "capability" &&
      params.verdict === "pass" &&
      passesOnPodFact(criterion, prior);

    const recount = params.recount === true && evaluatorKind === "capability";

    let evaluatorId = params.evaluatorId ?? null;
    if (evaluatorKind === "human") {
      evaluatorId = userId;
    } else {
      if (prior.some((r) => r.evaluatorKind === "human")) {
        return {
          status: "refused" as const,
          reason: `"${criterionKey}" was already graded by a person — that verdict is final.`,
        };
      }
      if (spent.spentBy && !onPodFact && !recount) {
        return {
          status: "attempts_exhausted" as const,
          attempts: spent.spentAt,
        };
      }
      if (evaluatorKind === "judge") {
        if (!evaluatorId) {
          return {
            status: "refused" as const,
            reason: "A judge verdict must name the model that judged it.",
          };
        }
        if (workingIdentities(session, agentUserId).has(evaluatorId)) {
          return {
            status: "refused" as const,
            reason: `"${evaluatorId}" worked this session and may not judge it.`,
          };
        }
      }
      if (!evaluatorId) evaluatorId = agentUserId ?? userId;
    }

    const refusal = await params.inWrite?.(tx);
    if (refusal) return { status: "refused" as const, reason: refusal };

    const [evaluation] = await tx
      .insert(sessionEvaluations)
      .values({
        sessionId,
        userId: session.userId,
        workspaceId: session.workspaceId,
        criterionKey,
        // What this grade is about, as the session carries it now.
        criterion: { statement: criterion.statement, check: criterion.check },
        attempt: prior.length + 1,
        verdict: params.verdict,
        evaluatorKind,
        evaluatorId,
        evidence: {
          ...(params.evidence ?? {}),
          ...(recount ? RECOUNT_EVIDENCE : {}),
        },
        rationale: params.rationale ?? null,
      })
      .returning(evaluationColumns());

    // The card this criterion was handed over on asks a question the fact
    // answered: closed with the grade, in its transaction.
    if (onPodFact || (recount && params.verdict === "pass")) {
      await updateExpectedOutputsLocked(
        sessionId,
        (current) => withoutEscalationSlot(current, criterion),
        {
          actor: { kind: "system", userId },
          reason: recount
            ? "Closed on its own: the pod counted again, across the whole project, and it passes."
            : "Closed on its own: the pod recorded the fact it asked for.",
          executor: tx,
        }
      );
    }

    const spentBy =
      evaluatorKind !== "human" &&
      params.verdict !== "pass" &&
      isCriterionRequired(criterion)
        ? criterionAttempts([...prior, evaluation!]).spentBy
        : null;

    return {
      status: "recorded" as const,
      evaluation: evaluation!,
      criterion,
      spentBy,
      trackId: session.trackId ?? null,
    };
  });

  if (outcome.status !== "recorded") return outcome;

  if (evaluatorKind === "human") {
    // The human answered the question a grade slot asks — discharge the slot
    // through the ONE attest door. Any refusal (no slot, already done) is fine.
    await attestExpectedOutput({
      sessionId,
      userId,
      expectedLabel: criterionSlotLabel(outcome.criterion),
      // The verdict IS the answer the slot's pass/fail ask wanted.
      criterionGraded: true,
    });
  }

  // A grade on a run filed into a goal may CLAIM one of its criteria, put
  // the goal in review, or take a claim back (a later fail): its judge's
  // items are refreshed — judgements, first in their Needs you (W5, F1).
  // After the commit; never throws. Loaded on use: the goal reader pulls the
  // tracks service graph, which this module must not drag into every
  // importer at init.
  if (outcome.trackId) {
    const { refreshGoalJudgements } =
      await import("../../tracks/goal-review-notice.js");
    await refreshGoalJudgements(outcome.trackId);
  }

  return {
    status: "recorded",
    evaluation: outcome.evaluation,
    exhausted: outcome.spentBy !== null,
    ...(outcome.spentBy ? { exhaustedBy: outcome.spentBy } : {}),
  };
}

/**
 * The news a spent criterion is in the session room while the agent still
 * works (rule 3): what failed, and that the person is not asked.
 */
export function criterionExhaustedNews(
  criterion: SessionCriterion,
  spentBy: "attempts" | "clipped" = "attempts"
): string {
  return spentBy === "clipped"
    ? `"${criterion.statement}" could not be measured: the AI judge could not see enough of the work ${MAX_CLIPPED_JUDGE_VERDICTS} times. It stays with the agent, which proves it or closes with a reason.`
    : `"${criterion.statement}" is still not passing after ${MAX_NON_HUMAN_ATTEMPTS} checks. It stays with the agent, which proves it or closes with a reason.`;
}

/**
 * The ask on a criterion's grade slot. The option VALUES are the grade
 * door's verdicts (`EvaluationVerdict` pass | fail), so an answer maps onto
 * `recordSessionEvaluation` with no translation table.
 */
export const CRITERION_SLOT_ASK: SlotAsk = {
  mode: "choose",
  options: [
    { label: "Pass", value: "pass" },
    { label: "Fail", value: "fail" },
  ],
  // Closed: the answer IS the verdict (`criterionVerdictOf`); words would
  // mark the slot answered while the grade never moves.
  allowOther: false,
};

/** A criterion slot answer's verdict, or `null` when it is not pass/fail. */
export function criterionVerdictOf(
  value: SlotAnswerValue | undefined
): "pass" | "fail" | null {
  if (value?.type !== "chip") return null;
  const v = value.chip.value ?? value.chip.label;
  return v === "pass" || v === "fail" ? v : null;
}

/**
 * THE GRADES DECLARED UP FRONT (work-model W5), kept in step with the
 * session's criteria — one locked write, after every criteria write (the
 * create, update and follow doors, and their approved proposals). The rule is
 * {@link reconcileGradeSlots}. NEVER THROWS: it runs after the session's own
 * write has committed, so a failure is logged and reported as `error`, never
 * thrown over a session that exists. `outputs` is the list as written, `null`
 * when nothing changed.
 */
export async function fileDeclaredGradeSlots(
  sessionId: string,
  opts: {
    /**
     * Owe the grade asks this write POSES (`focus_session.slot_asked`) in
     * its own transaction, as this caller's: the caller delivers
     * `askedOwed` (`dispatchOwed`). Absent: none owed.
     */
    asked?: { userId: string; agentUserId: string | null };
    /**
     * Who hands the grade cards to the person: the needs-you fact is owed in
     * this write's transaction, and the caller delivers `needsYou`
     * (`dispatchNeedsYou`). Absent: the person is not told.
     */
    handOff?: { byAgent: boolean; agentUserId?: string | null };
  } = {}
): Promise<{
  filed: string[];
  outputs: ExpectedOutput[] | null;
  askedOwed: OwedEvent[];
  needsYou?: OwedEvent | null;
  error?: string;
}> {
  let askedOwed: OwedEvent[] = [];
  try {
    const session = await db.query.focusSessions.findFirst({
      where: eq(focusSessions.id, sessionId),
      columns: { criteria: true, userId: true, expectedOutputs: true },
    });
    if (!session) return { filed: [], outputs: null, askedOwed };
    const criteria = readCriteria(session.criteria);
    // Nothing declares a grade and no declared grade slot is left to withdraw:
    // no evaluation read, no lock (most writes to most sessions).
    const stored = Array.isArray(session.expectedOutputs)
      ? (session.expectedOutputs as ExpectedOutput[])
      : [];
    if (!criteria.some(declaresGrade) && !stored.some(isDeclaredGradeSlot)) {
      return { filed: [], outputs: null, askedOwed };
    }
    const graded = new Set(
      (await listSessionEvaluations({ sessionId, userId: session.userId }))
        .filter((r) => r.evaluatorKind === "human")
        .map((r) => r.criterionKey)
    );
    let result: ReturnType<typeof reconcileGradeSlots> = null;
    const { asked, handOff } = opts;
    let needsYou: OwedEvent | null = null;
    await updateExpectedOutputsLocked(
      sessionId,
      (current) => {
        const reconciled = reconcileGradeSlots(current, criteria, graded);
        result = reconciled;
        return reconciled
          ? fileAskList(current, reconciled.outputs, {
              door: "criterion_grade",
            })
          : null;
      },
      asked || handOff
        ? {
            owe: async (tx, slots) => {
              if (asked) {
                askedOwed = await oweSlotsAsked(tx, {
                  userId: asked.userId,
                  sessionId,
                  before: slots.before,
                  after: slots.after,
                  agentUserId: asked.agentUserId,
                });
              }
              if (handOff) {
                needsYou = await oweSessionNeedsYou(tx, {
                  sessionId,
                  ...handOff,
                  reason: { kind: "slots", ...slots },
                });
              }
            },
          }
        : {}
    );
    const written = result as ReturnType<typeof reconcileGradeSlots>;
    if (!written) return { filed: [], outputs: null, askedOwed };
    // The list as stored (the lock stamps the new slot's key).
    const row = await db.query.focusSessions.findFirst({
      where: eq(focusSessions.id, sessionId),
      columns: { expectedOutputs: true },
    });
    return {
      filed: written.filed,
      needsYou,
      outputs: Array.isArray(row?.expectedOutputs)
        ? (row.expectedOutputs as ExpectedOutput[])
        : written.outputs,
      askedOwed,
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.warn({ err, sessionId }, "declared grade slots not reconciled");
    return { filed: [], outputs: null, askedOwed: [], error };
  }
}

/**
 * A grade slot filed for a criterion declared up front: a criterion slot
 * naming the output it checks. A slot filed for a failed check (before decision
 * 472bad3b) names none.
 */
function isDeclaredGradeSlot(o: ExpectedOutput | null | undefined): boolean {
  return (
    o?.kind === CRITERION_SLOT_KIND &&
    typeof o.outputKey === "string" &&
    o.outputKey !== ""
  );
}

/** A criterion the person grades on an output it names: one that gets a slot. */
function declaresGrade(c: SessionCriterion): boolean {
  return isCriterionRequired(c) && c.check.kind === "human" && !!c.outputKey;
}

/**
 * The pure half of {@link fileDeclaredGradeSlots}: the session's slots with
 * its declared grade slots in step with `criteria`, or `null` when nothing
 * changes (a second run over the same criteria writes nothing). A slot is
 * matched to its criterion by `criterionKey` (by label only for a legacy
 * criterion slot that carries none). For a declared grade slot not yet done:
 *   - its criterion still declares a grade (required, `human`, an output
 *     named): the slot follows it — label, why, and the output it waits on;
 *   - its criterion was removed, made optional, moved to a machine check, or
 *     no longer names an output: the slot is withdrawn
 *     (`retiredReason: "withdrawn"`), never left owed;
 * and for every criterion that declares a grade the person has not given yet
 * (`graded`: criterion keys with a human verdict) and that holds no live slot,
 * a withdrawn slot of its own comes back, a failed check's old slot
 * (`isCheckTheAgentKeeps`) becomes the grade it now asks for, else a new one is
 * filed. Done slots are left as they are.
 */
export function reconcileGradeSlots(
  outputs: readonly ExpectedOutput[],
  criteria: readonly SessionCriterion[],
  graded: ReadonlySet<string> = new Set(),
  now: Date = new Date()
): { outputs: ExpectedOutput[]; filed: string[] } | null {
  const byKey = new Map(criteria.map((c) => [c.key, c]));
  const at = now.toISOString();
  let changed = false;
  const next: ExpectedOutput[] = outputs.map((o) => {
    if (!isDeclaredGradeSlot(o) || o.status === "done") return o;
    if (o.retiredAt != null) return o;
    const c = o.criterionKey ? byKey.get(o.criterionKey) : undefined;
    if (!c || !declaresGrade(c)) {
      changed = true;
      return { ...o, retiredAt: at, retiredReason: "withdrawn" as const };
    }
    const synced = syncGradeSlot(o, c);
    if (synced !== o) changed = true;
    return synced;
  });
  const filed: string[] = [];
  for (const c of criteria) {
    if (!declaresGrade(c) || graded.has(c.key)) continue;
    const label = normalizeExpectedLabel(criterionSlotLabel(c));
    const mine = (o: ExpectedOutput | null | undefined) =>
      o?.kind === CRITERION_SLOT_KIND &&
      (o.criterionKey
        ? o.criterionKey === c.key
        : normalizeExpectedLabel(o.label) === label);
    const live = next.findIndex((o) => mine(o) && o.retiredAt == null);
    if (live !== -1) {
      const old = next[live]!;
      if (old.status === "done" || !isCheckTheAgentKeeps(old)) continue;
      next[live] = syncGradeSlot({ ...old, owedSince: at }, c);
      filed.push(c.key);
      continue;
    }
    const withdrawn = next.findIndex(
      (o) => mine(o) && isDeclaredGradeSlot(o) && o.status !== "done"
    );
    if (withdrawn !== -1) {
      const { retiredAt: _at, retiredReason: _why, ...rest } = next[withdrawn]!;
      next[withdrawn] = syncGradeSlot({ ...rest, owedSince: at }, c);
      filed.push(c.key);
      continue;
    }
    // Never a second slot under a label another slot already holds.
    if (next.some((o) => normalizeExpectedLabel(o?.label) === label)) continue;
    next.push(criterionSlot(c, declaredGradeWhy(c), now));
    filed.push(c.key);
  }
  return changed || filed.length > 0 ? { outputs: next, filed } : null;
}

/** A declared grade slot following its criterion; the same object when equal. */
function syncGradeSlot(o: ExpectedOutput, c: SessionCriterion): ExpectedOutput {
  const label = criterionSlotLabel(c);
  const why = declaredGradeWhy(c);
  if (
    o.label === label &&
    o.why === why &&
    o.outputKey === c.outputKey &&
    o.criterionKey === c.key
  ) {
    return o;
  }
  return { ...o, label, why, outputKey: c.outputKey, criterionKey: c.key };
}

/** WHY the person grades a criterion declared up front (statement clipped). */
export function declaredGradeWhy(criterion: SessionCriterion): string {
  const statement =
    criterion.statement.length > CRITERION_WHY_STATEMENT_MAX
      ? `${criterion.statement.slice(0, CRITERION_WHY_STATEMENT_MAX - 1)}…`
      : criterion.statement;
  return `You grade this one: mark "${statement}" pass or fail.`;
}

/** The human-owned slot of a grade declared up front. */
function criterionSlot(
  criterion: SessionCriterion,
  why: string,
  now: Date = new Date()
): ExpectedOutput {
  return reconcileOwedSince(
    {
      kind: CRITERION_SLOT_KIND,
      label: criterionSlotLabel(criterion),
      // WHICH criterion this slot stands for, as a machine key. The label is
      // prose and is clipped, so a surface must never match it back to find
      // the criterion — that would fork this file's label format into every
      // UI. Slots filed before this field existed carry none.
      criterionKey: criterion.key,
      // The output a declared grade waits on (`isGradeAwaitingOutput`).
      ...(criterion.outputKey ? { outputKey: criterion.outputKey } : {}),
      status: "pending",
      owner: "human",
      blockedReason: "decision",
      why,
      // HOW the person answers it — pass or fail, rendered by every surface
      // from the generic ask. Answering it reaches THIS module's grade door
      // (`answerSessionSlot` → `gradeCriterionAsOwner`), never a second one.
      ask: CRITERION_SLOT_ASK,
    },
    now
  );
}

/**
 * THE GRADE CARD A QUESTION NAMED (`unblocksTarget`): a check only the person
 * grades, on no output, has no card from the start, so the answer to a question
 * that named it files one. It is the ASKER's (`askedBy`): without a name it
 * would read as a failed check's old card, which asks nobody
 * (`isCheckTheAgentKeeps`). Nothing when the person graded it, or a card of it
 * is there.
 */
export async function fileNamedGradeSlot(p: {
  sessionId: string;
  userId: string;
  criterion: SessionCriterion;
  askedBy: string;
}): Promise<boolean> {
  const { sessionId, userId, criterion } = p;
  const graded = (await listSessionEvaluations({ sessionId, userId })).some(
    (r) => r.criterionKey === criterion.key && r.evaluatorKind === "human"
  );
  if (graded) return false;
  let askedOwed: OwedEvent[] = [];
  const filed = await updateExpectedOutputsLocked(
    sessionId,
    (current) => {
      const there = current.some(
        (o) =>
          o?.kind === CRITERION_SLOT_KIND &&
          o.criterionKey === criterion.key &&
          o.retiredAt == null &&
          !isCheckTheAgentKeeps(o)
      );
      if (there) return null;
      const card = {
        ...criterionSlot(criterion, declaredGradeWhy(criterion)),
        askedBy: p.askedBy,
      };
      // A failed check's old card gives way: one card a check.
      const rest = current.filter(
        (o) => !(isCheckTheAgentKeeps(o) && o.criterionKey === criterion.key)
      );
      return fileAskList(current, [...rest, card], {
        door: "criterion_question",
      });
    },
    {
      owe: async (tx, slots) => {
        askedOwed = await oweSlotsAsked(tx, {
          userId,
          sessionId,
          ...slots,
          agentUserId: p.askedBy,
        });
      },
    }
  );
  await dispatchOwed(askedOwed);
  return filed;
}

/**
 * The slots with the open slot a failed check of `criterion` once filed
 * retired as resolved, or `null` when there is none. Pure. A grade declared up front
 * (`outputKey`) is the person's own and is left alone.
 */
export function withoutEscalationSlot(
  outputs: readonly ExpectedOutput[],
  criterion: SessionCriterion,
  now: Date = new Date()
): ExpectedOutput[] | null {
  const label = normalizeExpectedLabel(criterionSlotLabel(criterion));
  let closed = false;
  const next = outputs.map((o) => {
    const mine =
      o?.kind === CRITERION_SLOT_KIND &&
      !isDeclaredGradeSlot(o) &&
      (o.criterionKey
        ? o.criterionKey === criterion.key
        : normalizeExpectedLabel(o.label) === label);
    if (!mine || o.status === "done" || o.retiredAt != null) return o;
    closed = true;
    return {
      ...o,
      retiredAt: now.toISOString(),
      retiredReason: "resolved" as const,
    };
  });
  return closed ? next : null;
}

/** Every evaluation row of a session, oldest first (owner-floored). */
export async function listSessionEvaluations(params: {
  sessionId: string;
  userId: string;
}): Promise<SessionEvaluationRow[]> {
  return db
    .select(evaluationColumns())
    .from(sessionEvaluations)
    .where(
      and(
        eq(sessionEvaluations.sessionId, params.sessionId),
        eq(sessionEvaluations.userId, params.userId)
      )
    )
    .orderBy(asc(sessionEvaluations.createdAt));
}

export interface SessionEvaluationSummary {
  criteria: SessionCriterion[];
  /** The CURRENT row per criterion (human wins), for criteria still declared. */
  evaluations: SessionEvaluationRow[];
  verdict: SessionVerdict;
}

/**
 * Keys of the criteria whose automatic checks are spent without a pass and
 * that no person graded: the owner's grade is what still moves them. Pure;
 * the bound is {@link criterionAttempts}'.
 */
function spentCriteria(
  criteria: readonly SessionCriterion[],
  rows: readonly SessionEvaluationRow[]
): string[] {
  const latest = new Map(
    latestEvaluationPerCriterion(rows).map((r) => [r.criterionKey, r])
  );
  return criteria
    .filter((c) => {
      const now = latest.get(c.key);
      return (
        c.check.kind !== "human" &&
        !!now &&
        now.verdict !== "pass" &&
        now.evaluatorKind !== "human" &&
        criterionAttempts(rows.filter((r) => r.criterionKey === c.key))
          .spentBy !== null
      );
    })
    .map((c) => c.key);
}

/** Pure: project a session's criteria + all its rows into the read shape. */
export function summarizeEvaluations(
  rawCriteria: unknown,
  rows: readonly SessionEvaluationRow[]
): SessionEvaluationSummary {
  const criteria = readCriteria(rawCriteria);
  const declared = new Set(criteria.map((c) => c.key));
  const evaluations = latestEvaluationPerCriterion(rows).filter((r) =>
    declared.has(r.criterionKey)
  );
  return {
    criteria,
    evaluations,
    verdict: computeSessionVerdict(criteria, evaluations),
  };
}

/**
 * The read shape every session door carries: `criteria`, `verdict`, and the
 * latest evaluation per criterion. One query; none when the session declares
 * no criteria.
 */
export async function loadSessionEvaluationSummary(
  session: Pick<FocusSession, "id" | "userId" | "criteria">
): Promise<SessionEvaluationSummary> {
  return (await loadSessionEvaluation(session)).summary;
}

/**
 * {@link loadSessionEvaluationSummary} and, from the same rows, the criteria
 * the AI used up ({@link spentCriteria}). Apart from the summary, which every
 * wire door returns as it is.
 */
export async function loadSessionEvaluation(
  session: Pick<FocusSession, "id" | "userId" | "criteria">
): Promise<{ summary: SessionEvaluationSummary; spent: string[] }> {
  const hasCriteria = readCriteria(session.criteria).length > 0;
  const rows = hasCriteria
    ? await listSessionEvaluations({
        sessionId: session.id,
        userId: session.userId,
      })
    : [];
  const summary = summarizeEvaluations(session.criteria, rows);
  return { summary, spent: spentCriteria(summary.criteria, rows) };
}

/**
 * Batch the verdict onto a PAGE of session rows — ONE `session_evaluations`
 * read for the whole page, never N+1, and none when no row declares criteria.
 * `verdict` is attached only to rows WITH criteria; a row without it declares
 * none (it is never "unknown"). A failed read THROWS, like the participants
 * projection beside it, so a broken lookup can never render as "no criteria".
 */
export async function attachSessionVerdicts<
  T extends Pick<FocusSession, "id" | "userId" | "criteria">,
>(
  rows: T[],
  database: typeof db = db
): Promise<Array<T & { verdict?: SessionVerdict }>> {
  const graded = rows.filter((r) => readCriteria(r.criteria).length > 0);
  if (graded.length === 0) return rows;
  const evals = await database
    .select(evaluationColumns())
    .from(sessionEvaluations)
    .where(
      inArray(
        sessionEvaluations.sessionId,
        graded.map((r) => r.id)
      )
    );
  const bySession = new Map<string, SessionEvaluationRow[]>();
  for (const e of evals) {
    const list = bySession.get(e.sessionId) ?? [];
    list.push(e);
    bySession.set(e.sessionId, list);
  }
  return rows.map((r) => {
    if (readCriteria(r.criteria).length === 0) return r;
    // Owner floor, same as `listSessionEvaluations`: only rows the session's
    // owner's evaluations count.
    const mine = (bySession.get(r.id) ?? []).filter(
      (e) => e.userId === r.userId
    );
    return { ...r, verdict: summarizeEvaluations(r.criteria, mine).verdict };
  });
}
