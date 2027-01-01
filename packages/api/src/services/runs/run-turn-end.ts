/**
 * THE end of an IS turn on a live playbook run — what
 * `POST /api/hub/focus-sessions/:id/complete-run` does with the IS's report
 * (B8, founder-approved 2026-10-21).
 *
 * THE DEFECT. complete-run marked the run `completed` after EVERY turn. A turn
 * the IS's token budget cut short (`turn-input-budget.ts`: "I stopped here
 * because this turn reached its input budget") therefore finished the run 11 s
 * after it started: the run read `completed`, its work was not done, and the
 * 45-minute idle flag (`diagnose/stall.ts`) and the 24-hour reaper
 * (`playbook-run-reaper.ts`) never saw it, because both only look at LIVE runs.
 *
 * NOW the IS says how the turn ended (`outcome`). `completed` completes the
 * run; a run with NO stages is then done, and its session is closed at once
 * through the one close door unless something in it waits on the person
 * (`closeStagelessRunSessionAtTurnEnd`, founder 9 Nov 2026). A
 * `stopped` turn — its token budget (`turn_budget`) or its step limit
 * (`max_steps`: the agent still had tool calls to make when the SDK's
 * `maxSteps` ended the turn) — leaves the run LIVE and:
 *   1. continues on its own with a fresh turn — a pod notice in the room,
 *      dispatched through the ONE turn door `triggerAutoRespond` to the same
 *      agent type — up to {@link MAX_AUTO_CONTINUATIONS} times in a row;
 *   2. then ASKS the person, through the existing ask/slot door: a `decision`
 *      slot handed to them by an agent question in the room
 *      (`postChannelMessage kind:'question' slotLabel` → `fileRoomQuestionOnSlot`
 *      → `blockExpectedOutput`, which notifies). The run is marked
 *      `waiting_on_you`; the reaper un-parks it once the slot is answered, and
 *      the answer wakes the asking agent (`session-answer.ts`). The counter
 *      resets once the ask has LANDED, so after an answer the run again gets
 *      N continuations.
 * If neither lands, nothing will move the run again: it ends `failed`
 * (`could_not_continue`) and its session closes `failed`, instead of waiting
 * a day for the reaper.
 *
 * A turn that FAILED (`outcome: failed`: every pod read failed, the turn
 * threw, or its first call did not fit its budget) ends the run the same way,
 * with the IS's reason (`endFailedRun`). Unless the turn was REFUSED because
 * AI is not available (its `failure` envelope's code proves an availability
 * state: out of credits, the AI budget paused...): then the run WAITS, live,
 * its session held on AI until AI is back (`holdRunOnAi`, AI credits wave).
 *
 * STAGES LEFT (plan 7d71ddcc wave 0, founder decision D4, 16 Nov 2026). A
 * `completed` turn of a STAGED run that has not reached its last stage
 * (`stages-left.ts`) does not complete the run: it is a STOP
 * (`stages_left`), settled by the same stop path — continued on its own up
 * to N times, then the person is asked "Continue at <stage>?", or, with no
 * person in the loop, the run ends `failed` with a notice (`stop_reason =
 * 'stages_left'`, which the breakers count: only `budget` is exempt). Before
 * it, ONE completed turn completed the whole run however many stages were
 * left (session 12dbd086: one turn, still on `brief`, run completed, session
 * swept closed). Not a stop, and why: a session that is not active (a gate or
 * a hold waits; the run stays live), a session that already waits on the
 * person, whoever started the run (their answer wakes it), a run with no tool
 * to advance its stage (`update_run`: it could never get there), and a run
 * whose person answered NO to keeping it going (they stopped it).
 *
 * NO PERSON IN THE LOOP (founder decision E3, 2026-10-27). A run an automation
 * started (its schedule included) has nobody watching it, so step 2 never
 * happens there: once its continuations are spent it ENDS, `failed` with the
 * reason and `stop_reason = 'budget'` (so its automation's breakers skip it,
 * founder F3), a pod notice in the room says why, and its session closes
 * `failed` (never `closed`: the run did not finish its work). Asking would put "Keep
 * the run going" in a person's Needs you for a run they never started.
 * Narrowed by the founder on 4 Dec 2026 (ticket 200521) to runs with nobody
 * to wait on: a completed turn with stages left, in a session that already
 * waits on the person (a slot owed, a room question open, a gate pending),
 * is not a stop for an automation's run either. It is neither continued nor
 * ended: it sleeps until the answer wakes it (`stagesAtTurnEnd` → `waits`).
 * A `stopped` turn (budget, step limit) keeps the path above.
 *
 * WHAT IS RECORDED (`focus_sessions.metadata.runTurns`, server-owned): each
 * turn's end as the IS measured it — the budget ceiling, the input tokens
 * spent, the FIRST provider call's size by part (system prompt, tools,
 * history, message), the model that served the turn's last call, and the
 * prompt-cache tokens the provider reported (read, written). `firstTurn` keeps the run's first turn (the 11-second
 * stop's cause); `turns` the last {@link TURN_HISTORY_MAX}. Keyed by run id: a
 * later run on the same session starts from zero.
 *
 * Caller-gated: the route has already authorized the caller on the session
 * row (`resolveRowActingContext`). No new status: the run statuses are
 * `PlaybookRunStatus`, written through `applyRunCapture`.
 */

import { z } from "zod";
import {
  AI_HOLD_REF,
  and,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessionWaitsOnPersonWhere,
  focusSessions,
  liveRunStatusWhere,
  owedSlotWhere,
  playbookRuns,
  readPodAiAvailability,
  sessionHeldOnAiWhere,
  setSessionStatus,
} from "@synap/database";
import type { PlaybookRun } from "@synap/database/schema";
import { dispatchOwed, type OwedEvent } from "@synap/events";
import type { SessionBlock } from "@synap-core/types/blocked";
import type {
  ExpectedOutput,
  SlotAnswerValue,
  SlotAsk,
} from "@synap/playbooks";
import {
  activeToolsList,
  readToolsList,
  runClassOf,
  runTurnToolNames,
} from "@synap/playbooks";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import { DAY_MS } from "@synap-core/types/time";
import { isDeclinedValue } from "@synap-core/types/ask";
import { isTerminalSessionStatus } from "@synap-core/types/focus-sessions";
import type { IsFailureEnvelope } from "@synap-core/types";
import {
  HOLD_AI_MOVES,
  type Hold,
  type HoldUntil,
} from "@synap-core/types/lifecycle";
import {
  IS_FAILURE_ACTIONS,
  aiAvailabilityCopy,
  resolveAiRefusal,
} from "@synap-core/types/ai-availability";
import {
  formatAbsoluteDate,
  formatDateTime,
} from "@synap-core/types/value-format";
import type { RunToolProfile } from "@synap/intelligence-client";
import { aiWaitOf } from "../../utils/ai-failure.js";
import { JUDGE_RETRY_AFTER_MS } from "../playbooks/stage-gate.js";
import { applyRunCapture } from "./apply-run-capture.js";
import { openSessionBlock } from "../focus-sessions/session-blocks.js";
import {
  refusedRunWords,
  runRefusedPermissions,
} from "./run-access-refusals.js";
import {
  judgeTurnEffect,
  lastToolErrorSince,
  type TurnEffect,
  type TurnToolError,
} from "./turn-effect.js";
import { addTurnToCost, ledgerCost, type RunCost } from "./run-cost.js";
import { postChannelMessage } from "../messaging/post-message.js";
import { triggerAutoRespond } from "../../utils/trigger-auto-respond.js";
import {
  mergeSessionMetadata,
  RUN_TURNS_META_KEY,
} from "../focus-sessions/session-metadata.js";
import { normalizeExpectedLabel } from "../focus-sessions/expected-label.js";
import { raiseRunAsk } from "./run-ask.js";
import { settleStageEndAsk, stageAskTurnEntries } from "./stage-end-ask.js";
import {
  stagesLeft,
  stagesLeftWords,
  stoppedWhere,
  type StagesLeft,
} from "./stages-left.js";
import { startedByAutomation } from "../focus-sessions/session-kind.js";
import { closeStagelessRunSessionAtTurnEnd } from "../focus-sessions/session-lifecycle-sweep.js";
import { completeFocusSession } from "../focus-sessions/complete-session.js";
import { resolveRunToolProfile } from "../playbooks/run-tool-profile.js";
import { stampedGuidanceOf } from "../playbooks/playbook-guidance.js";
import {
  TURN_CONTEXT_MAX_ARRAY_ITEMS,
  TURN_CONTEXT_MAX_STRING_LENGTH,
  type TurnContext,
} from "../../routers/channels/helpers.js";

type TurnContextEntry = NonNullable<TurnContext["entries"]>[number];

const logger = createLogger({ module: "run-turn-end" });

/** Founder decision B8 (2026-10-21): N = 2 automatic continuations, then ask. */
export const MAX_AUTO_CONTINUATIONS = 2;

export { RUN_TURNS_META_KEY };

/** How many recent turn records are kept (the first turn is kept apart). */
export const TURN_HISTORY_MAX = 10;

/** The slot the person is asked on, once the continuations are spent. */
export const RUN_CONTINUE_SLOT_LABEL = "Keep the run going";

const count = z.number().int().nonnegative();

/** Why a `stopped` turn stopped: the run stays live. */
const RUN_STOP_REASONS = ["turn_budget", "max_steps"] as const;

/**
 * Why a `failed` turn failed, as the IS reports it: every pod call of the
 * turn failed (`read_failed`), the turn threw after its provider fallbacks
 * (`turn_error`), or its first call did not fit its token budget
 * (`budget_exceeded`, a continuation would hit the same wall).
 */
export const RUN_TURN_FAILURE_REASONS = [
  "read_failed",
  "turn_error",
  "budget_exceeded",
] as const;
export type RunTurnFailureReason = (typeof RUN_TURN_FAILURE_REASONS)[number];

/**
 * Why a run ended `failed` at a turn's end: the IS's reasons, or the pod's own
 * `could_not_continue` (a stopped run it could neither continue nor ask about).
 */
export type RunFailureReason =
  | RunTurnFailureReason
  | "could_not_continue"
  | "no_effect"
  /** A gate refused what the run needed (`run-access-refusals.ts`). */
  | "access_refused"
  /**
   * Since the person's last YES to "Keep the run going", its turns did nothing
   * and it stands on the same stage (`stuckSinceLastYes`).
   */
  | "stuck";

/** Bounds of the first call's inventory (`firstCall.sections|tools|guidance`). */
export const FIRST_CALL_SECTIONS_MAX = 24;
export const FIRST_CALL_TOOLS_MAX = 200;
export const FIRST_CALL_GUIDANCE_MAX = 12;

/** Bounds of a run checkpoint, the IS's own (`run-profile.ts`). */
export const CHECKPOINT_MAX_RECORDS = 60;
export const CHECKPOINT_MAX_LEFT_CHARS = 4_000;

/**
 * One checkpoint record. The id is any 8-4-4-4-12 hex id (`isUuid`, the IS's
 * own shape): an RFC-only check refused real pod ids that carry no version
 * nibble, and with them the whole checkpoint.
 */
const checkpointRecordSchema = z.object({
  id: z.string().refine(isUuid, "not a uuid"),
  tool: z.string().min(1).max(200),
});

/** The longest `retryAfterSeconds` read off a failure (a month and a bit). */
export const RUN_FAILURE_RETRY_AFTER_MAX_S = 40 * 24 * 3600;

/**
 * A `failed` turn's IS failure envelope (`IsFailureEnvelope`,
 * `@synap-core/types` hub-protocol: the one vocabulary, never a second one):
 * the fields this door reads. Other envelope fields (`message`, raw provider
 * text, `status`, `providerId`...) are dropped. Each field lenient: a bad
 * value reads as absent, never a 400 that would drop the turn's outcome.
 */
