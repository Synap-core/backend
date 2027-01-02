/**
 * evaluateSession — run a session's PENDING criteria through the evaluation
 * ladder, in order of trust:
 *
 *   evidence   — deterministic: the agent posted `{ [evidenceKey]: { passed } }`,
 *                or under the check's own key (`evidence-name.ts`).
 *                No evidence posted ⇒ nothing is recorded (not a fail).
 *   capability — the criterion's capability verb, via `executeCapability` with
 *                `suppressProposal` (a check never files a proposal) and
 *                `requireReadOnly` (a check only measures: a verb that may
 *                change something is not run). The run's result must carry a boolean `passed`; anything else — including
 *                an execution ERROR — is `unmeasured` with the reason, never `fail`.
 *                `session.facts` is answered here, from what the POD recorded
 *                (`session-facts.ts`): no fact yet records nothing, and a pass
 *                stands even after the retry bound (`record.ts` rule 2).
 *   judge      — the IS criteria judge, never the model that worked the session.
 *                It reads the produced work's CONTENT (`judge-material.ts`),
 *                not only the output labels. A judge that could not run
 *                records nothing and says why.
 *   human      — left unmeasured until the owner grades it.
 *
 * "Pending" = not already passing, not human-graded, attempts remaining. Every
 * row goes through `recordSessionEvaluation`, which owns the retry bound — this
 * function decides WHAT to record. A spent criterion stays the agent's work
 * whichever door evaluated it, and the room gets the news: a failed check is
 * never a person's ask (founder decision 472bad3b, 24 Dec 2026).
 */

import { looksLikeNeedRef } from "@synap-core/types/needs";
import { resolveNeedVerb } from "../../needs/space-needs.js";
import {
  db,
  focusSessions,
  and,
  eq,
  drizzleSql,
  listHolds,
  setSessionStatus,
} from "@synap/database";
import {
  readCriteria,
  type ExpectedOutput,
  type SessionCriterion,
} from "@synap/playbooks";
import { deriveSlotKeys } from "../slot-keys.js";
import { loadSessionProcess } from "@synap/jobs/utils/session-process.js";
import { BACKFILL_GRADE_EVIDENCE } from "@synap/jobs/utils/playbook-scorecard.js";
import {
  isJudgeRequestRefused,
  judgeSessionCriteria,
  resolveIntelligenceService,
} from "@synap/intelligence-client";
import { createLogger } from "@synap-core/core";
import {
  isTerminalSessionStatus,
  sessionStatusCategory,
  sessionStatusesIn,
  type EvaluationVerdict,
} from "@synap-core/types/focus-sessions";
import {
  describeAiFailure,
  type AiFailureClass,
} from "../../../utils/ai-failure.js";
import { executeCapability } from "../../capabilities/execute-capability.js";
import { runAsCheck } from "../../capabilities/check-scope.js";
import { isNotMeasurable } from "../../capabilities/measure-check-read.js";
import {
  MEASURE_CHECK_VERB,
  describeMeasure,
  isMeasureDetail,
  type MeasureDetail,
} from "../../capabilities/measure-check.js";
import {
  CHECK_GATE_METADATA_KEY,
  checkGateFailing,
} from "../../playbooks/stage-gate.js";
import {
  CLIPPED_MATERIAL_EVIDENCE,
  criterionAttempts,
  criterionExhaustedNews,
  listSessionEvaluations,
  recordSessionEvaluation,
  type EvaluationTx,
  summarizeEvaluations,
  type SessionEvaluationRow,
  type SessionEvaluationSummary,
} from "./record.js";
import {
  evidenceFor,
  evidenceNameOf,
  noEvidenceReason,
} from "./evidence-name.js";
import {
  buildJudgeMaterial,
  isClippedMaterial,
  LEGACY_IS_MATERIAL_MAX,
  loadCancelledSteps,
  loadProducedMaterial,
  loadRoomMaterial,
  loadSubjectRecord,
  MATERIAL_MAX,
} from "./judge-material.js";
import { otherGradeReaders } from "./grade-readers.js";
import {
  keepHeldGrades,
  releaseHeldGrade,
  type HeldGradeNotice,
} from "../held-grade.js";
import {
  SESSION_FACTS_VERB,
  isSessionFactCheck,
} from "./session-facts-spec.js";

const logger = createLogger({ module: "focus-sessions/evaluate" });

/** What an agent posts: one entry per evidence key. */
export type PostedEvidence = Record<
  string,
  { passed: boolean; detail?: string }
>;

