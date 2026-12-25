/**
 * Playbook STAGE GATES — pausing a run at a stage boundary for a human.
 *
 * ── What this is ────────────────────────────────────────────────────────────
 * A playbook stage may declare `gate: { kind: "human" }`. When a run advances
 * INTO that stage, the session is set to `paused` and a proposal is filed. The
 * stage STANDS — `currentStage` is already the gated stage, the run really is
 * there — it is simply not running until a person answers. On approval the
 * executor flips the session back to `active`.
 *
 * ── Why a pause, not a veto ─────────────────────────────────────────────────
 * The gate does not block the stage write. Blocking would mean the advance had
 * to be replayed on approval, and the advance is not a pure value: the same
 * update call can carry a goal change, a progress number and an outputs
 * mutation. Re-running it later, against a row that has since moved, is how a
 * "resume" quietly reapplies stale data. Pausing after the fact keeps the write
 * exactly once and makes the approval a one-field state change.
 *
 * Rejecting the gate therefore leaves the session PAUSED, not rewound. There is
 * no honest rewind: nothing records what the previous stage's state was.
 *
 * ── The load-bearing rule: APPROVAL RESUMES, IT NEVER RUNS ──────────────────
 * Same rule as the dev-loop gates (`services/proposals/dev-approval.ts`): the
 * executor stamps the session and stops. It does not invoke the stage's grants,
 * does not dispatch the stage's tasks, does not call an agent. The agent
 * watching the session sees `active` and acts under its own credentials.
 */

import { z } from "zod";
import {
  db,
  entities,
  focusSessions,
  playbooks,
  playbookRuns,
  sessionEvaluations,
  eq,
  and,
  desc,
  inArray,
  drizzleSql,
  liveRunStatusWhere,
  setSessionStatus,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { HOLD_AI_MOVES, type Hold } from "@synap-core/types/lifecycle";
import {
  aiWaitOf,
  describeAiFailure,
  type AiFailureClass,
} from "../../utils/ai-failure.js";
import { buildObjectActionTitle } from "@synap-core/types/vocabulary";
import {
  readCriteria,
  resolveStageGate,
  stageGateProposalType,
  type PlaybookStage,
  type PlaybookStageGate,
} from "@synap/playbooks";
import {
  projectSessionOutcomes,
  unmetRequiredOutcomes,
  type OutcomeCriterionLike,
} from "@synap-core/types/units";
import {
  CHECK_GATE_METADATA_KEY,
  CHECK_GATE_UNEVALUATED,
} from "@synap-core/types/focus-sessions";
import { loadSessionProcess } from "@synap/jobs/utils/session-process.js";
import { createEventBackedProposal } from "../../utils/event-backed-proposal.js";
import {
  owedOutputHint,
  readStageOutcomes,
  type StageOutcomesInput,
} from "../focus-sessions/stage-outputs-approved.js";
import type { StageReopens } from "../focus-sessions/stage-subject-status.js";
import { trackRepository } from "../tracks/track-repo.js";

const logger = createLogger({ module: "stage-gate" });

/** A stage gate's proposal targets the SESSION — see dev-approval's target type. */
export const STAGE_GATE_TARGET_TYPE = "focus_session";
/** A TRACK's stage gate (0272) targets the track — executor `track/playbook.stage_gate`. */
export const TRACK_STAGE_GATE_TARGET_TYPE = "track";

/** What an answer reopens (`StageReopens`), as the request stores it. */
const StageReopensSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  label: z.string().min(1),
});

/**
 * The proposal `data` payload. Validated at the door for the same reason the
 * dev approvals are: the generic proposal door takes `Record<string, unknown>`
 * and checks nothing, so a producer that misspells `stageKey` files a gate whose
 * review body renders empty and whose executor resumes a session it cannot name.
 */
export const StageGatePayloadSchema = z
  .object({
    /**
     * The gated SUBJECT — exactly one of these two. A session gate names its
     * session (every gate filed before tracks existed); a track gate (0272) names
     * its track. The refine below makes "neither" and "both" a validation error
     * rather than a proposal whose executor resumes nothing.
     */
    sessionId: z.string().uuid().optional(),
    trackId: z.string().uuid().optional(),
    stageKey: z.string().min(1).max(120),
    stageName: z.string().min(1).max(200),
    /** The stage's own goal, when it declares one — what the reviewer is signing off. */
    stageGoal: z.string().max(5000).optional(),
    playbookId: z.string().uuid().optional(),
    /** The `playbook_runs` row this session is executing, when there is one. */
    playbookRunId: z.string().uuid().optional(),
    fromStage: z.string().max(120).nullable().optional(),
    /**
     * The gate's display name: the stage and, for a session about a thing,
     * that thing ("Send proposal for EU data residency deal"). The key a
     * session proposal names itself by (`extractProposalName`), withheld from
     * a viewer who may not read the session (`session-content-redaction.ts`).
     */
    targetName: z.string().min(1).max(600).optional(),
    /** A yes takes the finished subject to this open status. */
    reopens: StageReopensSchema.optional(),
    /** A no sends the run back to a step that does (the stage's `onFail`). */
    refusalReopens: StageReopensSchema.optional(),
  })
  .refine((p) => !!p.sessionId !== !!p.trackId, {
    message: "A stage gate names exactly one subject: sessionId or trackId",
  });