const runTurnFailureSchema = z.object({
  code: z.string().trim().min(1).max(100).optional().catch(undefined),
  retryable: z.boolean().optional().catch(undefined),
  retryAfterSeconds: z
    .number()
    .int()
    .positive()
    .max(RUN_FAILURE_RETRY_AFTER_MAX_S)
    .optional()
    .catch(undefined),
  actor: z.enum(["payer", "operator"]).optional().catch(undefined),
  action: z.enum(IS_FAILURE_ACTIONS).optional().catch(undefined),
  ownKey: z.boolean().optional().catch(undefined),
});

/**
 * The complete-run body. Every field optional: an IS that predates it sends
 * nothing, which means `completed` — exactly the old behaviour. MIRRORED by
 * the IS (`CompleteRunReport`, synap-intelligence-service
 * `clients/is-hub-client.ts`); this schema is the authority.
 */
export const completeRunBodySchema = z
  .object({
    outcome: z.enum(["completed", "stopped", "failed"]).default("completed"),
    /**
     * Why a `stopped` turn stopped: its token budget, or its step limit (the
     * founder default 2026-10-21: a step-limit stop is wired exactly like the
     * budget stop, never marked completed). Why a `failed` turn failed: one of
     * {@link RUN_TURN_FAILURE_REASONS}.
     */
    reason: z
      .enum([...RUN_STOP_REASONS, ...RUN_TURN_FAILURE_REASONS])
      .optional(),
    /**
     * The agent type that ran the turn — the continuation wakes the same one.
     * A FREE string (root CLAUDE.md "agentType = free string"), so no pattern;
     * and lenient: a value this door cannot use reads as absent (the default
     * agent) instead of refusing the whole report. A 400 here would drop the
     * turn's outcome and leave a finished run `running` for the 24-h reaper.
     */
    agentType: z.string().trim().min(1).max(200).optional().catch(undefined),
    /**
     * The IS's id for THIS turn, the same on every retry of its report: the
     * message that triggered the turn when the pod dispatched it, else an id
     * the IS minted once for the turn. A report whose key the ledger already
     * holds is a RETRY — recorded once, continued once. Lenient like
     * `agentType`: an unusable key reads as absent (the old, stop-count key).
     */
    turnKey: z.string().trim().min(1).max(256).optional().catch(undefined),
    turn: z
      .object({
        budgetAction: z.enum(["final", "stop"]).optional(),
        ceiling: count,
        spentInputTokens: count,
        firstCall: z
          .object({
            promptTokens: count,
            reported: z.boolean(),
            toolCount: count,
            chars: z.object({
              system: count,
              tools: count,
              history: count,
              message: count,
            }),
            /**
             * The inventory of what the agent was given (optional, added after
             * the counts): the system prompt's sections by name and size, the
             * tool names, and the guidance refs. Each one lenient: a bad value
             * reads as absent, never a 400 that would drop the turn's outcome.
             */
            sections: z
              .array(
                z.object({
                  name: z.string().trim().min(1).max(64),
                  chars: count,
                })
              )
              .max(FIRST_CALL_SECTIONS_MAX)
              .optional()
              .catch(undefined),
            tools: z
              .array(z.string().trim().min(1).max(128))
              .max(FIRST_CALL_TOOLS_MAX)
              .optional()
              .catch(undefined),
            guidance: z
              .array(z.string().trim().min(1).max(160))
              .max(FIRST_CALL_GUIDANCE_MAX)
              .optional()
              .catch(undefined),
          })
          .optional(),
        /**
         * The model id of the turn's last provider call (a fallback can serve
         * a turn on another model than it started on). Lenient like
         * `agentType`: an unusable value reads as absent, never a 400 that
         * would drop the turn's outcome.
         */
        model: z.string().trim().min(1).max(200).optional().catch(undefined),
        /**
         * Prompt-cache tokens the provider REPORTED over the turn, both part
         * of `spentInputTokens`: read from the cache, and written to it
         * (Anthropic). Absent = not reported, never 0. Lenient like `model`.
         */
        cacheReadInputTokens: count.optional().catch(undefined),
        cacheWriteInputTokens: count.optional().catch(undefined),
        /**
         * What the turn's input COUNTED against `ceiling`: its FRESH input,
         * `spentInputTokens` minus the cache reads the provider reported
         * (founder, 10 Nov 2026: cache reads count zero), so it can be lower
         * than `spentInputTokens`. Absent from an IS that counts every token
         * in full. Lenient like `model`.
         */
        chargedInputTokens: count.optional().catch(undefined),
      })
      .optional(),
    /**
     * A STOPPED run turn's checkpoint (IS `buildRunCheckpoint`): the records
     * it touched, by FULL id, and its last answer (done / plan / left). The
     * continuation notice carries it, so the next turn reads full ids instead
     * of re-resolving prefixes (run 9d57a207, finding 7726269d). Lenient like
     * `agentType`: a bad RECORD is dropped on its own, an over-long list or
     * answer is cut, and a checkpoint that is not an object, or keeps nothing,
     * reads as absent — never a 400 that would drop the turn's outcome.
     */
    checkpoint: z
      .object({
        records: z.array(z.unknown()).transform((records) =>
          records
            .flatMap((r) => {
              const one = checkpointRecordSchema.safeParse(r);
              return one.success ? [one.data] : [];
            })
            .slice(0, CHECKPOINT_MAX_RECORDS)
        ),
        left: z
          .string()
          .transform((left) => left.slice(0, CHECKPOINT_MAX_LEFT_CHARS)),
      })
      // Nothing usable left (no record, no answer) reads as absent.
      .transform((c) => (c.records.length > 0 || c.left !== "" ? c : undefined))
      .optional()
      .catch(undefined),
    /**
     * Why a `failed` turn failed, as the IS classified the error it threw
     * (`classifyProviderFailure`): the envelope of an `error` frame. A code
     * that proves an AI availability state (`resolveAiFailureState`: out of
     * credits, plan, payment, the AI budget paused, provider or service down)
     * HOLDS the run instead of failing it (`holdRunOnAi`); a transient one,
     * or none (an IS that predates it), fails it as before. Lenient: an
     * envelope that is not an object reads as absent.
     */
    failure: runTurnFailureSchema.optional().catch(undefined),
  })
  .refine((b) => b.outcome !== "stopped" || isRunStopReason(b.reason), {
    message: "outcome 'stopped' needs a reason ('turn_budget' | 'max_steps')",
    path: ["reason"],
  })
  .refine((b) => b.outcome !== "failed" || isRunTurnFailureReason(b.reason), {
    message: `outcome 'failed' needs a reason (${RUN_TURN_FAILURE_REASONS.map((r) => `'${r}'`).join(" | ")})`,
    path: ["reason"],
  });

export type CompleteRunBody = z.infer<typeof completeRunBodySchema>;

/** Why a turn stopped before the run was finished. */
export type RunStopReason = (typeof RUN_STOP_REASONS)[number];

/**
 * Why the POD made a `completed` turn a stop: the run has stages left. Never
 * reported by the IS (not in the body's enum): the pod reads it off the run.
 */
export const STAGES_LEFT_STOP_REASON = "stages_left";

/** What a stop stopped on: a limit the IS reported, or stages left. */
type StopCause =
  | { kind: "limit"; reason: RunStopReason | undefined }
  | { kind: "stages_left"; stages: StagesLeft }
  | { kind: "no_effect" };

/** A completed turn that did nothing (`turn-effect.ts`), in the room's words. */
const NO_EFFECT_FACTS =
  "This run's turn ended without doing anything: no write, no output and no message in its room.";

function isRunStopReason(r: string | undefined): r is RunStopReason {
  return (RUN_STOP_REASONS as readonly string[]).includes(r ?? "");
}

function isRunTurnFailureReason(
  r: string | undefined
): r is RunTurnFailureReason {
  return (RUN_TURN_FAILURE_REASONS as readonly string[]).includes(r ?? "");
}

/** The limit a stopped turn hit, in the words the room reads. */
function stopLimitWords(reason: RunStopReason | undefined): string {
  return reason === "max_steps" ? "step limit" : "token budget";
}

/** What complete-run did with the run (the response `status`). */
export type CompleteRunStatus =
  | "completed"
  | "no-running-run"
  | "continued"
  | "waiting_on_you"
  | "left_running"
  /** No person in the loop: the run ended at its limit, with a notice. */
  | "stopped"
  /** The run could not read, its turn broke, or it could not continue. */
  | "failed"
  /**
   * Its AI turn was refused because AI is not available: the run stays live
   * and its session is held until AI is back (`holdRunOnAi`).
   */
  | "held"
  /** A retried report of a turn already settled: nothing done again. */
  | "duplicate";

/** One turn's end, as stored. */
export interface RunTurnRecord {
  at: string;
  outcome: CompleteRunBody["outcome"];
  reason?:
    RunStopReason | RunTurnFailureReason | typeof STAGES_LEFT_STOP_REASON;
  agentType?: string;
  /** The IS's id for the turn (`CompleteRunBody.turnKey`). */
  turnKey?: string;
  budgetAction?: "final" | "stop";
  ceiling?: number;
  spentInputTokens?: number;
  firstCall?: NonNullable<CompleteRunBody["turn"]>["firstCall"];
  /** The model id of the turn's last provider call. */
  model?: string;
  /** Prompt-cache tokens the provider reported over the turn. */
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
  /** What counted against the ceiling: the fresh input (cache reads at 0). */
  chargedInputTokens?: number;
  /** What the pod decided for a stopped turn. */
  next?: "continue" | "ask";
  /** How many records the turn's checkpoint named (the ids ride in the room). */
  checkpointRecords?: number;
  /** A failed turn's IS failure code (`CompleteRunBody.failure.code`). */
  failureCode?: string;
}

/** `metadata.runTurns` — one run's turn ledger. */
export interface RunTurnsState {
  runId: string;
  /** Stops over the whole run (the idempotency key when no `turnKey`). */
  stops: number;
  /** Automatic continuations since an ask last LANDED with the person. */
  autoContinues: number;
  firstTurn?: RunTurnRecord;
  turns: RunTurnRecord[];
  /**
   * The last turn's checkpoint, kept only while that turn was a STOP at its
   * budget or step limit (any other turn clears it: a finished turn, a turn
   * made a stop because stages are left, a failed one, a stop that reports
   * none): what an approved continuation (the person's yes to "Keep the run
   * going") hands the next turn, as the automatic continuation's notice does.
   * A checkpoint kept past a later turn named records the run had moved past
   * (session 1109d06b: replayed after every Yes as "never search again").
   */
  lastCheckpoint?: NonNullable<CompleteRunBody["checkpoint"]>;
  /**
   * Where the run stood when its last "Keep the run going" ask on stages left
   * LANDED (`resetAfterAsk`): the stage key (`null`: none set) and when. The
   * next such ask compares with it (`stuckSinceLastYes`). Absent after any
   * other ask.
   */
  lastAsk?: { stage: string | null; at: string };
  /**
   * The stages whose stage-end ask the pod already raised in THIS run
   * (`stage-end-ask.ts`), by stage key: each is asked once per run.
   */
  stageAsks?: string[];
  /** What the run spent over ALL its turns (`run-cost.ts`). */
  cost?: RunCost;
  /**
   * A completed turn whose reply counts and was not saved yet: judged once
   * it is (`settleRunTurnPersisted`).
   */
  effectPending?: { turnKey: string; askingAgentUserId: string | null };
}

/**
 * The ONE reader of `metadata.runTurns`. A ledger of another run (or none, or
 * a malformed one) reads as a fresh ledger for `runId` — never as this run's.
 */