export interface EvaluateSessionParams {
  sessionId: string;
  userId: string;
  agentUserId?: string | null;
  evidence?: PostedEvidence;
  /**
   * Restrict to the criteria copied from this stage (the `check` gate).
   * Absent (and no `criterionKeys`): the criteria of a stage the session has
   * not reached yet are skipped, never graded early (db6a5e17) — see
   * {@link criteriaNotReached}.
   */
  stageKey?: string;
  /**
   * Restrict to these check kinds. The evidence door passes `["evidence"]` so
   * posting evidence never spends an LLM call or runs a capability.
   */
  kinds?: ReadonlyArray<SessionCriterion["check"]["kind"]>;
  /**
   * Restrict to the criteria a fact is ABOUT: a criterion whose key, or whose
   * evidence key, is listed. The event re-check (`dev-loop/recheck-criteria.ts`)
   * passes the criteria about the outcome a fact just moved, so a merge
   * re-grades the criteria on that PR and never the rest of the session.
   */
  criterionKeys?: ReadonlyArray<string>;
  /**
   * The check of a stage gate, inside an advance (`stage-gate.ts`): the
   * gate reads the grades itself, so this evaluation neither resumes a held
   * gate nor advances the step (that would advance twice in one move).
   */
  asGateCheck?: boolean;
  /**
   * The pod's correction of its own count (`tracks/goal-recount.ts`), measured
   * already: recorded on the measured checks named by `criterionKeys`, a
   * passing or a spent one too. Nothing else is graded, and a person's grade
   * stands.
   */
  recount?: {
    /** The new grade's words (`describeRecount`). */
    said: string;
    now: { passed: boolean; detail: MeasureDetail } | { reason: string };
    /** `RecordSessionEvaluationParams.inWrite`. */
    inWrite?: (tx: EvaluationTx) => Promise<string | null>;
  };
  /** Mark the judge's grades as given late to an old run ({@link BACKFILL_GRADE_EVIDENCE}). */
  backfill?: boolean;
}

/**
 * The most criteria one judge call takes: the IS refuses more (its
 * `JudgeCriteriaRequestSchema`, `criteria.max(12)`), while a session stores up
 * to 24 (`MAX_STORED_SESSION_CRITERIA`).
 */
export const JUDGE_CRITERIA_PER_CALL = 12;

export interface CriterionRunOutcome {
  key: string;
  /** `recorded` wrote a row; `skipped` wrote nothing and says why. */
  status: "recorded" | "skipped";
  verdict?: EvaluationVerdict;
  reason?: string;
  /**
   * Set on a `skipped` judge criterion when the judge could not run: the AI
   * failure class, read by the one failure door (`utils/ai-failure.ts`). It is
   * not a verdict on the work, so a check gate whose only misses carry it
   * holds the stage instead of sending the run back (`stage-gate.ts`).
   */
  failureClass?: AiFailureClass;
  /** With `failureClass`: the only AI judge here did the work itself. */
  noOtherJudge?: true;
}

/** What the agent reads when its last check of a required criterion missed. */
const SPENT_CHECK_REASON =
  "That was its last automatic check. It stays the agent's work and the person is not asked: only a fact the pod records (a `session.facts` check) or the person's own grade can still pass it; otherwise the session closes with a `reason`.";

export type EvaluateSessionResult =
  | { status: "not_found" }
  | ({
      status: "evaluated";
      results: CriterionRunOutcome[];
      /** True when this evaluation cleared a check gate and resumed the run. */
      resumed: boolean;
      /** The criteria whose judge could not run, and what to do: `held-grade.ts`. */
      notGraded?: HeldGradeNotice;
    } & SessionEvaluationSummary);

/** Pure: which criteria still need a non-human check. */
export function pendingCriteria(
  criteria: SessionCriterion[],
  rows: readonly Pick<
    SessionEvaluationRow,
    "criterionKey" | "evaluatorKind" | "verdict" | "evidence"
  >[],
  latest: readonly Pick<SessionEvaluationRow, "criterionKey" | "verdict">[]
): SessionCriterion[] {
  const current = new Map(latest.map((r) => [r.criterionKey, r.verdict]));
  return criteria.filter((c) => {
    if (c.check.kind === "human") return false;
    if (current.get(c.key) === "pass") return false;
    const mine = rows.filter((r) => r.criterionKey === c.key);
    if (mine.some((r) => r.evaluatorKind === "human")) return false;
    return criterionAttempts(mine).spentBy === null;
  });
}

/**
 * Pure: a capability run's outcome as a verdict. Only an explicit boolean
 * `passed` on a completed run is a verdict; everything else is unmeasured.
 */