export type StageGatePayload = z.infer<typeof StageGatePayloadSchema>;

/**
 * One-line human summary — what the push notification and the feed row say —
 * through the title door: "Approve stage: Send proposal for EU deal".
 */
export function summarizeStageGate(payload: StageGatePayload): string {
  return buildObjectActionTitle({
    action: "stage_gate",
    objectName: payload.targetName ?? payload.stageName,
  });
}

/** The gate's name: the stage, and the thing the run is about when it has one. */
export function stageGateName(
  stageName: string,
  thingName: string | null | undefined
): string {
  const thing = thingName?.trim();
  return thing ? `${stageName} for ${thing}` : stageName;
}

/**
 * Find a stage by key in a stage list read out of jsonb.
 *
 * Takes `unknown[]` because both sources (a playbook row's `stages` and a run's
 * frozen `definitionSnapshot.stages`) are untyped bags.
 */
export function findStage(
  stages: unknown,
  stageKey: string
): PlaybookStage | undefined {
  if (!Array.isArray(stages)) return undefined;
  return stages.find(
    (s) =>
      s && typeof s === "object" && (s as { key?: unknown }).key === stageKey
  ) as PlaybookStage | undefined;
}

export interface StageGateLookup {
  stage: PlaybookStage;
  gate: PlaybookStageGate;
}

/**
 * Does advancing into `stageKey` hit a human gate? Returns the stage and its
 * resolved gate, or null when the stage is ungated, unknown, or the session is
 * not running a playbook at all.
 *
 * Source precedence: the RUN's frozen `definitionSnapshot` first, the playbook
 * row second. A run executes the definition it started with — reading the live
 * playbook would let an edit made mid-run add or remove a gate under a run that
 * never agreed to it.
 */
export async function resolveStageGateForSession(params: {
  sessionId: string;
  playbookId: string | null | undefined;
  stageKey: string;
}): Promise<(StageGateLookup & { playbookRunId?: string }) | null> {
  const { sessionId, playbookId, stageKey } = params;

  const [run] = await db
    .select({
      id: playbookRuns.id,
      definitionSnapshot: playbookRuns.definitionSnapshot,
    })
    .from(playbookRuns)
    .where(
      and(
        eq(playbookRuns.sessionId, sessionId),
        // LIVE (running | waiting_on_you): a parked run's frozen definition
        // still governs its stages.
        liveRunStatusWhere(playbookRuns.status)
      )
    )
    .orderBy(desc(playbookRuns.startedAt))
    .limit(1);

  const snapshotStages = (
    run?.definitionSnapshot as { stages?: unknown } | null
  )?.stages;
  let stage = findStage(snapshotStages, stageKey);

  if (!stage && playbookId) {
    const [row] = await db
      .select({ stages: playbooks.stages })
      .from(playbooks)
      .where(eq(playbooks.id, playbookId))
      .limit(1);
    stage = findStage(row?.stages, stageKey);
  }
  if (!stage) return null;

  const gate = resolveStageGate(stage);
  if (!gate) return null;

  return { stage, gate, ...(run?.id ? { playbookRunId: run.id } : {}) };
}

// ─────────────────────────────────────────────────────────────────────────────
// THE CORE — one gate evaluation, whatever advanced.
//
// A stage can be advanced on a SESSION (`advanceSessionStage`) or on a TRACK
// (`advanceTrackStage`, services/tracks). The gate rules — resolve the stage,
// read its gate, a human gate pauses + files, a check gate evaluates the stage
// being LEFT and pauses only on a miss, unmeasured is never passed — live ONCE,
// in `applyStageGate`. What differs per subject is only WHERE the stage
// definition comes from, WHICH row pauses, HOW the left stage is measured and
// WHAT the proposal targets. That is the `StageGateSubject` adapter, and it is
// all an adapter may decide.
// ─────────────────────────────────────────────────────────────────────────────