export function readRunTurns(metadata: unknown, runId: string): RunTurnsState {
  const raw =
    metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>)[RUN_TURNS_META_KEY]
      : undefined;
  const fresh: RunTurnsState = {
    runId,
    stops: 0,
    autoContinues: 0,
    turns: [],
  };
  if (!raw || typeof raw !== "object") return fresh;
  const s = raw as Partial<RunTurnsState>;
  if (s.runId !== runId) return fresh;
  const n = (v: unknown) =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0;
  const cost = ledgerCost(s);
  return {
    runId,
    stops: n(s.stops),
    autoContinues: n(s.autoContinues),
    ...(s.firstTurn && typeof s.firstTurn === "object"
      ? { firstTurn: s.firstTurn }
      : {}),
    turns: Array.isArray(s.turns) ? s.turns.slice(-TURN_HISTORY_MAX) : [],
    ...(s.lastCheckpoint && typeof s.lastCheckpoint === "object"
      ? { lastCheckpoint: s.lastCheckpoint }
      : {}),
    ...(Array.isArray(s.stageAsks)
      ? {
          stageAsks: s.stageAsks.filter(
            (k): k is string => typeof k === "string"
          ),
        }
      : {}),
    ...(s.lastAsk &&
    typeof s.lastAsk === "object" &&
    typeof s.lastAsk.at === "string" &&
    (s.lastAsk.stage === null || typeof s.lastAsk.stage === "string")
      ? { lastAsk: { stage: s.lastAsk.stage, at: s.lastAsk.at } }
      : {}),
    ...(cost ? { cost } : {}),
    ...(s.effectPending &&
    typeof s.effectPending === "object" &&
    typeof s.effectPending.turnKey === "string"
      ? {
          effectPending: {
            turnKey: s.effectPending.turnKey,
            askingAgentUserId:
              typeof s.effectPending.askingAgentUserId === "string"
                ? s.effectPending.askingAgentUserId
                : null,
          },
        }
      : {}),
  };
}

/**
 * The decision rule, pure: a stop continues while fewer than N automatic
 * continuations ran since the person was last asked; every later stop asks.
 * The count resets only once an ask has landed (`resetAfterAsk`), so an ask
 * that fails is retried on the next stop — never a fresh continuation.
 */
export function nextAfterStop(
  state: Pick<RunTurnsState, "autoContinues">
): { next: "continue"; continuation: number } | { next: "ask" } {
  return state.autoContinues < MAX_AUTO_CONTINUATIONS
    ? { next: "continue", continuation: state.autoContinues + 1 }
    : { next: "ask" };
}

/**
 * Record the turn and decide, under the session row lock (two turn ends of
 * one run cannot both take the same continuation). Metadata only: no
 * `updatedAt` bump — recording a turn is not progress, and the idle flag reads
 * the session's last real activity.
 */
async function recordTurnEnd(
  sessionId: string,
  runId: string,
  body: CompleteRunBody
): Promise<{
  decision: ReturnType<typeof nextAfterStop> | null;
  state: RunTurnsState;
  /** This turn's report was already recorded (a retry): nothing written. */
  duplicate: boolean;
  /** {@link hasNoPersonInTheLoop}, read on the locked row. */
  unattended: boolean;
} | null> {
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select({
        metadata: focusSessions.metadata,
        origin: focusSessions.origin,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .for("update");
    if (!locked) return null;
    const unattended = hasNoPersonInTheLoop(locked);
    const state = readRunTurns(locked.metadata, runId);
    if (
      body.turnKey &&
      [state.firstTurn, ...state.turns].some((t) => t?.turnKey === body.turnKey)
    ) {
      return { decision: null, state, duplicate: true, unattended };
    }
    const stopped = body.outcome === "stopped";
    const decision = stopped ? nextAfterStop(state) : null;
    const record: RunTurnRecord = {
      at: new Date().toISOString(),
      outcome: body.outcome,
      ...(body.reason ? { reason: body.reason } : {}),
      ...(body.agentType ? { agentType: body.agentType } : {}),
      ...(body.turnKey ? { turnKey: body.turnKey } : {}),
      ...(body.turn?.budgetAction
        ? { budgetAction: body.turn.budgetAction }
        : {}),
      ...(body.turn
        ? {
            ceiling: body.turn.ceiling,
            spentInputTokens: body.turn.spentInputTokens,
          }
        : {}),
      ...(body.turn?.firstCall ? { firstCall: body.turn.firstCall } : {}),
      ...(body.turn?.model ? { model: body.turn.model } : {}),
      ...(body.failure?.code ? { failureCode: body.failure.code } : {}),
      ...(body.turn?.cacheReadInputTokens !== undefined
        ? { cacheReadInputTokens: body.turn.cacheReadInputTokens }
        : {}),
      ...(body.turn?.cacheWriteInputTokens !== undefined
        ? { cacheWriteInputTokens: body.turn.cacheWriteInputTokens }
        : {}),
      ...(body.turn?.chargedInputTokens !== undefined
        ? { chargedInputTokens: body.turn.chargedInputTokens }
        : {}),
      ...(decision ? { next: decision.next } : {}),
      ...(body.checkpoint
        ? { checkpointRecords: body.checkpoint.records.length }
        : {}),
    };
    // The checkpoint of THIS turn, kept only when it is a stop at its budget
    // or step limit: any other turn, and a stop that reports none, clears it
    // (an older one names records the run may have moved past; session
    // 1109d06b replayed one after every Yes, failed tool calls' ids included).
    const lastCheckpoint = stopped ? body.checkpoint : undefined;
    const next: RunTurnsState = {
      runId,
      stops: state.stops + (stopped ? 1 : 0),
      // An ask does NOT reset the count here: it resets only once the ask has
      // LANDED (`resetAfterAsk`). Resetting before it lands meant a failed ask
      // handed the run two more fresh-budget continuations, then another failed
      // ask, and so on — unbounded spend with no person in the loop.
      autoContinues:
        decision?.next === "continue"
          ? decision.continuation
          : state.autoContinues,
      firstTurn: state.firstTurn ?? record,
      turns: [...state.turns, record].slice(-TURN_HISTORY_MAX),
      ...(lastCheckpoint ? { lastCheckpoint } : {}),
      ...(state.stageAsks ? { stageAsks: state.stageAsks } : {}),
      ...(state.lastAsk ? { lastAsk: state.lastAsk } : {}),
      // A report with no turnKey (an older IS) cannot be told from its retry:
      // its tokens stay out of the total, counted as an unmeasured turn,
      // rather than risk adding them twice.
      cost: addTurnToCost(
        state.cost,
        body.turnKey ? record : { model: record.model }
      ),
    };
    await tx
      .update(focusSessions)
      .set({ metadata: mergeSessionMetadata({ [RUN_TURNS_META_KEY]: next }) })
      .where(eq(focusSessions.id, sessionId));
    return { decision, state: next, duplicate: false, unattended };
  });
}

/**
 * The person has been asked (the slot is theirs): the next stops get fresh
 * automatic continuations again. A second locked write, made only after the
 * ask landed; a ledger that moved on to another run is left alone. `stage`:
 * the ask was about stages left, standing on that stage (`null`: none set);
 * it is kept as `lastAsk` with the instant it landed, for the next such ask
 * to compare with. Any other ask clears `lastAsk`.
 */
async function resetAfterAsk(
  sessionId: string,
  runId: string,
  stage?: string | null
): Promise<void> {
  await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ metadata: focusSessions.metadata })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .for("update");
    if (!locked) return;
    const raw =
      locked.metadata && typeof locked.metadata === "object"
        ? (locked.metadata as Record<string, unknown>)[RUN_TURNS_META_KEY]
        : undefined;
    if ((raw as Partial<RunTurnsState> | undefined)?.runId !== runId) return;
    const { lastAsk: _was, ...state } = readRunTurns(locked.metadata, runId);
    await tx
      .update(focusSessions)
      .set({
        metadata: mergeSessionMetadata({
          [RUN_TURNS_META_KEY]: {
            ...state,
            autoContinues: 0,
            ...(stage !== undefined
              ? { lastAsk: { stage, at: new Date().toISOString() } }
              : {}),
          },
        }),
      })
      .where(eq(focusSessions.id, sessionId));
  });
}

/**
 * A `completed` turn of a run with stages left becomes a STOP, under the
 * session row lock: its record (already written by {@link recordTurnEnd})
 * now reads `stopped` / `stages_left`, and the ledger takes the decision a
 * stopped turn takes ({@link nextAfterStop}), in the same write. A second
 * write rather than a decision inside `recordTurnEnd`: what makes it a stop
 * is read AFTER the record (a step held elsewhere and a stage-end ask come
 * first, and the ask's door writes this ledger under the same lock).
 *
 * `duplicate` ⇒ this turn was already made a stop (a retried report): nothing
 * written. `null` ⇒ the row is gone, or its ledger is another run's.
 */
async function recordStagesLeftStop(
  sessionId: string,
  runId: string,
  turnKey: string | undefined
): Promise<{
  decision: ReturnType<typeof nextAfterStop>;
  state: RunTurnsState;
  duplicate: boolean;
  unattended: boolean;
} | null> {
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select({
        metadata: focusSessions.metadata,
        origin: focusSessions.origin,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .for("update");
    if (!locked) return null;
    const raw =
      locked.metadata && typeof locked.metadata === "object"
        ? (locked.metadata as Record<string, unknown>)[RUN_TURNS_META_KEY]
        : undefined;
    if ((raw as Partial<RunTurnsState> | undefined)?.runId !== runId) {
      return null;
    }
    const unattended = hasNoPersonInTheLoop(locked);
    const state = readRunTurns(locked.metadata, runId);
    // This turn's record: by its key, else (an older IS) the newest one.
    const record = turnKey
      ? ([...state.turns].reverse().find((t) => t.turnKey === turnKey) ??
        (state.firstTurn?.turnKey === turnKey ? state.firstTurn : undefined))
      : state.turns.at(-1);
    const decision = nextAfterStop(state);
    if (record?.reason === STAGES_LEFT_STOP_REASON) {
      return { decision, state, duplicate: true, unattended };
    }
    const asStop = (t: RunTurnRecord): RunTurnRecord => ({
      ...t,
      outcome: "stopped",
      reason: STAGES_LEFT_STOP_REASON,
      next: decision.next,
    });
    const sameTurn = (t: RunTurnRecord | undefined): boolean =>
      !!t && !!record && t.at === record.at && t.turnKey === record.turnKey;
    const next: RunTurnsState = {
      ...state,
      stops: state.stops + 1,
      autoContinues:
        decision.next === "continue"
          ? decision.continuation
          : state.autoContinues,
      turns: state.turns.map((t) => (sameTurn(t) ? asStop(t) : t)),
      ...(state.firstTurn
        ? {
            firstTurn: sameTurn(state.firstTurn)
              ? asStop(state.firstTurn)
              : state.firstTurn,
          }
        : {}),
    };
    await tx
      .update(focusSessions)
      .set({ metadata: mergeSessionMetadata({ [RUN_TURNS_META_KEY]: next }) })
      .where(eq(focusSessions.id, sessionId));
    return { decision, state: next, duplicate: false, unattended };
  });
}

type RunRow = Pick<
  PlaybookRun,
  | "id"
  | "status"
  | "summary"
  | "error"
  | "completedAt"
  | "sessionId"
  | "workspaceId"
  | "startedAt"
  | "definitionSnapshot"
> & {
  /** The run's playbook: the continuation resolves its declared tools. */
  playbookId?: string;
};

interface SessionRoom {
  id: string;
  userId: string;
  channelId: string | null;
}