export function capabilityVerdict(
  result: Awaited<ReturnType<typeof executeCapability>>
): {
  verdict: EvaluationVerdict;
  rationale: string;
  /** A structured `detail` (a measure's value and bar), kept as the grade's evidence. */
  evidence?: Record<string, unknown>;
} {
  if (result.kind === "run") {
    const passed = (result.result as { passed?: unknown } | null)?.passed;
    if (typeof passed === "boolean") {
      const detail = (result.result as { detail?: unknown }).detail;
      if (detail && typeof detail === "object" && !Array.isArray(detail)) {
        // `measure.check` (P8): `{ value, threshold, comparator, op }`. The
        // sentence is the grade's rationale and its evidence `detail` (what
        // the scorecard shows); the numbers stay beside it.
        const rationale = isMeasureDetail(detail)
          ? describeMeasure(detail)
          : `passed: ${passed}`;
        return {
          verdict: passed ? "pass" : "fail",
          rationale,
          evidence: { detail: rationale, result: detail },
        };
      }
      return {
        verdict: passed ? "pass" : "fail",
        rationale: typeof detail === "string" ? detail : `passed: ${passed}`,
      };
    }
    return {
      verdict: "unmeasured",
      rationale: "The capability ran but returned no boolean `passed`.",
    };
  }
  const why =
    "message" in result
      ? result.message
      : "reason" in result
        ? result.reason
        : result.kind;
  return {
    verdict: "unmeasured",
    rationale: `The check could not run (${result.kind}): ${why}`,
  };
}

/**
 * The outcome a criterion checks, as a capability parameter: the session's
 * slot the criterion names by `outputKey`, `{ outcome: {key, kind, label,
 * ref?} }`, or nothing when it names none the session holds. Pure.
 */
export function outcomeParameter(
  expectedOutputs: unknown,
  criterion: Pick<SessionCriterion, "outputKey">
): { outcome?: { key: string; kind: string; label: string; ref?: unknown } } {
  const outputKey = criterion.outputKey;
  if (!outputKey) return {};
  const slots = Array.isArray(expectedOutputs)
    ? (expectedOutputs as ExpectedOutput[])
    : [];
  const index = deriveSlotKeys(slots).indexOf(outputKey);
  const slot = index === -1 ? undefined : slots[index];
  if (!slot) return {};
  return {
    outcome: {
      key: outputKey,
      kind: slot.kind,
      label: slot.label,
      ...(slot.ref ? { ref: slot.ref } : {}),
    },
  };
}