/** What differs between gating a session and gating a track. Nothing else may. */
export interface StageGateSubject {
  kind: "session" | "track";
  id: string;
  /** Resolve the stage entered, from the definition this subject is judged by. */
  resolveStage(
    stageKey: string
  ): Promise<{ stage: PlaybookStage; playbookRunId?: string } | null>;
  /**
   * Flip the subject `active → paused`, guarded on `active` in the WHERE clause
   * so a subject a human already paused (or that closed mid-advance) is never
   * dragged back. `metadataPatch` is merged into the row's metadata. Returns
   * whether a row actually flipped — what the UPDATE returned, never "reached
   * this line". `hold` is what the pause waits on (status-flow W4): a human
   * gate waits on a decision, a check gate on the check itself.
   */
  pause(hold: Hold, metadataPatch?: Record<string, unknown>): Promise<boolean>;
  /**
   * A check gate: the keys of the LEFT stage's required criteria that do not
   * pass, plus — when the subject can say more than a key list — a readable
   * `reason`. An evaluation that could not run answers
   * `[CHECK_GATE_UNEVALUATED]` — unmeasured is not passed.
   */
  checkFailing(fromStage: string): Promise<CheckMeasure>;
  /**
   * The name of the thing the subject works on, when it has one (a session's
   * subject entity): the human gate's title names it. Null when there is
   * none.
   */
  thingName?(): Promise<string | null>;
  /**
   * Would entering this stage take the thing out of a finished status? The
   * human gate's request says so, for its yes and for its no.
   */
  reopens?(stage: string): Promise<StageReopens | null>;
  /** Where the human-gate proposal points. */
  proposal: {
    targetType: string;
    workspaceId: string | null;
    projectId: string | null;
    channelId: string | null;
    /** The session the proposal is filed under, when the subject is one. */
    sessionId: string | null;
    playbookId: string | null;
  };
}

/** What a check measured: failing keys (empty = passed) and, optionally, why. */
export interface CheckMeasure {
  failing: string[];
  reason?: string;
  /**
   * Every miss is a criterion the AI judge could not grade (the call failed):
   * nothing was judged, so the gate HOLDS and never sends the run back to its
   * `onFail` stage. The owner's grade, or a later evaluation, resumes it.
   */
  notJudged?: boolean;
  /**
   * With `notJudged`: what kept the judge from running, read through the one
   * classification (`aiWaitOf` over each failure's wire code).
   *   - `payer`: every failure is an AI availability state a payer ends
   *     (credits, plan, payment). The pod's pull sees it end, so the hold
   *     waits on `ai:available`.
   *   - `service`: every failure is an availability state, at least one the
   *     AI service's own (budget, provider, service). The pull cannot see it
   *     end, so the hold retries on a date.
   *   - absent: another fault. The hold retries on a date too (and the
   *     owner may grade it meanwhile, founder decision 8).
   * Either way the gate is graded again when its hold comes due
   * (`ai-held-gate.ts`).
   */
  judgeOut?: "payer" | "service";
}

/**
 * How long a check gate whose judge could not run waits before it is graded
 * again, when nothing the pod sees can wake it sooner: the hourly hold sweep
 * runs it.
 */
export const JUDGE_RETRY_AFTER_MS = 60 * 60_000;

export interface StageGateAdvance {
  /** Owner of the subject — the human who reviews. */
  userId: string;
  /** Set when an AGENT key drove the advance, so provenance sees it. */
  agentUserId?: string | null;
  toStage: string;
  fromStage?: string | null;
}

export interface OpenStageGateResult {
  proposalId: string;
  proposalType: string;
  stageKey: string;
  /** True when the subject row was actually flipped to `paused` by this call. */
  paused: boolean;
}

export interface CheckGateResult {
  kind: "check";
  stageKey: string;
  /** True when every required criterion of the stage being left passes. */
  passed: boolean;
  /** Keys of the left stage's required criteria that do not pass (yet). */
  failing: string[];
  /** True only when the subject row was actually flipped to `paused`. */
  paused: boolean;
  /** Why it held, in words — when the subject can say (a track does). */
  reason?: string;
  /** It held only because the AI judge could not run ({@link CheckMeasure}). */
  notJudged?: boolean;
}

export type StageGateOutcome =
  ({ kind: "human" } & OpenStageGateResult) | CheckGateResult | null;

/**
 * Pause the subject and file the gate proposal. Call this AFTER the stage write
 * has landed — the stage stands and the pause describes it. HUMAN gates only.
 */