/**
 * Is nobody in this run's loop? True when an automation opened the session
 * (`origin: "automation"`, or the automation keys `openRunSession` and the
 * scheduled `playbook_run` step stamp, read by the ONE predicate
 * `startedByAutomation`), unless a person took it on from triage
 * (`triage.acceptedAt`, the same receipt `projectSessionKind` reads).
 */
export function hasNoPersonInTheLoop(row: {
  origin: string | null;
  metadata: unknown;
}): boolean {
  const triage = (row.metadata as { triage?: { acceptedAt?: unknown } } | null)
    ?.triage;
  if (triage?.acceptedAt != null) return false;
  return row.origin === "automation" || startedByAutomation(row.metadata);
}

/**
 * The end of an unattended run whose continuations are spent: `failed` with
 * the reason (the run did not finish, and nobody can be asked), then a pod
 * notice in the room. The notice is posted only once the run really ended, so
 * it never says so of a run another writer had already settled.
 */
async function endUnattendedRun(p: {
  run: RunRow;
  session: SessionRoom;
  stops: number;
  turnRef: string;
  cause: StopCause;
}): Promise<CompleteRunStatus> {
  const why =
    p.cause.kind === "stages_left"
      ? `Stopped ${stoppedWhere(p.cause.stages)} with ${stagesLeftWords(p.cause.stages)}: ` +
        `its turns ended ${p.stops} times before it reached its last stage, ` +
        `and it continued on its own ${MAX_AUTO_CONTINUATIONS} times. ` +
        "An automation started it, so nobody was asked to keep it going."
      : `Stopped at its ${stopLimitWords(p.cause.kind === "limit" ? p.cause.reason : undefined)}: the run stopped before it was finished ${p.stops} times ` +
        `and continued on its own ${MAX_AUTO_CONTINUATIONS} times. ` +
        "An automation started it, so nobody was asked to keep it going.";
  const ended = await applyRunCapture({
    run: p.run,
    status: "failed",
    error: why,
    // The parent automation run and its breakers read this
    // (`automation-parent-settle.ts`): a budget stop is not a fault and never
    // turns a rule off; a run that keeps ending with stages left IS one, and
    // the breakers count it (only `budget` is exempt).
    stopReason: p.cause.kind === "stages_left" ? "stages_left" : "budget",
  });
  if (!ended) return "no-running-run";
  if (p.session.channelId) {
    try {
      await postChannelMessage({
        channelId: p.session.channelId,
        content: `${why} The run ends here; what it did so far stays in this session.`,
        userId: p.session.userId,
        role: "system",
        idempotencyKey: `run-stopped:${p.run.id}:${p.turnRef}`,
      });
    } catch (err) {
      logger.error(
        { err, runId: p.run.id, sessionId: p.session.id },
        "run-turn-end: the run ended, but its notice could not be posted"
      );
    }
  }
  // Its session closes `failed` NOW, like any run that cannot go on (finding
  // fee32117). Before, nothing closed it here: the hourly sweep closed it an
  // hour later as `closed`, so a run that stopped at its budget with 0 of its
  // 6 outcomes met (session 0c21c33e, 674k tokens) read as a finished one.
  await closeFailedRunSession({ run: p.run, session: p.session, why });
  return "stopped";
}

/**
 * Why the run failed, in the words the room reads. A broken turn names its AI
 * provider only when the report says a provider answered (`modelAnswered`:
 * the IS measured a first call or a model): a turn that threw before any
 * model answered it (its report carries no measurement, `failedTurnReport`)
 * never blames a provider that did not run (finding dd19a067: session
 * 5e2a465b's notice said "the AI provider failed" of a turn with no model).
 */
export function failureWords(
  reason: RunFailureReason,
  modelAnswered = false
): string {
  switch (reason) {
    case "read_failed":
      return "This run could not reach the pod: every read of its turn failed.";
    case "turn_error":
      return modelAnswered
        ? "This run's turn broke before it finished: its AI provider failed partway through."
        : "This run's turn broke before any AI model answered it.";
    case "budget_exceeded":
      return "This run's turn could not start within its token budget.";
    case "could_not_continue":
      return "This run stopped before it was finished, and it could neither go on by itself nor ask you to keep it going.";
    case "no_effect":
      return NO_EFFECT_FACTS;
    case "access_refused":
      return refusedRunWords([]);
    case "stuck":
      return stuckRunWords({ stage: null, lastError: null });
  }
}

/** What a stuck run ({@link stuckSinceLastYes}) stopped on. */
interface StuckRun {
  /** The stage it stands on, by name; `null` when none is set. */
  stage: string | null;
  /** The last tool error its turns hit since the Yes, when one was read. */
  lastError: TurnToolError | null;
}

/** The longest tool error a stuck run's notice quotes. */
const STUCK_ERROR_MAX_CHARS = 300;

/** Why a stuck run ended, in the words the room reads. */
export function stuckRunWords(p: StuckRun): string {
  const where = p.stage ? `at ${p.stage}` : "before its first stage";
  const lead =
    `This run is stuck ${where}: since you said to keep it going, its turns ` +
    "did nothing (no write, no output) and it has not moved to its next stage.";
  if (!p.lastError) return lead;
  const error = p.lastError.error.trim();
  const said =
    error.length > STUCK_ERROR_MAX_CHARS
      ? `${error.slice(0, STUCK_ERROR_MAX_CHARS - 1)}…`
      : error;
  return `${lead} Its last tool error: ${p.lastError.tool}: ${said}`;
}

/**
 * The end of a run that cannot go on (findings db27cac2, a00f5eb6, 15835191):
 * the run ends `failed` with the reason, one pod notice in the room says what
 * failed and how to retry, and the session closes `failed` through the ONE
 * close door.
 *
 * The close is automatic, so like every automatic close it never closes a
 * session that still owes the person a slot (W2 calm, `closeSessionViaDoor`):
 * the ask stays live where they will answer it. A close the door refuses or
 * proposes is logged; the hourly ended-run sweep closes the session then.
 */
async function endFailedRun(p: {
  run: RunRow;
  session: SessionRoom;
  reason: RunFailureReason;
  turnRef: string;
  /** The failed turn's report says a model answered ({@link failureWords}). */
  modelAnswered?: boolean;
  /** `access_refused`: the permissions a gate refused the run. */
  refused?: readonly string[];
  /** `stuck`: where it stands and the last tool error it hit. */
  stuck?: StuckRun;
}): Promise<CompleteRunStatus> {
  const why =
    p.reason === "access_refused" && p.refused?.length
      ? refusedRunWords(p.refused)
      : p.reason === "stuck" && p.stuck
        ? stuckRunWords(p.stuck)
        : failureWords(p.reason, p.modelAnswered);
  const ended = await applyRunCapture({
    run: p.run,
    status: "failed",
    error: why,
    // A budget wall is not a fault: the automation's breakers skip it (F3).
    // A turn that did nothing IS one: they count it.
    // A stuck run's turns did nothing: counted like a turn that did nothing.
    stopReason: (
      {
        budget_exceeded: "budget",
        no_effect: "no_effect",
        stuck: "no_effect",
      } as const
    )[p.reason as "budget_exceeded" | "no_effect" | "stuck"],
  });
  if (!ended) return "no-running-run";
  logger.info(
    { runId: p.run.id, sessionId: p.session.id, reason: p.reason },
    "run-turn-end: the run ended failed"
  );
  if (p.session.channelId) {
    try {
      await postChannelMessage({
        channelId: p.session.channelId,
        content: `${why} The run ends here as failed; what it did so far stays in this session. You can run it again from here.`,
        userId: p.session.userId,
        role: "system",
        idempotencyKey: `run-failed:${p.run.id}:${p.turnRef}`,
      });
    } catch (err) {
      logger.error(
        { err, runId: p.run.id, sessionId: p.session.id },
        "run-turn-end: the run failed, but its notice could not be posted"
      );
    }
  }
  await closeFailedRunSession({ run: p.run, session: p.session, why });
  return "failed";
}

/**
 * A RUN A GATE REFUSED STOPS (root causes ed69d327, 22 Dec 2026: a run whose
 * every turn was refused asked "Continue at Read the marks?" three times, and
 * each Yes bought one turn and two automatic continuations into the same
 * refusal). Read before any automatic continuation or keep-going ask,
 * attended or not: a refusal ends the run `failed` (`access_refused`) with
 * the words that name what to allow (`refusedRunWords`); the refusal already
 * filed the key's access request, the owner's one item.
 *
 * What counts: a run nobody watches, any refusal since it started (it could
 * not do its work, whatever its turn wrote: 21c5b6, 2d35c3); a person's run,
 * only its last turn's (`previousTurnEnd`), so a refusal they allowed since
 * never stops it again. `null` when nothing counts, or the read failed: the
 * caller's own verdict stands then.
 */
async function endIfRefused(p: {
  run: RunRow;
  session: SessionRoom;
  turnRef: string;
  unattended: boolean;
  /** The run's turn ledger, this turn's record last. */
  turns: RunTurnRecord[] | undefined;
}): Promise<CompleteRunStatus | null> {
  const refused = await refusalsThatCount(p);
  if (refused.length === 0) return null;
  return endFailedRun({
    run: p.run,
    session: p.session,
    reason: "access_refused",
    turnRef: p.turnRef,
    refused,
  });
}

/**
 * A RUN THAT DOES NOTHING AFTER A YES STOPS (session 1109d06b, 31 Dec 2026:
 * "Make a surface" stood on `choose` while its agent retried `create_surface`
 * with an invented anchor id; three "Keep the run going" cards were answered
 * Yes, and each Yes bought one turn and two automatic continuations into the
 * same 404). Read where a stages-left stop would ask the person again: when
 * the last such ask landed on this same stage (`lastAsk`) and the turns since
 * did nothing (`judgeTurnEffect` over them), asking again would only buy the
 * same turns. `null` when it moved, did something, was never asked, or the
 * effect read failed (it answers `applied`): the ask stands then.
 */
async function stuckSinceLastYes(p: {
  run: RunRow;
  session: SessionRoom;
  state: RunTurnsState;
  stages: StagesLeft;
}): Promise<StuckRun | null> {
  const last = p.state.lastAsk;
  if (!last) return null;
  if (last.stage !== (p.stages.at?.key ?? null)) return null;
  const effect = await judgeTurnEffect({
    runId: p.run.id,
    sessionId: p.session.id,
    definitionSnapshot: p.run.definitionSnapshot,
    since: new Date(last.at),
  });
  if (effect !== "no_effect") return null;
  return {
    stage: p.stages.at?.name ?? null,
    lastError: await lastToolErrorSince(p.session.channelId, last.at),
  };
}

/** The refusals {@link endIfRefused} counts; [] when the read fails (logged). */
function refusalsThatCount(p: {
  run: RunRow;
  unattended: boolean;
  turns: RunTurnRecord[] | undefined;
}): Promise<string[]> {
  const since = p.unattended
    ? p.run.startedAt
    : previousTurnEnd(p.run, p.turns);
  return runRefusedPermissions(p.run, since).catch((err) => {
    logger.warn(
      { err, runId: p.run.id },
      "run-turn-end: the run's refusals could not be read; its turn's verdict stands"
    );
    return [];
  });
}

/**
 * Close the session of a run that ended `failed`, `failed`, through the ONE
 * close door, with the run's reason as its summary. Like every automatic
 * close it never closes a session that still owes the person a slot (W2
 * calm): the ask stays live where they will answer it, and the hourly
 * ended-run sweep closes it later, `failed` too (`endedRunCloseStatusSql`).
 * Never throws: the run's verdict is already recorded.
 */