export async function evaluateSession(
  params: EvaluateSessionParams
): Promise<EvaluateSessionResult> {
  const { sessionId, userId } = params;
  const agentUserId = params.agentUserId ?? null;

  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, sessionId),
      eq(focusSessions.userId, userId)
    ),
  });
  if (!session) return { status: "not_found" };

  const criteria = readCriteria(session.criteria);
  const rows = await listSessionEvaluations({ sessionId, userId });
  const before = summarizeEvaluations(session.criteria, rows);
  const movable = pendingCriteria(criteria, rows, before.evaluations);
  // A fact check is read again even once its tries are spent: only a pass can
  // come of it (`record.ts` refuses anything else).
  const spentFacts = criteria.filter(
    (c) =>
      isSessionFactCheck(c.check) &&
      !movable.includes(c) &&
      !before.evaluations.some(
        (r) =>
          r.criterionKey === c.key &&
          (r.verdict === "pass" || r.evaluatorKind === "human")
      )
  );
  const recounted = params.recount
    ? criteria.filter(
        (c) =>
          c.check.kind === "capability" &&
          c.check.capability === MEASURE_CHECK_VERB &&
          !!params.criterionKeys?.includes(c.key) &&
          !rows.some(
            (r) => r.criterionKey === c.key && r.evaluatorKind === "human"
          )
      )
    : null;
  const pending = (recounted ?? [...movable, ...spentFacts]).filter(
    (c) =>
      (params.stageKey === undefined || c.stageKey === params.stageKey) &&
      (params.kinds === undefined || params.kinds.includes(c.check.kind)) &&
      (params.criterionKeys === undefined ||
        params.criterionKeys.includes(c.key) ||
        (c.check.kind === "evidence" &&
          c.check.evidenceKey !== undefined &&
          params.criterionKeys.includes(c.check.evidenceKey)))
  );

  const results: CriterionRunOutcome[] = [];
  // BOUNDED BY DEFAULT (db6a5e17): a call that names no stage and no criteria
  // grades the stages up to the session's current one. A judge run on a stage
  // whose work does not exist yet spends one of its attempts for nothing.
  const notReached =
    params.stageKey === undefined && params.criterionKeys === undefined
      ? await criteriaNotReached(
          session,
          // The caller named its proof: graded, whatever the stage.
          pending.filter((c) => !evidenceFor(c, params.evidence, criteria))
        )
      : new Map<string, string>();
  for (const [key, reason] of notReached) {
    results.push({ key, status: "skipped", reason });
  }
  const exhausted: Array<{
    criterion: SessionCriterion;
    by: "attempts" | "clipped";
  }> = [];
  const record = async (
    c: SessionCriterion,
    verdict: EvaluationVerdict,
    extra: {
      evaluatorId?: string | null;
      evidence?: Record<string, unknown>;
      rationale?: string;
      podRecorded?: boolean;
    },
    /** Said with the recorded outcome (why this row did not spend an attempt). */
    note?: string
  ) => {
    const out = await recordSessionEvaluation({
      sessionId,
      userId,
      agentUserId,
      criterionKey: c.key,
      verdict,
      evaluatorKind: c.check.kind,
      ...extra,
      ...(params.recount
        ? { recount: true, inWrite: params.recount.inWrite }
        : {}),
    });
    if (out.status === "recorded" && out.exhausted) {
      exhausted.push({ criterion: c, by: out.exhaustedBy ?? "attempts" });
    }
    results.push(
      out.status === "recorded"
        ? {
            key: c.key,
            status: "recorded",
            verdict,
            ...(out.exhausted
              ? { reason: SPENT_CHECK_REASON }
              : note
                ? { reason: note }
                : {}),
          }
        : {
            key: c.key,
            status: "skipped",
            reason: "reason" in out ? out.reason : out.status,
          }
    );
  };

  const judged: SessionCriterion[] = [];
  for (const c of pending) {
    if (notReached.has(c.key)) continue;
    if (c.check.kind === "evidence") {
      const posted = evidenceFor(c, params.evidence, criteria);
      if (!posted || typeof posted.passed !== "boolean") {
        results.push({
          key: c.key,
          status: "skipped",
          reason: noEvidenceReason(c, params.evidence, criteria),
        });
        continue;
      }
      await record(c, posted.passed ? "pass" : "fail", {
        evidence: { [evidenceNameOf(c)!]: posted },
        ...(posted.detail ? { rationale: posted.detail } : {}),
      });
    } else if (isSessionFactCheck(c.check)) {
      // Loaded on use: the readers pull the event and pull-request graph.
      const { readSessionFact } = await import("./session-facts.js");
      let answer: Awaited<ReturnType<typeof readSessionFact>>;
      try {
        answer = await readSessionFact(session, c);
      } catch (err) {
        logger.warn(
          { err, sessionId, criterionKey: c.key },
          "the recorded facts could not be read"
        );
        results.push({
          key: c.key,
          status: "skipped",
          reason: "The pod's recorded facts could not be read; try again.",
        });
        continue;
      }
      if (answer.met === null || (!answer.met && spentFacts.includes(c))) {
        // No report is not a failure of the work: nothing is recorded.
        results.push({ key: c.key, status: "skipped", reason: answer.detail });
        continue;
      }
      await record(c, answer.met ? "pass" : "fail", {
        evaluatorId: SESSION_FACTS_VERB,
        rationale: answer.detail,
        evidence: {
          detail: answer.detail,
          ...(answer.commits ? { commits: answer.commits } : {}),
        },
        podRecorded: answer.bound === true,
      });
    } else if (c.check.kind === "capability") {
      // A NEED ref (`need:gate/fetch_record`, 0426): the verb the provider the
      // session's space bound to it. Not filled (or no single verb): the
      // criterion is not graded, and the reason is said, never a silent pass.
      let verbId = c.check.capability;
      if (verbId && looksLikeNeedRef(verbId)) {
        const resolved = await resolveNeedVerb({
          need: verbId,
          workspaceId: session.workspaceId,
          userId,
        });
        if ("reason" in resolved) {
          results.push({
            key: c.key,
            status: "skipped",
            reason: resolved.reason,
          });
          continue;
        }
        verbId = resolved.verbId;
      }
      if (params.recount) {
        const { said, now } = params.recount;
        await record(
          c,
          "passed" in now ? (now.passed ? "pass" : "fail") : "unmeasured",
          {
            evaluatorId: verbId,
            rationale: said,
            evidence: {
              detail: said,
              ...("detail" in now ? { result: now.detail } : {}),
            },
          }
        );
        continue;
      }
      const { verdict, rationale, evidence } = await runAsCheck(() =>
        executeCapability({
          verbId,
          parameters: {
            // The criterion's own arguments (`check.params`, P8: a measure's
            // op, params and bar) first, so the evaluator's own keys win.
            ...(c.check.params ?? {}),
            sessionId,
            criterionKey: c.key,
            // The outcome this criterion checks (`outputKey`), with its `ref`,
            // so a verb that reads the world (a GitHub PR read) can find WHAT
            // to check without a second lookup (plan v5 T2).
            ...outcomeParameter(session.expectedOutputs, c),
          },
          workspaceId: session.workspaceId,
          userId,
          agentUserId,
          suppressProposal: true,
          // A check only measures, whoever declared it (a session, a playbook, a
          // goal): a verb that may change something is not run, and the criterion
          // is unmeasured with that reason. What holds for it holds for all it
          // calls (`runAsCheck`).
          requireReadOnly: true,
          // A check run is a measurement, not work: the event only, never a
          // "Ran capability …" recall fact per attempt.
          observability: "mirror",
          sessionId,
        })
      ).then(capabilityVerdict, (err: unknown) => {
        // An answer about the check (nothing to count, refused by name) is its
        // grade, and the next criterion is graded; a failed read throws.
        if (!isNotMeasurable(err)) throw err;
        return {
          verdict: "unmeasured" as const,
          rationale: err.message,
          evidence: undefined,
        };
      });
      await record(c, verdict, {
        evaluatorId: verbId,
        rationale,
        ...(evidence ? { evidence } : {}),
      });
    } else if (c.check.kind === "judge") {
      judged.push(c);
    }
  }

  if (judged.length > 0) {
    try {
      const svc = await resolveIntelligenceService({
        userId,
        workspaceId: session.workspaceId ?? undefined,
      });
      const modelId = (session.metadata as { modelId?: unknown } | null)
        ?.modelId;
      // The judge reads the WORK, not its labels: the produced documents' and
      // entities' content, floored to the session owner. A failed read throws
      // into the catch below ("the judge could not run"), never a verdict
      // over labels alone.
      // The room is read too (evidence is often posted there), as the owner:
      // a room they cannot read, or a failed read, is stated in the material,
      // not fatal to the judge.
      // Shown only what everybody who reads the grade may open.
      const readers = await otherGradeReaders({
        id: sessionId,
        userId,
        trackId: session.trackId ?? null,
      });
      const [subject, made, room, cancelledSteps] = await Promise.all([
        loadSubjectRecord({
          subjectEntityId: session.subjectEntityId,
          userId,
          readers,
        }),
        loadProducedMaterial({ sessionId, userId, readers }),
        loadRoomMaterial({ channelId: session.channelId, userId }),
        loadCancelledSteps({ sessionId, userId, readers }),
      ]);
      const produced = subject ? [subject, ...made] : made;
      // Earlier verdicts of EVERY criterion graded now are withheld from
      // every call, so a split into several calls never shows one criterion
      // another's prior verdict on itself.
      const judgedKeys = new Set(judged.map((c) => c.key));
      const material = (max: number, focus?: SessionCriterion) =>
        buildJudgeMaterial(
          session,
          rows,
          params.evidence,
          produced,
          room,
          max,
          judgedKeys,
          focus
            ? {
                key: focus.key,
                statement: focus.statement,
                ...(focus.check.hint ? { hint: focus.check.hint } : {}),
              }
            : undefined,
          cancelledSteps
        );
      // ONE call over one shared material while everything fits. Once
      // something must be cut, each criterion gets material chosen for it
      // (its outline + sections, `judge-material.ts` `excerpt`), and criteria
      // whose material comes out identical share a call.
      const shared = material(MATERIAL_MAX);
      const scoped = isClippedMaterial(shared);
      const groups = new Map<string, SessionCriterion[]>();
      for (const c of judged) {
        const m = scoped ? material(MATERIAL_MAX, c) : shared;
        groups.set(m, [...(groups.get(m) ?? []), c]);
      }
      const calls = [...groups].flatMap(([m, all]) =>
        Array.from(
          { length: Math.ceil(all.length / JUDGE_CRITERIA_PER_CALL) },
          (_, i) =>
            [
              m,
              all.slice(
                i * JUDGE_CRITERIA_PER_CALL,
                (i + 1) * JUDGE_CRITERIA_PER_CALL
              ),
            ] as const
        )
      );
      for (const [first, group] of calls) {
        try {
          const judge = (m: string) =>
            judgeSessionCriteria(svc.endpoint, svc.serviceApiKey, {
              criteria: group.map((c) => {
                // The output it checks, so the judge grades that output.
                const { outcome } = outcomeParameter(
                  session.expectedOutputs,
                  c
                );
                return {
                  key: c.key,
                  statement: c.statement,
                  ...(c.check.hint ? { hint: c.check.hint } : {}),
                  ...(outcome
                    ? {
                        output: {
                          key: outcome.key,
                          kind: outcome.kind,
                          label: outcome.label,
                        },
                      }
                    : {}),
                };
              }),
              material: m,
              ...(typeof modelId === "string" && modelId
                ? { excludeModel: modelId }
                : {}),
            });
          // An IS deployed before the material cap was raised refuses the
          // larger material as a bad request: rebuild it at that IS's cap
          // (the same fair budget and the same focus, not a blind cut) and
          // ask ONCE more. Any other failure, or a second refusal, is "the
          // judge could not run" below.
          // The material the verdicts were given over: the retry's when the
          // IS refused the first.
          let sent = first;
          const judgement = await judge(first).catch((err: unknown) => {
            if (!isJudgeRequestRefused(err)) throw err;
            logger.warn(
              {
                sessionId,
                err: err instanceof Error ? err.message : String(err),
              },
              `IS refused the judge request; retrying with material capped at ${LEGACY_IS_MATERIAL_MAX}`
            );
            sent = material(
              LEGACY_IS_MATERIAL_MAX,
              scoped ? group[0] : undefined
            );
            return judge(sent);
          });
          const clipped = isClippedMaterial(sent);
          const byKey = new Map(judgement.verdicts.map((v) => [v.key, v]));
          for (const c of group) {
            const v = byKey.get(c.key);
            if (judgement.decider === "none" || !judgement.model || !v) {
              // The judge answered without a verdict (its only model is the
              // one that did the work, or it named none for this criterion):
              // the judge could not run, which is not a verdict on the work.
              // It carries a class like every could-not-run, so a check gate
              // holds on it instead of sending the run back (decision 8:
              // nothing is failed by a judge that did not answer). No failure
              // class names this case; `unknown` is the one that claims no
              // cause.
              results.push({
                key: c.key,
                status: "skipped",
                reason: `The AI judge could not run: ${v?.rationale || "no judge could grade this criterion."}`,
                failureClass: "unknown",
                ...(judgement.decider === "none"
                  ? { noOtherJudge: true as const }
                  : {}),
              });
              continue;
            }
            // `unmeasured` over a cut material: the judge could not see
            // enough of the work, which is not a check of it. The row is
            // kept (its rationale is the news) and marked, so it does not
            // spend one of the agent's attempts (`criterionAttempts`).
            const overClipped = clipped && v.verdict === "unmeasured";
            await record(
              c,
              v.verdict,
              {
                evaluatorId: judgement.model,
                rationale: v.rationale,
                ...(overClipped || params.backfill
                  ? {
                      evidence: {
                        ...(overClipped ? CLIPPED_MATERIAL_EVIDENCE : {}),
                        ...(params.backfill ? BACKFILL_GRADE_EVIDENCE : {}),
                      },
                    }
                  : {}),
              },
              overClipped
                ? "The judge read cut material, so this unmeasured does not spend one of the agent's attempts."
                : undefined
            );
          }
        } catch (err) {
          results.push(...judgeCouldNotRun(sessionId, group, err));
        }
      }
    } catch (err) {
      results.push(...judgeCouldNotRun(sessionId, judged, err));
    }
  }

  if (
    exhausted.length > 0 &&
    session.channelId &&
    // The news says the criterion stays with the agent: false once it ended.
    !isTerminalSessionStatus(session.status)
  ) {
    await postExhaustedNews(session.channelId, session.userId, exhausted);
  }

  const after = summarizeEvaluations(
    session.criteria,
    await listSessionEvaluations({ sessionId, userId })
  );
  if (params.asGateCheck) {
    return { status: "evaluated", results, resumed: false, ...after };
  }
  // A judge that could not run is kept with its reason and asked again. A held
  // gate keeps its own (above); an old run graded late has its batch's.
  const notGraded = params.backfill
    ? undefined
    : await keepHeldGrades(session, results);
  const resumed = await resumeCheckGateIfMet({
    sessionId,
    userId,
    summary: after,
  });
  // A pass may complete the stage's work: the step moves on by itself (W6).
  const passed = results
    .filter((r) => r.status === "recorded" && r.verdict === "pass")
    .map((r) => r.key);
  if (!resumed && passed.length > 0) {
    const { advanceOnGrade } = await import("../advance-if-stage-met.js");
    await advanceOnGrade({ sessionId, criterionKeys: passed });
  }
  return {
    status: "evaluated",
    results,
    resumed,
    ...(notGraded ? { notGraded } : {}),
    ...after,
  };
}