async function openStageGate(
  subject: StageGateSubject,
  input: StageGateAdvance,
  stage: PlaybookStage,
  gate: PlaybookStageGate,
  playbookRunId: string | null
): Promise<OpenStageGateResult> {
  const proposalType = stageGateProposalType(gate);
  // What each answer reopens. Unreadable ⇒ not said, and then not done: the
  // answer covers only what the request shows.
  const reopensBy = async (key: string | null | undefined) => {
    if (!key || !subject.reopens) return null;
    try {
      return await subject.reopens(key);
    } catch (err) {
      logger.warn(
        { err, subjectId: subject.id, stageKey: key },
        "could not read what the gate's answer reopens; the request says nothing"
      );
      return null;
    }
  };
  const reopens = await reopensBy(stage.key);
  const refusalReopens = await reopensBy(stage.onFail?.toStage);

  const payload = StageGatePayloadSchema.parse({
    ...(subject.kind === "session"
      ? { sessionId: subject.id }
      : { trackId: subject.id }),
    stageKey: stage.key,
    stageName: stage.name,
    ...(stage.goal ? { stageGoal: stage.goal } : {}),
    ...(subject.proposal.playbookId
      ? { playbookId: subject.proposal.playbookId }
      : {}),
    ...(playbookRunId ? { playbookRunId } : {}),
    fromStage: input.fromStage ?? null,
    // In the name too: a list row and a phone show only that.
    targetName: `${stageGateName(
      stage.name,
      subject.thingName ? await subject.thingName() : null
    )}${reopens ? ` (also reopens it: ${reopens.label})` : ""}`,
    ...(reopens ? { reopens } : {}),
    ...(refusalReopens ? { refusalReopens } : {}),
  });
  const says = [
    ...(reopens ? [`Your yes also reopens it: ${reopens.label}.`] : []),
    ...(refusalReopens ? [`A no reopens it: ${refusalReopens.label}.`] : []),
  ].join(" ");

  const paused = await subject.pause({
    on: "decision",
    ref: `stage:${stage.key}`,
    reason: `The "${stage.name}" stage gate waits for a person's approval.`,
  });
  const summary = summarizeStageGate(payload);

  const { proposal } = await createEventBackedProposal({
    userId: input.userId,
    workspaceId: subject.proposal.workspaceId,
    projectId: subject.proposal.projectId,
    targetType: subject.proposal.targetType,
    // The SUBJECT is the target: it is what pauses, what the executor stamps,
    // and what a reviewer opens from the proposal.
    targetId: subject.id,
    proposalType,
    action: "stage_gate",
    source: "intelligence",
    summary,
    agentUserId: input.agentUserId ?? null,
    createdBy: input.agentUserId ?? input.userId,
    threadId: subject.proposal.channelId,
    sessionId: subject.proposal.sessionId,
    data: {
      ...payload,
      // What `derivePresentation` branches on in the clients — without it a
      // `focus_session` target with no `goal` renders a blank session card.
      changeType: "stage_gate",
      ...(says ? { reasoning: says } : {}),
      source: "agent",
      sourceId: input.agentUserId ?? input.userId,
      summary,
    },
  });

  return {
    proposalId: proposal.id,
    proposalType,
    stageKey: stage.key,
    paused,
  };
}

/**
 * A `check` gate: evaluate the criteria of the stage being LEFT; all required
 * passing ⇒ the subject continues; otherwise PAUSE (same guard as the human
 * gate) and record `metadata.checkGate = { stageKey, fromStage, failing }` so
 * the failing criteria are visible. No proposal: the resume is re-running the
 * evaluation (or a human grade).
 *
 * A stage entered with no stage behind it has nothing to check and passes.
 */
async function applyCheckGate(
  subject: StageGateSubject,
  stageKey: string,
  fromStage: string | null
): Promise<CheckGateResult> {
  if (!fromStage) {
    return {
      kind: "check",
      stageKey,
      passed: true,
      failing: [],
      paused: false,
    };
  }
  const measure = await subject.checkFailing(fromStage);
  const { failing, reason, notJudged } = measure;
  if (failing.length === 0) {
    return { kind: "check", stageKey, passed: true, failing, paused: false };
  }
  const { hold, metadataPatch } = checkGatePause(stageKey, fromStage, measure);
  const paused = await subject.pause(hold, metadataPatch);
  return {
    kind: "check",
    stageKey,
    passed: false,
    failing,
    paused,
    ...(reason ? { reason } : {}),
    ...(notJudged ? { notJudged } : {}),
  };
}