async function closeFailedRunSession(p: {
  run: RunRow;
  session: SessionRoom;
  why: string;
}): Promise<void> {
  try {
    const [owes] = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(and(eq(focusSessions.id, p.session.id), owedSlotWhere()))
      .limit(1);
    if (!owes) {
      await completeFocusSession({
        sessionId: p.session.id,
        userId: p.session.userId,
        terminalStatus: "failed",
        summary: p.why,
        actor: { kind: "system", userId: p.session.userId },
      });
    }
  } catch (err) {
    logger.warn(
      { err, runId: p.run.id, sessionId: p.session.id },
      "run-turn-end: closing the failed run's session failed (the hourly sweep closes it)"
    );
  }
}

/**
 * How long a payer's AI hold waits before someone looks at it again: a
 * signal the status watcher reads (`reviewBy`), never a move. A payer's wait
 * has no end the pod sets (founder decision 3 of the AI credits wave).
 */
export const AI_HOLD_PAYER_REVIEW_DAYS = 7;

/**
 * How many AI refusals IN A ROW a run is retried at the quick pace (the
 * stated `retryAfterSeconds`, else `JUDGE_RETRY_AFTER_MS`). From this many
 * on, a dated retry waits at least {@link AI_HOLD_SLOW_RETRY_MS}: a refusal
 * that keeps coming back is not a blip, and an hourly turn that is refused at
 * once only fills the room.
 */
export const AI_HOLD_QUICK_RETRIES = 3;

/** The slow pace past {@link AI_HOLD_QUICK_RETRIES}: once a day. */
export const AI_HOLD_SLOW_RETRY_MS = 24 * 3600_000;

/** The first instant of the next UTC month: when the monthly AI budget resets. */
export function nextUtcMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/**
 * A retry instant that is never read as a WHOLE DAY. A hold's `until.date` at
 * exactly 00:00 UTC is the DAY (THE ONE DATE RULE: it resumes at the start of
 * the owner's day, `holdResumesAt`), but an AI retry is an exact instant (the
 * budget resets at the first instant of the UTC month, 9h earlier than the
 * start of that day in Tokyo, 8h later in Los Angeles). One millisecond
 * keeps the instant an instant.
 *
 * INTERIM: this relies on the readers' rule "midnight UTC = a whole day"
 * (`wholeDayOf`). Drop it once legacy whole-day holds are normalised to bare
 * dates and only a bare `YYYY-MM-DD` reads as a whole day (PR follow-up).
 */
export function aiRetryInstant(at: Date): Date {
  return at.getTime() % DAY_MS === 0 ? new Date(at.getTime() + 1) : at;
}

/**
 * How many of the run's latest turns IN A ROW the IS refused for AI
 * availability (`failureCode` read through `aiWaitOf`), the current one
 * included. Any other turn ends the row.
 */
export function aiRefusalsInARow(turns: readonly RunTurnRecord[]): number {
  let n = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i]!;
    if (t.outcome !== "failed" || !aiWaitOf([t.failureCode])) break;
    n++;
  }
  return n;
}

/**
 * What the pod's own pull of its AI availability says (`readPodAiAvailability`):
 *   - `unavailable`: a SUCCESSFUL pull reads AI unavailable, so the pull will
 *     see it come back (an `ai:available` hold can wait on it);
 *   - `available`: a successful pull reads AI available, so the IS knows
 *     something the pull does not;
 *   - `unknown`: no pull yet, the Control Plane has no door (CP #76 not on
 *     main), the last pull failed, or the read failed.
 */
export type PodAiPull = "unavailable" | "available" | "unknown";

/** The hold a refused AI turn records, its room notice and the notice's key. */
export interface AiTurnHold {
  hold: Hold;
  notice: string;
  /** One notice per run, state and resume: the re-hold of a new date says so. */
  noticeKey: string;
  /** The availability state. */
  kind: string;
  /** Who ends the wait. */
  wait: "payer" | "service";
  /** The session's block while it waits: a payer's has a door, a service's none. */
  block: SessionBlock;
}

/**
 * Pure: the hold a run whose Synap AI turn was REFUSED records, built the way
 * the check gate builds its own (`checkGatePause`, stage-gate.ts), and the
 * room notice from the one deck (`aiAvailabilityCopy`). `null` when the
 * refusal is not an AI availability state (a transient fault, a code nobody
 * classified, no code at all): the run fails as before.
 *   - A PAYER state (credits, plan, payment) waits on `ai:available` ONLY
 *     when a successful pull reads AI unavailable: that pull sees the payer
 *     act, and the hold resumes then (hold-resume `aiHoldMet`), with a review
 *     date after {@link AI_HOLD_PAYER_REVIEW_DAYS} days. Otherwise it retries
 *     on a date. With no pull (no Control Plane door yet), an `ai:available`
 *     hold would never resume; with a pull that reads AI available, it would
 *     be met at once and refused again on every tick.
 *   - A SERVICE state (the AI budget paused, the provider or the service
 *     down; the pod's own provider key included, which the pull cannot see
 *     fixed) resumes on a date.
 *   - The date: `retryAfterSeconds` when the IS states it, else the next UTC
 *     month for the monthly budget, else `JUDGE_RETRY_AFTER_MS` (the check
 *     gate's retry). From the {@link AI_HOLD_QUICK_RETRIES}th refusal in a
 *     row, at least {@link AI_HOLD_SLOW_RETRY_MS} away, and the notice says
 *     why.
 * Either way `on: external`, `ref: ai` ({@link AI_HOLD_REF}, which the
 * reapers spare) and `wake: true`: the resume wakes the run's holder
 * (`wakeSessionHolder`), which runs the next turn.
 */
export function aiTurnHold(p: {
  failure: IsFailureEnvelope | undefined;
  pull: PodAiPull;
  /** {@link aiRefusalsInARow}, this refusal included. */
  refusalsInARow?: number;
  now?: Date;
}): AiTurnHold | null {
  const code = p.failure?.code;
  const wait = aiWaitOf([code]);
  const refusal = resolveAiRefusal(
    code,
    p.failure?.action ?? null,
    p.failure?.ownKey ?? null
  );
  if (!wait || !refusal?.kind) return null;
  const now = p.now ?? new Date();
  const onAi = wait === "payer" && p.pull === "unavailable";
  const after = p.failure?.retryAfterSeconds;
  const quick = after
    ? new Date(now.getTime() + after * 1000)
    : refusal.kind === "budget_paused"
      ? nextUtcMonth(now)
      : new Date(now.getTime() + JUDGE_RETRY_AFTER_MS);
  const slowed =
    (p.refusalsInARow ?? 1) >= AI_HOLD_QUICK_RETRIES &&
    quick.getTime() - now.getTime() < AI_HOLD_SLOW_RETRY_MS;
  const retryAt = onAi
    ? null
    : slowed
      ? new Date(now.getTime() + AI_HOLD_SLOW_RETRY_MS)
      : quick;
  const copy = aiAvailabilityCopy(refusal, {
    resetsLabel:
      refusal.kind === "budget_paused" && retryAt
        ? formatAbsoluteDate(retryAt, now.getTime())
        : null,
  });
  const until: HoldUntil = retryAt
    ? { date: aiRetryInstant(retryAt).toISOString() }
    : { moves: HOLD_AI_MOVES };
  const next = retryAt
    ? `${slowed ? `AI refused this run ${p.refusalsInARow} times in a row, so it now tries again once a day. ` : ""}This run waits here and tries again by itself on ${formatDateTime(retryAt, now.getTime())}.`
    : "This run waits here and goes on by itself once AI is back.";
  return {
    hold: {
      on: "external",
      ref: AI_HOLD_REF,
      reason: copy?.title ?? null,
      until,
      wake: true,
      ...(retryAt
        ? {}
        : {
            reviewBy: new Date(
              now.getTime() + AI_HOLD_PAYER_REVIEW_DAYS * 24 * 3600_000
            ).toISOString(),
          }),
    },
    notice: copy ? `${copy.detail} ${next}` : next,
    noticeKey: `${refusal.kind}:${retryAt ? retryAt.toISOString() : HOLD_AI_MOVES}`,
    kind: refusal.kind,
    wait,
    block: {
      what: "ai_unavailable",
      why: { reason: copy?.title ?? "AI is not available." },
      fix:
        wait === "payer"
          ? {
              door: "target:open",
              label: copy?.cta ?? "Open credits",
              ref: "credits",
            }
          : null,
      liftedBy: wait === "payer" ? "payer" : "operator",
    },
  };
}

/** {@link PodAiPull}, read; a failed read is `unknown` (and logged). */
export async function readPodAiPull(
  log: Record<string, unknown>
): Promise<PodAiPull> {
  try {
    const { availability, sync } = await readPodAiAvailability();
    if (sync?.outcome !== "ok" || !availability) return "unknown";
    return availability.availableSince ? "available" : "unavailable";
  } catch (err) {
    logger.warn(
      { err, ...log },
      "run-turn-end: the pod's AI availability could not be read; the AI hold retries on a date"
    );
    return "unknown";
  }
}

/**
 * A run whose Synap AI turn was REFUSED because AI is not available WAITS
 * instead of failing (AI credits wave, decision a7bf6147: only the payer's
 * credits stop their AI, and a stop is a wait). The run stays live, the
 * session is paused by the system on the hold {@link aiTurnHold} builds, and
 * a notice says why in the room. The hold resumes through the hold-resume
 * worker (a date, or the pod's pull reading AI available), which wakes the
 * run's holder for its next turn.
 *
 * A PAYER wait shows in Needs you (decision 1ffcfb13): the pod's payers get
 * the `ai.unavailable` item with its way out ("Open credits"), the notice the
 * pull sends when it sees the same state (`notifyPayersOfAiRefusal`). Sent
 * here only when no successful pull already reads AI unavailable: then the
 * pull's own notice stands.
 *
 * `null` = not an availability refusal, or the session could not be held
 * (not active: closed, or paused by something else): the caller fails the run
 * as before. A report with no turn key that comes again while the session
 * stands held on AI answers `held`.
 */
async function holdRunOnAi(p: {
  run: RunRow;
  session: SessionRoom;
  failure: IsFailureEnvelope | undefined;
  turns: readonly RunTurnRecord[];
}): Promise<CompleteRunStatus | null> {
  if (!aiWaitOf([p.failure?.code])) return null;
  const log = { runId: p.run.id, sessionId: p.session.id };
  const pull = await readPodAiPull(log);
  const plan = aiTurnHold({
    failure: p.failure,
    pull,
    refusalsInARow: Math.max(1, aiRefusalsInARow(p.turns)),
  });
  if (!plan) return null;
  let paused = false;
  const owed: OwedEvent[] = [];
  try {
    // The pause and the session's block commit together.
    await db.transaction(async (tx) => {
      const { rows } = await setSessionStatus(tx, {
        sessionId: p.session.id,
        from: "active",
        to: "paused",
        actor: { kind: "system", userId: p.session.userId },
        reason: plan.hold.reason ?? "AI is not available.",
        hold: plan.hold,
        set: { updatedAt: new Date() },
      });
      paused = rows.length > 0;
      if (!paused) return;
      const blocked = await openSessionBlock(tx, {
        sessionId: p.session.id,
        block: plan.block,
        agentUserId: null,
        onePerWhat: true,
      });
      if (blocked) owed.push(blocked);
    });
    if (owed.length > 0) await dispatchOwed(owed);
  } catch (err) {
    logger.error(
      { err, ...log },
      "run-turn-end: the session could not be held on AI; the run fails as before"
    );
    return null;
  }
  if (!paused) {
    // A report with no turn key, again: the session stands held on AI.
    const [already] = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, p.session.id),
          sessionHeldOnAiWhere(focusSessions.id)
        )
      )
      .limit(1);
    return already ? "held" : null;
  }
  logger.info(
    { ...log, code: p.failure?.code, until: plan.hold.until },
    "run-turn-end: the run's AI turn was refused; the run waits on AI"
  );
  if (p.session.channelId) {
    try {
      await postChannelMessage({
        channelId: p.session.channelId,
        content: plan.notice,
        userId: p.session.userId,
        role: "system",
        idempotencyKey: `run-ai-held:${p.run.id}:${plan.noticeKey}`,
      });
    } catch (err) {
      logger.error(
        { err, ...log },
        "run-turn-end: the run waits on AI, but its notice could not be posted"
      );
    }
  }
  if (plan.wait === "payer" && pull !== "unavailable" && p.failure?.code) {
    try {
      // Loaded here, not at the top: the notifier pulls the notification
      // service and the pod-owner resolver into every importer of this file
      // (two suites that mock pod-owner without it broke on the static import).
      const { notifyPayersOfAiRefusal } =
        await import("../ai-availability/notify.js");
      await notifyPayersOfAiRefusal({
        code: p.failure.code,
        action: p.failure.action ?? null,
      });
    } catch (err) {
      logger.error(
        { err, ...log },
        "run-turn-end: the run waits on the payer, but the payers' notice could not be sent"
      );
    }
  }
  return "held";
}