/**
 * The skipped results of criteria the judge could not grade because the call
 * failed. The reason is the failure in words from the one failure door
 * (`describeAiFailure`: the IS's own classification when it sent one), never
 * the raw HTTP body, which stays in the log. Its class rides along so the
 * check gate can tell "the AI could not run" from a verdict.
 */
function judgeCouldNotRun(
  sessionId: string,
  criteria: readonly SessionCriterion[],
  err: unknown
): CriterionRunOutcome[] {
  // The cause alone: what comes next is the reply's (`notGraded.next`).
  const failure = describeAiFailure(err, { advice: false });
  logger.warn(
    {
      sessionId,
      failureClass: failure.class,
      err: err instanceof Error ? err.message : String(err),
    },
    "the judge could not run"
  );
  const reason = `The AI judge could not run: ${failure.message}`;
  return criteria.map((c): CriterionRunOutcome => ({
    key: c.key,
    status: "skipped",
    reason,
    failureClass: failure.class,
  }));
}

/**
 * The pending criteria of a stage AFTER the session's current one, each with
 * the reason it is skipped. The stage order is the session's own stages, else
 * its run's (`loadSessionProcess`: the frozen snapshot, then the playbook). A
 * criterion with no stage, or a stage the order does not list, is graded as
 * before; the caller leaves out an evidence criterion whose proof it posts (it
 * named it). A session in no stage has reached none; a session at a
 * stage the order does not list (renamed, another snapshot) is at an unknown
 * place, so everything is graded, as before. A closed session enters no
 * more stages: everything is graded.
 */