/**
 * The hold a check gate that did not pass records, and its `checkGate`
 * record: waiting on the check itself (`check:<stage>`, the ref
 * `heldByCheckGate` recognises). When the judge could not run, the hold also
 * says when to grade again (`CheckMeasure.judgeOut`): when AI is back for a
 * payer state (`until: ai:available`), else on a date
 * (`JUDGE_RETRY_AFTER_MS`). A real fail has no `until`: its next move is the
 * stage's `onFail` or the owner's.
 */
export function checkGatePause(
  stageKey: string,
  fromStage: string,
  measure: CheckMeasure,
  now: Date = new Date()
): { hold: Hold; metadataPatch: Record<string, unknown> } {
  const { failing, reason } = measure;
  const judgeOut = measure.notJudged === true ? measure.judgeOut : undefined;
  const until =
    measure.notJudged !== true
      ? null
      : judgeOut === "payer"
        ? { moves: HOLD_AI_MOVES }
        : {
            date: new Date(now.getTime() + JUDGE_RETRY_AFTER_MS).toISOString(),
          };
  return {
    hold: {
      on: judgeOut ? "external" : "thing",
      ref: `check:${stageKey}`,
      reason:
        reason ??
        `The check of "${fromStage}" did not pass: ${failing.join(", ")}.`,
      ...(until ? { until } : {}),
    },
    metadataPatch: {
      [CHECK_GATE_METADATA_KEY]: {
        stageKey,
        fromStage,
        failing,
        ...(reason ? { reason } : {}),
      },
    },
  };
}

/**
 * THE ONE gate evaluation. Resolve the stage just entered and, if it declares a
 * gate, apply it: a human gate pauses + files a proposal, a check gate
 * evaluates and pauses only on a miss. Returns null when the stage is ungated
 * or unknown — the overwhelmingly common case.
 */
export async function applyStageGate(
  subject: StageGateSubject,
  advance: StageGateAdvance
): Promise<StageGateOutcome> {
  const found = await subject.resolveStage(advance.toStage);
  if (!found) return null;
  const gate = resolveStageGate(found.stage);
  if (!gate) return null;

  if (gate.kind === "check") {
    return applyCheckGate(subject, advance.toStage, advance.fromStage ?? null);
  }
  // A stage that waits for a NAMED proposal (`dev.plan_approval`, …) does not
  // hold here: the agent files that proposal, and its approval advances the
  // stage (`stageAfterDevGate`). Pausing + filing a stage gate as well would
  // ask the person twice for one decision.
  if (gate.kind === "awaits") return null;
  const opened = await openStageGate(
    subject,
    advance,
    found.stage,
    gate,
    found.playbookRunId ?? null
  );
  return { kind: "human", ...opened };
}

/**
 * Pure: what holds the stage LEFT — its required outcomes not met
 * (`readStageOutcomes`, the one reading of a stage's work; the goal gate's
 * {@link measureTrackStage} reads the same projection). A stage with no
 * outcome holds nothing.
 */
export function checkGateFailing(
  input: StageOutcomesInput & { stages: unknown },
  fromStage: string
): string[] {
  return checkGateHold(input, fromStage).failing;
}

/**
 * {@link checkGateFailing}, with the hold's `reason` when the stage left owes
 * an OUTPUT: the gate's pause carries it (`metadata.checkGate.reason`, the
 * hold), and the session's nudge repeats it, so the agent reads which slot to
 * deliver and how (`owedOutputHint`). Pure.
 */
export function checkGateHold(
  input: StageOutcomesInput & { stages: unknown },
  fromStage: string,
  notJudged?: ReadonlyMap<string, string>
): CheckMeasure {
  const stage = readStageOutcomes(input.stages, fromStage, input);
  // The judge could not run on criteria this check needed. When those are
  // the ONLY misses, the work was never graded: the gate holds with the
  // failure in words and the owner's way out, and is not a failed check.
  if (notJudged && notJudged.size > 0 && stage.unmet.length > 0) {
    // An unmet outcome is unjudged when every criterion still open on it is
    // one the judge could not grade: a real verdict among them, or a declared
    // output nothing judges, is a miss and keeps today's path (`onFail`).
    const unjudged = (key: string): string[] | null => {
      const outcome = stage.outcomes.find((o) => o.key === key);
      if (!outcome) return null;
      const open =
        outcome.source === "criterion"
          ? [outcome.key]
          : (outcome.criteria ?? []).filter((c) => !c.met).map((c) => c.key);
      return open.length > 0 && open.every((k) => notJudged.has(k))
        ? open
        : null;
    };
    const blocked = stage.unmet.map(unjudged);
    if (blocked.every((keys): keys is string[] => keys !== null)) {
      const criteria = [...new Set(blocked.flat())];
      const why = [...new Set(criteria.flatMap((k) => notJudged.get(k) ?? []))];
      return {
        failing: stage.unmet,
        notJudged: true,
        reason: [
          ...why,
          `The check of "${fromStage}" holds here instead of failing: the owner can grade ${criteria.map((k) => `"${k}"`).join(", ")} by hand to move on.`,
          ...stage.unmetOutputs.map(owedOutputHint),
        ].join(" "),
      };
    }
  }
  if (stage.unmetOutputs.length === 0) return { failing: stage.unmet };
  return {
    failing: stage.unmet,
    reason: [
      `The check of "${fromStage}" did not pass: ${stage.unmet.join(", ")}.`,
      ...stage.unmetOutputs.map(owedOutputHint),
    ].join(" "),
  };
}