/**
 * The words of the continuation notice: why the run goes on, and the stopped
 * turn's checkpoint as a fenced `run-checkpoint` JSON block — the records it
 * touched by FULL id and what it said was left. The next turn reads this
 * message, not the last turn's tool results.
 */
export function continuationNotice(p: {
  continuation: number;
  reason: RunStopReason | undefined;
  checkpoint: CompleteRunBody["checkpoint"];
  /** Set when the turn ended with stages left: the notice names them. */
  stages?: StagesLeft;
}): string {
  const head = p.stages
    ? `Automatic continuation ${p.continuation} of ${MAX_AUTO_CONTINUATIONS}: ` +
      `the last turn ended ${stoppedWhere(p.stages)}, but this run has ${stagesLeftWords(p.stages)} ` +
      `(${p.stages.left.map((s) => s.name).join(", ")}). ` +
      "Pick up from where it stopped; do not start over. " +
      "Finish the current stage, then move the run to its next stage (update_run), until its last stage is done."
    : `Automatic continuation ${p.continuation} of ${MAX_AUTO_CONTINUATIONS}: ` +
      `the last turn stopped at its ${stopLimitWords(p.reason)} before this run was finished. ` +
      "Pick up from where it stopped; do not start over.";
  if (!p.checkpoint) return head;
  return (
    `${head} Its checkpoint follows: the records it already touched, by full ` +
    "id (use these ids as they are; never search for them again), and what it " +
    "said was left.\n\n```run-checkpoint\n" +
    JSON.stringify(p.checkpoint, null, 2) +
    "\n```"
  );
}

/**
 * The checkpoint as TURN CONTEXT entries (the bounded bag the IS shows the
 * agent as reference data, never as anyone's words): the records' full ids,
 * 12 per entry, and what was left, cut to one entry. PURE. Bounded by
 * construction: at most `CHECKPOINT_MAX_RECORDS` uuids (5 entries) and one
 * 400-char string, inside `TurnContextSchema`'s 20 entries and 8,000 chars.
 */
export function checkpointTurnEntries(
  checkpoint: NonNullable<CompleteRunBody["checkpoint"]>
): TurnContextEntry[] {
  const entries: TurnContextEntry[] = [
    {
      key: "run.continue",
      value:
        "The person approved continuing this run. Pick up where the stopped " +
        "turn left off: the records it already touched are listed by full id " +
        "(use them as they are; never search for them again).",
    },
  ];
  const ids = checkpoint.records.map((r) => r.id);
  for (let i = 0; i < ids.length; i += TURN_CONTEXT_MAX_ARRAY_ITEMS) {
    entries.push({
      key: `run.checkpoint.ids.${i / TURN_CONTEXT_MAX_ARRAY_ITEMS + 1}`,
      value: ids.slice(i, i + TURN_CONTEXT_MAX_ARRAY_ITEMS),
    });
  }
  if (checkpoint.left) {
    entries.push({
      key: "run.checkpoint.left",
      value: checkpoint.left.slice(0, TURN_CONTEXT_MAX_STRING_LENGTH),
    });
    if (checkpoint.left.length > TURN_CONTEXT_MAX_STRING_LENGTH) {
      entries.push({ key: "run.checkpoint.leftTruncated", value: true });
    }
  }
  return entries;
}

/**
 * What a person's answer in a session room wakes. `none`: no live run, the
 * normal agent. `failed`: the live-run lookup failed (logged); the wake still
 * happens, with no run profile. `found`: a run turn, with the run's declared
 * tools and, for a YES to "Keep the run going", the checkpoint as turn context.
 */
export type RunTurnForAnswer =
  | { liveRun: "none" | "failed" }
  | {
      liveRun: "found";
      run: RunToolProfile;
      turnContext?: { entries: TurnContextEntry[] };
    };

/**
 * The run turn a person's answer starts in a LIVE run's room
 * (`session-answer.ts` wake): the run's declared tools, from the same resolver
 * as the kickoff and the automatic continuation, and, when the answer is YES to
 * "Keep the run going", the last stopped turn's checkpoint. The checkpoint is
 * model-written text: it travels as turn context, never inside the person's
 * message.
 */
export async function runTurnForAnswer(p: {
  sessionId: string;
  userId: string;
  slotLabel?: string | null;
  /** The answer was a confirmed YES (a `confirm` value with `confirmed: true`). */
  approved: boolean;
  /** The answer's typed value: a stage-end ask's chosen option rides on. */
  value?: SlotAnswerValue;
}): Promise<RunTurnForAnswer> {
  let live: { id: string; playbookId: string; workspaceId: string | null };
  try {
    const [row] = await db
      .select({
        id: playbookRuns.id,
        playbookId: playbookRuns.playbookId,
        workspaceId: playbookRuns.workspaceId,
      })
      .from(playbookRuns)
      .where(
        and(
          eq(playbookRuns.sessionId, p.sessionId),
          liveRunStatusWhere(playbookRuns.status)
        )
      )
      .orderBy(desc(playbookRuns.startedAt))
      .limit(1);
    if (!row) return { liveRun: "none" };
    live = row;
  } catch (err) {
    logger.error(
      { err, sessionId: p.sessionId },
      "run-turn-end: the session's live run could not be read — the answer wakes the agent with no run profile"
    );
    return { liveRun: "failed" };
  }
  const run = await resolveRunToolProfile({
    playbookId: live.playbookId,
    workspaceId: live.workspaceId ?? null,
    userId: p.userId,
    sessionId: p.sessionId,
  });
  const continues =
    p.approved &&
    normalizeExpectedLabel(p.slotLabel) ===
      normalizeExpectedLabel(RUN_CONTINUE_SLOT_LABEL);
  if (!continues) {
    // An answer to a stage-end ask the pod raised: the run goes on from the
    // next stage (`stage-end-ask.ts`). Best effort: a failed read wakes the
    // run turn without it, and says so.
    try {
      const session = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, p.sessionId),
        columns: { metadata: true, stages: true },
      });
      const entries = await stageAskTurnEntries({
        runId: live.id,
        sessionStages: session?.stages,
        raised: readRunTurns(session?.metadata, live.id).stageAsks ?? [],
        slotLabel: p.slotLabel,
        ...(p.value ? { value: p.value } : {}),
      });
      if (entries.length > 0) {
        return { liveRun: "found", run, turnContext: { entries } };
      }
    } catch (err) {
      logger.error(
        { err, sessionId: p.sessionId, runId: live.id },
        "run-turn-end: the stage-end ask's next stage could not be read — the run turn goes on without it"
      );
      return {
        liveRun: "found",
        run,
        turnContext: {
          entries: [{ key: "run.stageAsk.read", value: "failed" }],
        },
      };
    }
    return { liveRun: "found", run };
  }
  try {
    const session = await db.query.focusSessions.findFirst({
      where: eq(focusSessions.id, p.sessionId),
      columns: { metadata: true },
    });
    const checkpoint = readRunTurns(session?.metadata, live.id).lastCheckpoint;
    return {
      liveRun: "found",
      run,
      ...(checkpoint
        ? { turnContext: { entries: checkpointTurnEntries(checkpoint) } }
        : {}),
    };
  } catch (err) {
    logger.error(
      { err, sessionId: p.sessionId, runId: live.id },
      "run-turn-end: the run's checkpoint could not be read — the run turn goes on without it, and the agent is told"
    );
    return {
      liveRun: "found",
      run,
      turnContext: {
        entries: [{ key: "run.checkpoint.read", value: "failed" }],
      },
    };
  }
}

/**
 * A YES to "Keep the run going" on a run a gate refused never wakes its
 * agent (root causes ed69d327: each Yes bought one more turn into the same
 * refusal). When the session's live run was refused in its last turn or
 * since (`endIfRefused`, a person's run), it ends `failed` (`access_refused`)
 * here, and the room says what to allow. `true` ⇒ the run ended refused (or
 * was settled meanwhile): the answer wakes nobody. Any other answer, or a
 * read that fails, answers `false` and the answer wakes as before.
 */
export async function endRefusedRunOnKeepGoing(p: {
  sessionId: string;
  slotLabel?: string | null;
  /** The answer was a confirmed YES. */
  approved: boolean;
}): Promise<boolean> {
  if (
    !p.approved ||
    normalizeExpectedLabel(p.slotLabel) !==
      normalizeExpectedLabel(RUN_CONTINUE_SLOT_LABEL)
  ) {
    return false;
  }
  try {
    const [run] = await db
      .select()
      .from(playbookRuns)
      .where(
        and(
          eq(playbookRuns.sessionId, p.sessionId),
          liveRunStatusWhere(playbookRuns.status)
        )
      )
      .orderBy(desc(playbookRuns.startedAt))
      .limit(1);
    if (!run) return false;
    const session = await db.query.focusSessions.findFirst({
      columns: { id: true, userId: true, channelId: true, metadata: true },
      where: eq(focusSessions.id, p.sessionId),
    });
    if (!session) return false;
    const refused = await refusalsThatCount({
      run,
      unattended: false,
      turns: readRunTurns(session.metadata, run.id).turns,
    });
    if (refused.length === 0) return false;
    // Refused: the answer wakes nobody, even when the run cannot be ended
    // here (a turn would only hit the same refusal); the reaper settles it.
    try {
      await endFailedRun({
        run,
        session,
        reason: "access_refused",
        turnRef: "keep-going",
        refused,
      });
    } catch (err) {
      logger.error(
        { err, runId: run.id, sessionId: p.sessionId },
        "run-turn-end: a refused run could not be ended on a YES to keep it going; the answer wakes nobody"
      );
    }
    return true;
  } catch (err) {
    logger.error(
      { err, sessionId: p.sessionId },
      "run-turn-end: a YES to keep the run going could not read the live run; the answer wakes the agent"
    );
    return false;
  }
}