export async function criteriaNotReached(
  session: {
    id: string;
    status: string;
    playbookId: string | null;
    currentStage: string | null;
    stages: unknown;
  },
  pending: readonly SessionCriterion[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const staged = pending.filter((c) => !!c.stageKey);
  if (staged.length === 0 || isTerminalSessionStatus(session.status)) {
    return out;
  }
  let stages: unknown[] = Array.isArray(session.stages) ? session.stages : [];
  if (stages.length === 0) {
    const { loadSessionProcess } =
      await import("@synap/jobs/utils/session-process.js");
    stages =
      (
        await loadSessionProcess({
          sessionId: session.id,
          playbookId: session.playbookId,
        })
      )?.stages ?? [];
  }
  const keys = stages.map((s) => (s as { key?: unknown } | null)?.key);
  const at = session.currentStage ? keys.indexOf(session.currentStage) : -1;
  if (session.currentStage && at === -1) return out;
  for (const c of staged) {
    const index = keys.indexOf(c.stageKey);
    if (index === -1 || index <= at) continue;
    out.set(
      c.key,
      session.currentStage
        ? `Stage "${c.stageKey}" is not reached yet (the session is at "${session.currentStage}"): it is graded once the session enters it.`
        : `Stage "${c.stageKey}" is not reached yet (the session is in no stage): it is graded once the session enters it.`
    );
  }
  return out;
}

/**
 * The room's news about spent criteria: a POD notice (role system), never an
 * ask. Never throws: the grades are recorded; a failed post only loses the news.
 */
async function postExhaustedNews(
  channelId: string,
  userId: string,
  criteria: ReadonlyArray<{
    criterion: SessionCriterion;
    by: "attempts" | "clipped";
  }>
): Promise<void> {
  try {
    // Loaded on use: the messaging door pulls the room-question graph, which
    // this module must not drag into every importer at init.
    const { postChannelMessage } =
      await import("../../messaging/post-message.js");
    await postChannelMessage({
      channelId,
      content: criteria
        .map((e) => criterionExhaustedNews(e.criterion, e.by))
        .join("\n"),
      userId,
      role: "system",
    });
  } catch (err) {
    logger.warn(
      { channelId, err: err instanceof Error ? err.message : String(err) },
      "could not post the spent-criterion news to the session room"
    );
  }
}

/**
 * The OWNER's verdict on one criterion — THE grade door, whichever surface it
 * came through: the scorecard (tRPC `focusSessions.grade`) or the answer to a
 * criterion slot's pass/fail ask (`answerSessionSlot`). A human row, final
 * over every evidence / capability / judge row; it discharges the criterion's
 * grade slot (`recordSessionEvaluation`) and resumes a check-gated pause
 * it clears. One function so the two entrances cannot grade two ways.
 */
export async function gradeCriterionAsOwner(params: {
  sessionId: string;
  userId: string;
  criterionKey: string;
  verdict: EvaluationVerdict;
  rationale?: string | null;
}): Promise<{
  out: Awaited<ReturnType<typeof recordSessionEvaluation>>;
  resumed: boolean;
}> {
  const out = await recordSessionEvaluation({
    sessionId: params.sessionId,
    userId: params.userId,
    criterionKey: params.criterionKey,
    verdict: params.verdict,
    evaluatorKind: "human",
    rationale: params.rationale ?? null,
  });
  if (out.status !== "recorded") return { out, resumed: false };
  await releaseHeldGrade(params.sessionId, params.criterionKey);
  const resumed = await resumeCheckGateIfMet({
    sessionId: params.sessionId,
    userId: params.userId,
  });
  // A pass may complete the stage's work: the step moves on by itself (W6).
  if (!resumed && params.verdict === "pass") {
    const { advanceOnGrade } = await import("../advance-if-stage-met.js");
    await advanceOnGrade({
      sessionId: params.sessionId,
      criterionKeys: [params.criterionKey],
    });
  }
  return { out, resumed };
}

/**
 * {@link gradeCriterionAsOwner} AFTER the person's act committed: their
 * answer to a criterion slot's pass/fail ask, or a task of theirs that meets
 * a criterion (`criterionMetBy`, satisfy-expected-output.ts — plan aac47c4a,
 * Q7.4). Never throws: the act stands either way, and the result says
 * whether the grade landed (`recorded` false: the criterion was removed in
 * between, or the write failed).
 */
export async function gradeCriterionAfterAct(params: {
  sessionId: string;
  userId: string;
  criterionKey: string;
  verdict: "pass" | "fail";
  rationale?: string | null;
}): Promise<{ verdict: "pass" | "fail"; recorded: boolean; resumed: boolean }> {
  try {
    const { out, resumed } = await gradeCriterionAsOwner(params);
    if (out.status !== "recorded") {
      logger.warn(
        { sessionId: params.sessionId, status: out.status },
        "criterion grade after the person's act did not land — the act stands"
      );
    }
    return {
      verdict: params.verdict,
      recorded: out.status === "recorded",
      resumed,
    };
  } catch (err) {
    logger.warn(
      { err, sessionId: params.sessionId },
      "criterion grade after the person's act threw — the act stands"
    );
    return { verdict: params.verdict, recorded: false, resumed: false };
  }
}

/**
 * Is the session's CURRENT hold the check gate's own (`check:<stageKey>`,
 * the hold `applyCheckGate` records)? `metadata.checkGate` outlives the hold
 * it explains (an `onFail` return keeps it, a person's resume leaves it), so
 * only the hold says the gate is what holds the session now: a session a
 * person paused, or a run that stopped to wait on them, is never released
 * by its outcomes.
 */
export async function heldByCheckGate(
  sessionId: string,
  stageKey: string
): Promise<boolean> {
  const [hold] = await listHolds(db, {
    subjects: [{ subjectType: "focus_session", subjectId: sessionId }],
  });
  return hold?.hold.ref === `check:${stageKey}`;
}

/**
 * The RESUME half of a `check` stage gate (services/playbooks/stage-gate.ts):
 * a session paused by a check gate (or gone stale in that pause: it keeps the
 * gate's hold, and is what the owner opens from the notice) goes back to
 * `active` once every required
 * outcome of the stage it left is met (`checkGateFailing`). Called after every
 * evaluation and every human grade, and by the step rule when an outcome
 * settles (W6) — re-running the check IS the resume, no proposal involved.
 * Guarded on `paused` / `stale` AND the gate's own hold being the current one
 * ({@link heldByCheckGate}), so a session paused for another reason is never
 * resumed by it, even with a stale `checkGate` record. Resuming writes the judged
 * stage's `onApproved`, then the gated stage's `subjectStatus` (the pass the
 * advance door was waiting for).
 */
export async function resumeCheckGateIfMet(params: {
  sessionId: string;
  userId: string;
  summary?: SessionEvaluationSummary;
}): Promise<boolean> {
  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, params.sessionId),
      eq(focusSessions.userId, params.userId)
    ),
  });
  const gate = (session?.metadata as Record<string, unknown> | null)?.[
    CHECK_GATE_METADATA_KEY
  ] as { fromStage?: unknown; stageKey?: unknown } | undefined;
  if (
    !session ||
    sessionStatusCategory(session.status) !== "paused" ||
    typeof gate?.fromStage !== "string" ||
    typeof gate.stageKey !== "string" ||
    !(await heldByCheckGate(session.id, gate.stageKey))
  ) {
    return false;
  }
  const summary =
    params.summary ??
    summarizeEvaluations(
      session.criteria,
      await listSessionEvaluations({
        sessionId: session.id,
        userId: params.userId,
      })
    );
  const proc = await loadSessionProcess({
    sessionId: session.id,
    playbookId: session.playbookId,
  });
  const failing = checkGateFailing(
    {
      stages: proc?.stages ?? [],
      expectedOutputs: session.expectedOutputs,
      criteria: summary.criteria,
      evaluations: summary.evaluations,
    },
    gate.fromStage
  );
  if (failing.length > 0) return false;
  // The gate PASSED: the stage it judged (`fromStage`) reached its
  // `onApproved`, then the gated stage's `subjectStatus` is written now — the
  // advance door held both while the check failed (decision D2). Only while
  // the run still stands on that stage. BEFORE the release: a fault leaves the
  // gate held, so the next evaluation or the rule's retry does both; a write
  // the status door refuses never holds the run.
  const onGatedStage = session.currentStage === gate.stageKey;
  if (onGatedStage) {
    const { writeGatePassStatuses } =
      await import("../stage-subject-status.js");
    await writeGatePassStatuses({
      session,
      gatedStage: gate.stageKey,
      fromStage: gate.fromStage,
      userId: params.userId,
      rethrowFault: true,
    });
  }
  // The check gate's own release: the system's move.
  const { rows: resumed } = await setSessionStatus(db, {
    sessionId: session.id,
    from: sessionStatusesIn(["paused"]),
    to: "active",
    actor: { kind: "system", userId: params.userId },
    reason: "Its check gate now passes.",
    set: {
      updatedAt: new Date(),
      metadata: drizzleSql`COALESCE(${focusSessions.metadata}, '{}'::jsonb) - ${CHECK_GATE_METADATA_KEY}`,
    },
  });
  if (resumed.length === 0) return false;
  if (session.status === "stale") {
    const { reviveStaleRuns } = await import("../revive-stale-session.js");
    await reviveStaleRuns(session.id);
  }
  if (onGatedStage) {
    // The gate passed: the stage now RUNS (`enterStage`, never throws).
    const { enterStage } = await import("../../playbooks/stage-runner.js");
    await enterStage({
      sessionId: session.id,
      stageKey: gate.stageKey,
      cause: { kind: "gate_passed" },
    });
  }
  return true;
}