// The gate's two stored literals live in `@synap-core/types/focus-sessions`,
// because their readers are UIs (a pause whose cause is unrendered reads as an
// ordinary pause). Re-exported here so this service stays the one place a
// reader of the GATE looks.
export {
  CHECK_GATE_METADATA_KEY,
  CHECK_GATE_UNEVALUATED,
} from "@synap-core/types/focus-sessions";

// ── SESSION adapter ─────────────────────────────────────────────────────────

export interface SessionStageGateParams {
  sessionId: string;
  userId: string;
  agentUserId?: string | null;
  workspaceId?: string | null;
  projectId?: string | null;
  channelId?: string | null;
  playbookId?: string | null;
  /** The thing the session is about, when it has one: the gate names it. */
  subjectEntityId?: string | null;
  toStage: string;
  fromStage?: string | null;
}

/**
 * A session as a gate subject. Stage source: the RUN's frozen snapshot, then
 * the live playbook (`resolveStageGateForSession`). Check measurement: the
 * session's own criteria, re-evaluated (`evaluateSession`).
 */
export function sessionGateSubject(
  params: SessionStageGateParams
): StageGateSubject {
  return {
    kind: "session",
    id: params.sessionId,
    async resolveStage(stageKey) {
      const found = await resolveStageGateForSession({
        sessionId: params.sessionId,
        playbookId: params.playbookId,
        stageKey,
      });
      return found
        ? {
            stage: found.stage,
            ...(found.playbookRunId
              ? { playbookRunId: found.playbookRunId }
              : {}),
          }
        : null;
    },
    async pause(hold, metadataPatch) {
      return pauseSessionAtGate(db, params, hold, metadataPatch);
    },
    async thingName() {
      if (!params.subjectEntityId) return null;
      const [row] = await db
        .select({ title: entities.title })
        .from(entities)
        .where(eq(entities.id, params.subjectEntityId))
        .limit(1);
      return row?.title ?? null;
    },
    async reopens(stage) {
      if (!params.subjectEntityId) return null;
      const { stageReopensSubject } =
        await import("../focus-sessions/stage-subject-status.js");
      return stageReopensSubject({
        session: {
          id: params.sessionId,
          playbookId: params.playbookId ?? null,
          subjectEntityId: params.subjectEntityId,
          workspaceId: params.workspaceId ?? null,
        },
        stage,
      });
    },
    async checkFailing(fromStage) {
      const { evaluateSession } =
        await import("../focus-sessions/evaluations/evaluate.js");
      const result = await evaluateSession({
        sessionId: params.sessionId,
        userId: params.userId,
        agentUserId: params.agentUserId ?? null,
        stageKey: fromStage,
        asGateCheck: true,
      });
      // An evaluation that did not RUN is not a clean gate. `evaluateSession`
      // answers `not_found` when the session cannot be loaded for this caller
      // (a race with a close, the wrong userId) — reading that as "nothing
      // failing" would advance the run ungated on the one path the gate exists
      // to hold. Unmeasured is not passed.
      if (result.status !== "evaluated") {
        return { failing: [CHECK_GATE_UNEVALUATED] };
      }
      const [row] = await db
        .select({ expectedOutputs: focusSessions.expectedOutputs })
        .from(focusSessions)
        .where(eq(focusSessions.id, params.sessionId))
        .limit(1);
      const proc = await loadSessionProcess({
        sessionId: params.sessionId,
        playbookId: params.playbookId ?? null,
      });
      // The judge criteria this evaluation could not grade because the AI
      // call failed, with that failure in words (`evaluate.ts`).
      const couldNotRun = result.results.flatMap((r) =>
        r.status === "skipped" && r.failureClass && r.reason
          ? [{ key: r.key, reason: r.reason, failureClass: r.failureClass }]
          : []
      );
      const notJudged = new Map(couldNotRun.map((r) => [r.key, r.reason]));
      const measure = checkGateHold(
        {
          stages: proc?.stages ?? [],
          expectedOutputs: row?.expectedOutputs ?? [],
          criteria: result.criteria,
          evaluations: result.evaluations,
        },
        fromStage,
        notJudged
      );
      const judgeOut = measure.notJudged
        ? judgeOutOf(couldNotRun.map((r) => r.failureClass))
        : undefined;
      return judgeOut ? { ...measure, judgeOut } : measure;
    },
    proposal: {
      targetType: STAGE_GATE_TARGET_TYPE,
      workspaceId: params.workspaceId ?? null,
      projectId: params.projectId ?? null,
      channelId: params.channelId ?? null,
      sessionId: params.sessionId,
      playbookId: params.playbookId ?? null,
    },
  };
}