/** The continuation: a pod notice in the room, dispatched as the next turn. */
async function continueRun(p: {
  run: RunRow;
  session: SessionRoom;
  agentType: string;
  continuation: number;
  /** The turn's id for idempotency (see `settleRunTurnEnd`). */
  turnRef: string;
  cause: StopCause;
  checkpoint: CompleteRunBody["checkpoint"];
}): Promise<boolean> {
  if (!p.session.channelId) return false;
  const content = continuationNotice({
    continuation: p.continuation,
    reason: p.cause.kind === "limit" ? p.cause.reason : undefined,
    checkpoint: p.checkpoint,
    ...(p.cause.kind === "stages_left" ? { stages: p.cause.stages } : {}),
  });
  // The continuation is a run turn too: the same declared tools as the
  // kickoff (founder, 2026-11-05). Never throws (a failed read says so).
  const run = p.run.playbookId
    ? await resolveRunToolProfile({
        playbookId: p.run.playbookId,
        workspaceId: p.run.workspaceId ?? null,
        userId: p.session.userId,
        sessionId: p.session.id,
      })
    : undefined;
  try {
    // A POD notice (role system), not the person speaking: nobody typed this.
    const posted = await postChannelMessage({
      channelId: p.session.channelId,
      content,
      userId: p.session.userId,
      role: "system",
      idempotencyKey: `run-continue:${p.run.id}:${p.turnRef}`,
    });
    if (posted.ackState === "duplicate-ignored") return true;
    return await triggerAutoRespond({
      channelId: p.session.channelId,
      userMessageId: posted.messageId,
      content,
      sourceUserId: p.session.userId,
      focusSessionId: p.session.id,
      agentType: p.agentType,
      run,
    });
  } catch (err) {
    logger.error(
      { err, runId: p.run.id, sessionId: p.session.id },
      "run-turn-end: the automatic continuation could not be dispatched"
    );
    return false;
  }
}

/**
 * The ask: declare the decision slot (fresh — an earlier round's slot is
 * replaced, as the agent-approval card does), then hand it to the person
 * through the ONE hand-over door. With the turn's agent known, as an agent
 * QUESTION in the room (the answer then wakes that agent); without one,
 * directly through `blockExpectedOutput`. `true` iff the slot is now the
 * person's.
 */
async function askToKeepGoing(p: {
  run: RunRow;
  session: SessionRoom;
  askingAgentUserId: string | null;
  stops: number;
  turnRef: string;
  cause: StopCause;
}): Promise<boolean> {
  // Said once: the facts are the slot's `why`, the question is the prompt.
  // The room post carries both, as a message reads.
  const staged = p.cause.kind === "stages_left" ? p.cause.stages : null;
  const facts = staged
    ? `The run stopped ${stoppedWhere(staged)}, with ${stagesLeftWords(staged)} ` +
      `(it continued on its own ${MAX_AUTO_CONTINUATIONS} times).`
    : p.cause.kind === "no_effect"
      ? NO_EFFECT_FACTS
      : `This run stopped before it was finished ${p.stops} times ` +
        `(the last turn hit its ${stopLimitWords(p.cause.kind === "limit" ? p.cause.reason : undefined)}; ` +
        `it continued on its own ${MAX_AUTO_CONTINUATIONS} times).`;
  const prompt = staged
    ? `Continue ${staged.at ? `at ${staged.at.name}` : `from ${staged.left[0]!.name}`}?`
    : "Keep it going?";
  const question = `${facts} ${prompt}`;
  const ask: SlotAsk = {
    mode: "confirm",
    prompt,
    // Closed: only a typed no stops the continuation (`said.type === "confirm"`).
    allowOther: false,
    // The answer wakes the asking agent (`session-answer.ts`): it is the one
    // that goes on or stops.
    yes: { description: "The agent picks up where it stopped" },
    no: { description: "The agent is told to stop" },
  };
  return raiseRunAsk({
    runId: p.run.id,
    session: p.session,
    askingAgentUserId: p.askingAgentUserId,
    slot: {
      kind: "decision",
      label: RUN_CONTINUE_SLOT_LABEL,
      status: "pending",
      // What the answer unblocks (decision E): the room question is refused
      // for a slot that does not say it.
      unblocks: staged
        ? `The run goes on ${staged.at ? `at ${staged.at.name}` : `from ${staged.left[0]!.name}`}`
        : "The run goes on",
    } satisfies ExpectedOutput,
    blockedReason: "decision",
    why: facts,
    question,
    ask,
    idempotencyKey: `run-ask:${p.run.id}:${p.turnRef}`,
  });
}

/**
 * The turn's `firstCall.guidance`, filled by the POD from what the run
 * stamped on its definition snapshot (`recordRunGuidance`): the refs of the
 * rules it used. The IS never has to report them, and the pod's stamp wins
 * over anything it sent. Best effort: an unreadable or absent stamp leaves
 * the body as it came, never failing the turn's report.
 */
async function withStampedGuidance(
  runId: string,
  body: CompleteRunBody
): Promise<CompleteRunBody> {
  const firstCall = body.turn?.firstCall;
  if (!body.turn || !firstCall) return body;
  try {
    const [row] = await db
      .select({ snapshot: playbookRuns.definitionSnapshot })
      .from(playbookRuns)
      .where(eq(playbookRuns.id, runId))
      .limit(1);
    const stamp = stampedGuidanceOf(row?.snapshot);
    if (stamp?.status !== "ok" || stamp.used.length === 0) return body;
    const refs = stamp.used
      .map((u) => (typeof u.ref === "string" ? u.ref.slice(0, 160) : ""))
      .filter(Boolean)
      .slice(0, FIRST_CALL_GUIDANCE_MAX);
    if (refs.length === 0) return body;
    return {
      ...body,
      turn: { ...body.turn, firstCall: { ...firstCall, guidance: refs } },
    };
  } catch (err) {
    logger.warn(
      { err, runId },
      "run-turn-end: reading the run's guidance stamp failed (non-fatal)"
    );
    return body;
  }
}

/**
 * A run with no stages whose turn completed is done: close its session now,
 * through the ONE close door, unless something in it waits on the person
 * (`closeStagelessRunSessionAtTurnEnd`, founder 9 Nov 2026). Best effort: the
 * run is already completed and the hourly sweep closes the session anyway, so
 * a failed close is logged, never a failed turn report.
 */
async function closeOneTurnRun(sessionId: string): Promise<void> {
  try {
    await closeStagelessRunSessionAtTurnEnd(sessionId);
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "run-turn-end: closing the one-turn run's session failed (the hourly sweep retries)"
    );
  }
}

/**
 * Where a staged run stands when its turn reports `completed` (wave 0, plan
 * 7d71ddcc — see the file header):
 *   - `none`: nothing keeps the run from completing, as before — no declared
 *     stages, its last stage reached (`stages-left.ts`), a session that
 *     already ended, a run with no tool to advance its stage (`update_run`,
 *     read off its frozen definition as `resolveRunToolProfile` reads the
 *     live one: a short run cannot move its stage, so asking it to would
 *     loop), or the person answered NO (or refused) "Keep the run going";
 *   - `waits`: the session is not active (paused at a gate or on a hold,
 *     forming, scheduled, stale), or the session already waits on the person
 *     (`focusSessionWaitsOnPersonWhere`), whoever started the run (ticket
 *     200521: two continuations, then a second ask beside the real one;
 *     founder decision 4 Dec 2026 extends it to an automation's run, so E3
 *     holds only for runs with nobody to wait on). Something other than
 *     this turn moves it
 *     next, so the run stays LIVE; the reaper parks it `waiting_on_you` while
 *     the session waits on the person. A read that failed lands here too:
 *     never a false `completed`;
 *   - `stages_left`: an active session whose run has not reached its last
 *     stage. Never throws.
 */
async function stagesAtTurnEnd(
  run: RunRow,
  sessionId: string
): Promise<
  | { kind: "none" }
  | { kind: "waits" }
  | { kind: "stages_left"; stages: StagesLeft }
> {
  try {
    const [session] = await db
      .select({
        status: focusSessions.status,
        currentStage: focusSessions.currentStage,
        stages: focusSessions.stages,
        expectedOutputs: focusSessions.expectedOutputs,
        waitsOnPerson: drizzleSql<boolean>`${focusSessionWaitsOnPersonWhere()}`,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .limit(1);
    const [row] = await db
      .select({
        executor: playbookRuns.executor,
        snapshot: playbookRuns.definitionSnapshot,
      })
      .from(playbookRuns)
      .where(eq(playbookRuns.id, run.id))
      .limit(1);
    if (!session || !row) return { kind: "none" };
    if (isTerminalSessionStatus(session.status)) return { kind: "none" };
    // The stages this run follows: its frozen definition, else the session's
    // (as `stage-end-ask.ts` reads them).
    const snap = (row.snapshot ?? {}) as { stages?: unknown; tools?: unknown };
    const stages =
      Array.isArray(snap.stages) && snap.stages.length > 0
        ? snap.stages
        : session.stages;
    const left = stagesLeft(stages, session.currentStage);
    if (!left) return { kind: "none" };
    const runClass = runClassOf({ executor: row.executor, stages });
    const canAdvance =
      runClass !== "one-shot" &&
      runTurnToolNames(
        runClass,
        activeToolsList(
          readToolsList(snap.tools),
          stages,
          session.currentStage ?? null
        )
      ).includes("update_run");
    if (!canAdvance) return { kind: "none" };
    const keepGoing = (
      (session.expectedOutputs as ExpectedOutput[] | null) ?? []
    ).find(
      (o) =>
        normalizeExpectedLabel(o?.label) ===
        normalizeExpectedLabel(RUN_CONTINUE_SLOT_LABEL)
    );
    const said = keepGoing?.answer?.value;
    if (
      said &&
      ((said.type === "confirm" && !said.confirmed) || isDeclinedValue(said))
    ) {
      return { kind: "none" };
    }
    if (session.status !== "active") return { kind: "waits" };
    // A session that already waits on the person (a slot owed, a question
    // open, a gate pending), whoever started its run: their answer wakes it,
    // so a continuation would only re-read and wait, then ask a second
    // question or end the run under the open ask (founder, 4 Dec 2026).
    if (session.waitsOnPerson === true) return { kind: "waits" };
    return { kind: "stages_left", stages: left };
  } catch (err) {
    logger.error(
      { err, runId: run.id, sessionId },
      "run-turn-end: where the staged run stands could not be read; the run stays live"
    );
    return { kind: "waits" };
  }
}

/**
 * A stop, settled: the run stays LIVE while it continues on its own (up to
 * {@link MAX_AUTO_CONTINUATIONS} times), then the person is asked; with no
 * person in the loop it ends with a notice instead. A stop the IS reported
 * (its token budget, its step limit) and a completed turn with stages left
 * take this ONE path; only the words differ (`cause`).
 */
async function settleStop(p: {
  run: RunRow;
  session: SessionRoom;
  body: CompleteRunBody;
  askingAgentUserId: string | null;
  decision: ReturnType<typeof nextAfterStop>;
  state: RunTurnsState;
  unattended: boolean;
  cause: StopCause;
}): Promise<CompleteRunStatus> {
  const { run, session, body, decision, state, unattended, cause } = p;
  // Idempotency for the room posts: the IS's turn id, else (an older IS) the
  // stop count — which a retried report re-increments, so only `turnKey`
  // makes a retry recognisable.
  const turnRef = body.turnKey ?? String(state.stops);
  // A gate refused this turn: neither a continuation nor an ask would get
  // past it (root causes ed69d327). The run ends saying what to allow.
  const refusedEnd = await endIfRefused({
    run,
    session,
    turnRef,
    unattended,
    turns: state.turns,
  });
  if (refusedEnd) return refusedEnd;
  if (decision.next === "continue") {
    if (run.status !== "running") {
      await applyRunCapture({ run, status: "running" });
    }
    const continued = await continueRun({
      run,
      session,
      agentType: body.agentType ?? "meta",
      continuation: decision.continuation,
      turnRef,
      cause,
      checkpoint: body.checkpoint,
    });
    if (continued) return "continued";
    // No person to ask: a continuation that could not be dispatched ends the
    // run now, instead of leaving it live for the reaper.
    if (unattended) {
      return endFailedRun({
        run,
        session,
        reason: "could_not_continue",
        turnRef,
      });
    }
  }
  if (unattended) {
    return endUnattendedRun({
      run,
      session,
      stops: state.stops,
      turnRef,
      cause,
    });
  }

  // Nothing done on the same stage since the person's last Yes: another ask
  // would only buy the same turns (session 1109d06b). The run ends stuck.
  if (cause.kind === "stages_left") {
    const stuck = await stuckSinceLastYes({
      run,
      session,
      state,
      stages: cause.stages,
    });
    if (stuck) {
      return endFailedRun({ run, session, reason: "stuck", turnRef, stuck });
    }
  }

  const asked = await askToKeepGoing({
    run,
    session,
    askingAgentUserId: p.askingAgentUserId,
    stops: state.stops,
    turnRef,
    cause,
  });
  if (asked) {
    await resetAfterAsk(
      session.id,
      run.id,
      cause.kind === "stages_left" ? (cause.stages.at?.key ?? null) : undefined
    );
    const parked = await applyRunCapture({ run, status: "waiting_on_you" });
    if (parked) return "waiting_on_you";
  }
  // Neither continued nor asked: nothing will move this run again, so it
  // ends now instead of waiting for the reaper.
  return endFailedRun({ run, session, reason: "could_not_continue", turnRef });
}

/** Where the turn before this one ended, else the run's start. */
function previousTurnEnd(
  run: RunRow,
  turns: RunTurnRecord[] | undefined
): Date | null {
  const previous = turns && turns.length > 1 ? turns[turns.length - 2] : null;
  return previous ? new Date(previous.at) : (run.startedAt ?? null);
}

/**
 * Write or clear the ledger's pending judgment under the session row lock.
 * Clearing answers whether THIS caller took it (`expect`): one settles it.
 */
async function writeEffectPending(
  sessionId: string,
  runId: string,
  next: RunTurnsState["effectPending"] | null,
  expect?: string
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ metadata: focusSessions.metadata })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .for("update");
    if (!locked) return false;
    const state = readRunTurns(locked.metadata, runId);
    if (expect !== undefined && state.effectPending?.turnKey !== expect) {
      return false;
    }
    const { effectPending: _was, ...rest } = state;
    await tx
      .update(focusSessions)
      .set({
        metadata: mergeSessionMetadata({
          [RUN_TURNS_META_KEY]: next ? { ...rest, effectPending: next } : rest,
        }),
      })
      .where(eq(focusSessions.id, sessionId));
    return true;
  });
}