/**
 * A session's gate pause: the system's move, guarded `active → paused`, with
 * the gate's record merged into the session's metadata. On `executor` so a
 * re-grade replaces a hold in one transaction (`ai-held-gate.ts`).
 */
export async function pauseSessionAtGate(
  executor: Parameters<typeof setSessionStatus>[0],
  params: { sessionId: string; userId: string },
  hold: Hold,
  metadataPatch?: Record<string, unknown>
): Promise<boolean> {
  const { rows } = await setSessionStatus(executor, {
    sessionId: params.sessionId,
    from: "active",
    to: "paused",
    actor: { kind: "system", userId: params.userId },
    reason: "Its stage gate is holding it.",
    hold,
    set: {
      updatedAt: new Date(),
      ...(metadataPatch
        ? {
            metadata: drizzleSql`COALESCE(${focusSessions.metadata}, '{}'::jsonb) || ${JSON.stringify(metadataPatch)}::jsonb`,
          }
        : {}),
    },
  });
  return rows.length > 0;
}

/**
 * Who ends what kept the judge from running ({@link CheckMeasure.judgeOut}):
 * each failure class's wire code, through THE payer or service split
 * (`aiWaitOf`, shared with a run whose AI turn was refused). `undefined` = at
 * least one failure is not an availability state.
 */
function judgeOutOf(
  failureClasses: readonly AiFailureClass[]
): "payer" | "service" | undefined {
  return aiWaitOf(failureClasses.map((c) => describeAiFailure(c).code));
}

/**
 * THE ONE CALL a SESSION stage-advance door makes — the session adapter over
 * {@link applyStageGate}. Kept under its historical name because the four
 * session doors and the jobs IoC slot call it.
 */
export async function applyStageGateOnAdvance(
  params: SessionStageGateParams
): Promise<StageGateOutcome> {
  return applyStageGate(sessionGateSubject(params), params);
}

// ── TRACK adapter ───────────────────────────────────────────────────────────

export interface TrackStageGateParams {
  trackId: string;
  /** Who advanced — attribution on the pause's `track.update.completed`. */
  userId: string;
  projectId: string;
  /** The track's project's workspace — the proposal's workspace. */
  workspaceId: string | null;
  playbookId: string | null;
  /** `project_tracks.definition_snapshot.stages` — the pinned definition. */
  snapshotStages: unknown;
}

/**
 * A track as a gate subject.
 *
 * Stage source: ONLY the track's pinned `definition_snapshot.stages` — never
 * the live playbook. A track executes the method version it was started with,
 * exactly as a run executes its snapshot; a method edit reaches a track only
 * through an explicit method update.
 *
 * Check measurement (M6, founder decision 2026-09-25): a track has no
 * criteria of its own — its sessions do. The gate measures the SESSIONS FILED
 * AT THE STAGE BEING LEFT (`focus_sessions.track_stage`, 0274):
 * {@link measureTrackStage}. Anything it cannot measure HOLDS, fail-closed.
 * Resuming is an explicit `setTrackStatus(active)`.
 */
export function trackGateSubject(
  params: TrackStageGateParams
): StageGateSubject {
  return {
    kind: "track",
    id: params.trackId,
    async resolveStage(stageKey) {
      const stage = findStage(params.snapshotStages, stageKey);
      return stage ? { stage } : null;
    },
    async pause(hold, metadataPatch) {
      // Through the repository (guarded `active → paused` in its WHERE), so the
      // pause emits `track.update.completed` like every other track write, and
      // owes the goal's transition — the gate's own move, the system's.
      const flipped = await (
        await trackRepository()
      ).transitionStatus(
        params.trackId,
        {
          from: "active",
          to: "paused",
          metadataPatch,
          actor: { kind: "system", userId: params.userId },
          hold,
        },
        params.userId
      );
      return flipped !== null;
    },
    async checkFailing(fromStage) {
      return measureTrackStage(params.trackId, fromStage);
    },
    proposal: {
      targetType: TRACK_STAGE_GATE_TARGET_TYPE,
      workspaceId: params.workspaceId,
      projectId: params.projectId,
      channelId: null,
      sessionId: null,
      playbookId: params.playbookId,
    },
  };
}

/**
 * The track check gate's measurement (M6, switched to OUTCOMES 2026-10-05).
 * PASSES iff at least one session filed at `stageKey` is `closed` AND every
 * closed session there has met each of its REQUIRED OUTCOMES — read through
 * the ONE projection every surface shows (`projectSessionOutcomes`,
 * `@synap-core/types/units`): a required criterion is met by a current `pass`
 * verdict (exactly the old rule: `computeSessionVerdict`'s "every required
 * criterion passes"), a declared deliverable by its slot being delivered
 * (`done`), a slot+criterion pair by either. A session with no required
 * outcome passes on being closed. Cancelled / failed sessions are not work
 * done and do not count either way.
 *
 * HOLDS otherwise, with a readable `reason`:
 *   - no closed session at the stage ⇒ `[CHECK_GATE_UNEVALUATED]` — nothing
 *     was measured, and unmeasured is not passed;
 *   - a closed session with an unmet required outcome ⇒ those outcome keys;
 *   - ANY error ⇒ `[CHECK_GATE_UNEVALUATED]` (fail-closed: a broken read must
 *     never open the gate).
 *
 * Every session filed at the stage counts, whoever owns it — the track is the
 * project's, and so is its gate. Evaluations are owner-floored per session
 * (the same floor `attachSessionVerdicts` applies). Produced items are NOT
 * joined: evidence decides which outcome an item serves, never whether it is
 * met (`met` reads the slot's own `done` stamp), so the join is not needed.
 */
export async function measureTrackStage(
  trackId: string,
  stageKey: string
): Promise<CheckMeasure> {
  try {
    // SESSION-KIND-LENS-EXEMPT: the gate measures every session filed at ONE (track, stage), not a list a consumer pages.
    const filed = await db
      .select({
        id: focusSessions.id,
        userId: focusSessions.userId,
        status: focusSessions.status,
        criteria: focusSessions.criteria,
        expectedOutputs: focusSessions.expectedOutputs,
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.trackId, trackId),
          eq(focusSessions.trackStage, stageKey)
        )
      );
    const closed = filed.filter((s) => s.status === "closed");
    if (closed.length === 0) {
      return {
        failing: [CHECK_GATE_UNEVALUATED],
        reason:
          filed.length === 0
            ? `No session was filed at stage "${stageKey}" — start and close one before moving on.`
            : `No session filed at stage "${stageKey}" is closed yet (${filed.length} open or stopped).`,
      };
    }
    const evals = await db
      .select()
      .from(sessionEvaluations)
      .where(
        inArray(
          sessionEvaluations.sessionId,
          closed.map((s) => s.id)
        )
      );
    const failing = new Set<string>();
    let notPassing = 0;
    for (const s of closed) {
      const { outcomes } = projectSessionOutcomes({
        expectedOutputs: s.expectedOutputs,
        criteria: readCriteria(s.criteria) as OutcomeCriterionLike[],
        evaluations: evals.filter(
          (e) => e.sessionId === s.id && e.userId === s.userId
        ),
        sessionTerminal: true,
      });
      const unmet = unmetRequiredOutcomes(outcomes);
      if (unmet.length === 0) continue;
      for (const key of unmet) failing.add(key);
      notPassing += 1;
    }
    if (notPassing === 0) return { failing: [] };
    // COUNT-based, never titled: the gate counts every member's sessions, but a
    // session's title/goal is owner-private, and this reason is persisted in
    // the track's `metadata.checkGate` and returned to whoever advanced.
    return {
      failing: failing.size > 0 ? [...failing] : [CHECK_GATE_UNEVALUATED],
      reason:
        notPassing === 1
          ? `1 session at stage "${stageKey}" closed without meeting its required outcomes.`
          : `${notPassing} sessions at stage "${stageKey}" closed without meeting their required outcomes.`,
    };
  } catch (err) {
    // Fail-CLOSED, and said: the hold names the failure rather than a criterion.
    logger.warn(
      { err, trackId, stageKey },
      "track check gate could not measure"
    );
    return {
      failing: [CHECK_GATE_UNEVALUATED],
      reason: `The sessions at stage "${stageKey}" could not be evaluated.`,
    };
  }
}