/** A completed turn's run, settled on the pod's judgment of what it did. */
async function settleOnEffect(p: {
  effect: Exclude<TurnEffect, "pending">;
  run: RunRow;
  session: SessionRoom;
  askingAgentUserId: string | null;
  unattended: boolean;
  stops: number;
  turnRef: string;
  /** The run's turn ledger, this turn's record last ({@link endIfRefused}). */
  turns: RunTurnRecord[] | undefined;
}): Promise<CompleteRunStatus> {
  // Nobody watches it, and a gate refused what it needed: it could not do
  // its work, whatever its turn wrote (`endIfRefused`, whose Allow widens the
  // key and its agent's limit: 21c5b6, 2d35c3). A person's run that did its
  // last stage completes: only a turn that would be continued or asked
  // about stops on a refusal (`settleStop`, `settleNoEffect`).
  if (p.unattended) {
    const refusedEnd = await endIfRefused(p);
    if (refusedEnd) return refusedEnd;
  }
  if (p.effect === "no_effect") return settleNoEffect(p);
  const updated = await applyRunCapture({ run: p.run, status: "completed" });
  if (!updated) return "no-running-run";
  await closeOneTurnRun(p.session.id);
  return "completed";
}

/**
 * A run turn's reply was saved (`run-turn-persisted.ts`, @synap/jobs): the
 * turn whose judgment waited on it is judged now, once.
 */
export async function settleRunTurnPersisted(p: {
  sessionId: string;
  userMessageId: string;
}): Promise<CompleteRunStatus | "nothing"> {
  const session = await db.query.focusSessions.findFirst({
    columns: {
      id: true,
      userId: true,
      channelId: true,
      metadata: true,
      origin: true,
    },
    where: eq(focusSessions.id, p.sessionId),
  });
  if (!session) return "nothing";
  const [run] = await db
    .select()
    .from(playbookRuns)
    .where(
      and(
        eq(playbookRuns.sessionId, p.sessionId),
        liveRunStatusWhere(playbookRuns.status)
      )
    )
    .orderBy(desc(playbookRuns.startedAt))
    .limit(1);
  if (!run) return "nothing";
  const state = readRunTurns(session.metadata, run.id);
  const pending = state.effectPending;
  if (pending?.turnKey !== p.userMessageId) return "nothing";
  if (!(await writeEffectPending(session.id, run.id, null, pending.turnKey))) {
    return "nothing";
  }
  const effect = await judgeTurnEffect({
    runId: run.id,
    sessionId: session.id,
    definitionSnapshot: run.definitionSnapshot,
    turnKey: pending.turnKey,
    since: previousTurnEnd(run, state.turns),
  });
  return settleOnEffect({
    effect: effect === "pending" ? "no_effect" : effect,
    run,
    session,
    askingAgentUserId: pending.askingAgentUserId,
    unattended: hasNoPersonInTheLoop(session),
    stops: state.stops,
    turnRef: pending.turnKey,
    turns: state.turns,
  });
}

/**
 * A completed turn that did nothing never completes the run. With nobody in
 * the loop it ends `failed` (`no_effect`, counted by its automation's
 * breakers); a person in the loop is asked whether it keeps going, and the
 * run waits on them.
 */
async function settleNoEffect(p: {
  run: RunRow;
  session: SessionRoom;
  askingAgentUserId: string | null;
  unattended: boolean;
  stops: number;
  turnRef: string;
  turns: RunTurnRecord[] | undefined;
}): Promise<CompleteRunStatus> {
  if (!p.unattended) {
    // A turn a gate refused is never asked "Keep it going?" (ed69d327).
    const refusedEnd = await endIfRefused(p);
    if (refusedEnd) return refusedEnd;
    const asked = await askToKeepGoing({
      run: p.run,
      session: p.session,
      askingAgentUserId: p.askingAgentUserId,
      stops: p.stops,
      turnRef: p.turnRef,
      cause: { kind: "no_effect" },
    });
    if (asked) {
      await resetAfterAsk(p.session.id, p.run.id);
      const parked = await applyRunCapture({
        run: p.run,
        status: "waiting_on_you",
      });
      if (parked) return "waiting_on_you";
    }
  }
  return endFailedRun({
    run: p.run,
    session: p.session,
    reason: "no_effect",
    turnRef: p.turnRef,
  });
}

/** Settle one IS turn's end on the session's live run. */
export async function settleRunTurnEnd(p: {
  run: RunRow;
  session: SessionRoom;
  body: CompleteRunBody;
  /** The agent from the request's VERIFIED auth context, if any. */
  askingAgentUserId: string | null;
}): Promise<CompleteRunStatus> {
  const { run, session } = p;
  const body = await withStampedGuidance(run.id, p.body);
  const recorded = await recordTurnEnd(session.id, run.id, body);

  // Completing is idempotent (only a LIVE run completes), so a retried
  // `completed` report still settles a run its first attempt failed to.
  if (body.outcome === "completed") {
    // A retried report of a turn whose end already parked the run on the
    // person (a stage-end ask) never completes it under them.
    if (recorded?.duplicate && run.status === "waiting_on_you") {
      return "duplicate";
    }
    // A step held by another agent, or waiting on a child run or on tools,
    // is not Synap AI's to finish: its turn simply ends and the run stays
    // live (runner engine spec 7111934d §3.4). Without this, the first
    // hand-off of a Synap AI run would end the whole run. Checked before the
    // stage-end ask: a step someone else holds has not ended.
    const { stageIsAway } = await import("../playbooks/stage-runner.js");
    if (await stageIsAway(session.id)) {
      if (run.status !== "running") {
        await applyRunCapture({ run, status: "running" });
      }
      return "left_running";
    }
    // A staged run whose stage declares an ask: the POD raises it and the
    // run waits for the answer instead of completing (`stage-end-ask.ts`).
    const staged = await settleStageEndAsk({
      run,
      session,
      askingAgentUserId: p.askingAgentUserId,
      raised: recorded?.state.stageAsks ?? [],
    });
    if (staged === "waiting_on_you") return "waiting_on_you";
    if (staged === "left_running") {
      if (run.status !== "running") {
        await applyRunCapture({ run, status: "running" });
      }
      return "left_running";
    }
    // A staged run with stages left is not done: its turn's end is a STOP
    // (`stagesAtTurnEnd`), never the run's completion.
    const stand = await stagesAtTurnEnd(run, session.id);
    if (stand.kind === "waits") {
      if (run.status !== "running") {
        await applyRunCapture({ run, status: "running" });
      }
      return "left_running";
    }
    if (stand.kind === "stages_left") {
      const stop = await recordStagesLeftStop(session.id, run.id, body.turnKey);
      if (!stop) return "left_running";
      if (stop.duplicate) return "duplicate";
      return settleStop({
        run,
        session,
        body,
        askingAgentUserId: p.askingAgentUserId,
        decision: stop.decision,
        state: stop.state,
        unattended: stop.unattended,
        cause: { kind: "stages_left", stages: stand.stages },
      });
    }
    const judge = () =>
      judgeTurnEffect({
        runId: run.id,
        sessionId: session.id,
        definitionSnapshot: run.definitionSnapshot,
        turnKey: body.turnKey,
        since: previousTurnEnd(run, recorded?.state.turns),
      });
    let effect = await judge();
    if (effect === "pending" && body.turnKey) {
      // Its reply lands after this report: judged when it does. Judged again
      // here once marked, in case it landed meanwhile; one of the two takes it.
      await writeEffectPending(session.id, run.id, {
        turnKey: body.turnKey,
        askingAgentUserId: p.askingAgentUserId,
      });
      effect = await judge();
      if (
        effect === "pending" ||
        !(await writeEffectPending(session.id, run.id, null, body.turnKey))
      ) {
        return "left_running";
      }
    }
    return settleOnEffect({
      effect: effect === "pending" ? "no_effect" : effect,
      run,
      session,
      askingAgentUserId: p.askingAgentUserId,
      unattended: recorded?.unattended ?? false,
      stops: recorded?.state.stops ?? 0,
      turnRef: body.turnKey ?? String(recorded?.state.turns.length ?? 0),
      turns: recorded?.state.turns,
    });
  }

  // Failing is idempotent like completing (only a LIVE run fails, and the
  // notice is keyed by the turn), so a retried report settles what its first
  // attempt could not.
  if (body.outcome === "failed") {
    // An AI refusal (out of credits, the AI budget paused...) is a wait,
    // not a failure: the run stays live and its session is held on AI. A
    // retried report of a turn already settled holds nothing again (the
    // session may have resumed since), as a retried stop.
    if (aiWaitOf([body.failure?.code])) {
      if (recorded?.duplicate) return "duplicate";
      const held = await holdRunOnAi({
        run,
        session,
        failure: body.failure,
        turns: recorded?.state.turns ?? [],
      });
      if (held) return held;
    }
    return endFailedRun({
      run,
      session,
      reason: isRunTurnFailureReason(body.reason) ? body.reason : "turn_error",
      turnRef: body.turnKey ?? String(recorded?.state.turns.length ?? 0),
      modelAnswered: Boolean(body.turn?.firstCall || body.turn?.model),
    });
  }

  // Stopped (budget or step limit): the run stays LIVE whatever happens
  // below — even when the turn could not be recorded (row gone mid-call).
  if (recorded?.duplicate) return "duplicate";
  if (!recorded?.decision) return "left_running";
  return settleStop({
    run,
    session,
    body,
    askingAgentUserId: p.askingAgentUserId,
    decision: recorded.decision,
    state: recorded.state,
    unattended: recorded.unattended,
    cause: {
      kind: "limit",
      reason: isRunStopReason(body.reason) ? body.reason : undefined,
    },
  });
}
