/**
 * capture-degraded-guidance — what an AGENT is told when structuring degraded.
 *
 * ── THE INCIDENT ────────────────────────────────────────────────────────────
 * On any structuring failure the Intelligence Service returns HTTP 200 carrying
 * the user's raw text as a single note entity, flagged `degraded: true` +
 * `degradedReason`; the pod builds its own equivalent after bounded retry
 * (`buildDegradedCaptureFallback`). Relay, the CLI and Raycast all SURVIVE this
 * because they render that payload. Every AGENT door dropped it: the Hub REST
 * 200 returned the payload with no `status` and no `nextStep`, and the
 * `message.interpret` verb returned `{ status:"no_proposal", entityCount: 0 }`
 * while holding the note in its hand. A live agent read that as "nothing was
 * written" and stopped. It behaved correctly given what it was told.
 *
 * ── WHY THIS IS NOT A THIRD COPY TABLE ──────────────────────────────────────
 * `@synap-core/capture-pipeline`'s `describeDegradedReason` is the canonical
 * table of USER-FACING copy (title + detail), and `synap-cli` carries a
 * verbatim-pinned mirror of its `title` half because the CLI is a separate pnpm
 * workspace. `synap-backend` can reach NEITHER — both live outside this repo.
 *
 * The answer is NOT to copy the prose a third time. This module holds no
 * per-reason sentence at all: it maps each reason to its PERMANENCE CLASS and
 * builds the message from the class plus the raw reason token, echoed verbatim.
 * There is nothing here that can drift from the app's copy, because there is
 * nothing here that restates it. An agent needs the machine token and whether
 * retrying can possibly help; a human needs the sentence. Different audiences,
 * different artifacts.
 *
 * ── WHY PERMANENCE IS THE AXIS ──────────────────────────────────────────────
 * `vision_provider_not_configured` reported as "temporarily unavailable" is the
 * exact defect `__tripwires__/capture-degraded-reason-door-parity.test.ts` was
 * written for: a PERMANENT configuration state told to a caller as an outage
 * tells it to retry forever. So no message on any branch may say "temporarily"
 * unless the class actually is transient — and an UNKNOWN reason must never be
 * guessed into the transient bucket, which is where a hardcoded string puts it.
 */

import type { IsFailureAction } from "@synap-core/types";
import {
  describeAiFailure,
  type AiFailureClass,
} from "../../utils/ai-failure.js";
import {
  AI_UNAVAILABLE_CODES,
  aiAvailabilityCopy,
  resolveAiFailureState,
  resolveAiRefusal,
} from "@synap-core/types/ai-availability";

/**
 * How a degraded reason behaves under retry.
 *
 * - `configuration` — the pod is missing a capability or a credential. A
 *   permanent state until an operator changes it; retrying never helps.
 * - `input` — the input itself could not be read (a scan with no text layer, a
 *   type nothing handles, bytes that never arrived). Retrying the SAME input
 *   never helps; a different input may.
 * - `transient` — a genuine hiccup upstream. Retrying may succeed.
 * - `budget` — the Intelligence Service refused the call because its monthly
 *   LLM token budget is spent. Retrying NOW never helps, but it is not
 *   permanent either: it frees when the month rolls over or an operator raises
 *   the budget. Folding it into `unknown` told an agent "may be permanent"
 *   about a state with a named cause and a named fix.
 * - `availability` — the Intelligence Service refused the call for an AI
 *   availability state of this pod (credits, plan, payment, a provider or
 *   service state): the reason is the IS's refusal code. Retrying never helps
 *   until AI is available again; the words are the copy deck's.
 * - `unknown` — the reason is not one this pod has been taught, or the IS said
 *   nothing at all. Explicitly NOT a synonym for `transient`: claiming a
 *   reason we do not understand is temporary is the defect this module exists
 *   to prevent.
 */
export type DegradedPermanence =
  | "configuration"
  | "input"
  | "transient"
  | "budget"
  | "availability"
  | "unknown";

/** Missing capability or credential — an operator must act. */
const CONFIGURATION_REASONS = new Set([
  "vision_provider_not_configured",
  "transcription_provider_not_configured",
  "is_auth_error",
]);

/** The input could not be read. Retrying the same bytes changes nothing. */
const INPUT_REASONS = new Set([
  "pdf_scanned_needs_ocr",
  "pdf_missing_binary",
  "image_missing_binary",
  "audio_missing_binary",
  "docx_missing_binary",
  "docx_empty",
  "html_empty",
  "unsupported_type",
  // The pod's own: a photo in a format the image model does not read (AVIF,
  // HEIC), told by its bytes (`capture-file-media.ts`).
  "image_format_not_read",
  // The pod's own: a file sent into an import run is kept as the run's
  // source, not read (`import/import-run-attachment.ts`).
  "import_attachment_kept",
]);

/** Reachable but did not return a usable structure — worth another attempt. */
const TRANSIENT_REASONS = new Set([
  "is_invalid_response",
  // A CONFIGURED vision provider failed (bad key, unfunded, outage) — not the
  // configuration state `vision_provider_not_configured`.
  "vision_provider_failed",
  // Same for a CONFIGURED transcription provider (Groq/OpenAI Whisper).
  "transcription_provider_failed",
]);

/**
 * The IS token budget refused the call. `llm_budget_exceeded` is the named
 * token; `extraction_error: BudgetExceededError` is what every IS build since
 * the spend guard landed emits for the same refusal, so both are taught.
 */
const BUDGET_REASONS = new Set([
  "llm_budget_exceeded",
  "extraction_error: BudgetExceededError",
]);

/**
 * Classify a degraded reason.
 *
 * `is_empty_result` is deliberately absent from every set above: it is the
 * pod's LAST-RESORT label meaning "we don't know why" (see
 * `resolveEmptyResultDegradedReason`), so it classifies `unknown` — as does any
 * reason the IS adds that this pod has not been taught. The IS owns that
 * vocabulary and may extend it at any time; an unrecognised token must degrade
 * to "we don't know", never to "try again later".
 */
export function classifyDegradedReason(
  reason: string | undefined | null
): DegradedPermanence {
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  if (CONFIGURATION_REASONS.has(trimmed)) return "configuration";
  if (INPUT_REASONS.has(trimmed)) return "input";
  if (TRANSIENT_REASONS.has(trimmed)) return "transient";
  if (BUDGET_REASONS.has(trimmed)) return "budget";
  // Derived from the one classification, never a hand list: a refusal code
  // the deck maps to a state is a refusal reason here too.
  if (resolveAiFailureState(trimmed) !== null) return "availability";
  return "unknown";
}

/**
 * The degraded reasons that mean the AI did not ANSWER (unreachable, refused
 * the pod's credentials, out of credits, budget or quota), as opposed to an input it
 * could not read or a configuration the pod lacks: a capture saved raw for one
 * of these is re-structured once the AI answers again
 * (`services/captures/restructure-degraded-captures.ts`).
 */
export const AI_UNAVAILABLE_DEGRADED_REASONS: readonly string[] = [
  ...TRANSIENT_REASONS,
  ...BUDGET_REASONS,
  "is_auth_error",
  // `credits_empty` and the other refusals (the "availability" class above):
  // derived, so a code the deck learns is swept too.
  ...AI_UNAVAILABLE_CODES.filter((code) => !BUDGET_REASONS.has(code)),
];

/** `true` only when retrying the identical call could plausibly succeed. */
export function isDegradedReasonRetryable(
  reason: string | undefined | null
): boolean {
  return classifyDegradedReason(reason) === "transient";
}

/**
 * The agent-facing sentence. Built from the CLASS, with the raw reason token
 * echoed verbatim so the agent can report or branch on the real value — never
 * a per-reason sentence, and never the word "temporarily" outside the one
 * class that has earned it. An `availability` refusal speaks the copy deck's
 * words for its state, closed by `action` (`degradedDetail.action`, what the
 * IS stated for this caller) when there is one.
 */
export function describeDegradedForAgent(
  reason: string | undefined | null,
  action?: IsFailureAction | null
): string {
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  const token = trimmed.length > 0 ? trimmed : "unspecified";
  switch (classifyDegradedReason(trimmed)) {
    case "configuration":
      return (
        `AI structuring could not run because this pod is not configured for it ` +
        `(${token}). This is a CONFIGURATION state, not an outage — retrying will ` +
        `not change it until an operator configures the pod.`
      );
    case "input":
      return (
        `AI structuring could not read this input (${token}). Retrying the same ` +
        `input will not change the outcome.`
      );
    case "transient":
      return (
        `AI structuring failed upstream (${token}). This one is transient — ` +
        `retrying the same call may succeed.`
      );
    case "budget":
      return (
        `AI structuring was refused because the Intelligence Service's monthly ` +
        `LLM token budget is spent (${token}). Retrying now will not help. It is ` +
        `NOT permanent: it frees when the monthly budget window resets, or as soon ` +
        `as an operator raises the budget (TOKEN_ALERT_THRESHOLD / ` +
        `LLM_BUDGET_STOP_STRUCTURE) or exempts this pod's owner.`
      );
    case "availability": {
      const refusal = resolveAiRefusal(trimmed, action);
      const copy = refusal ? aiAvailabilityCopy(refusal) : null;
      return (
        `AI structuring could not run (${token}).` +
        (copy ? ` ${copy.detail}` : "") +
        ` Retrying will not help until AI is available again.`
      );
    }
    case "unknown":
      return (
        `AI structuring produced no plan and did not say why (${token}). Do not ` +
        `assume this is temporary — it may be a permanent configuration or input ` +
        `state this pod has not been taught to name.`
      );
  }
}

/**
 * THE words of a degraded capture, for every door that reports one (Hub
 * `/capture`, MCP `synap_capture`, `message.interpret`): the sentence and
 * whether the identical call may succeed again.
 *
 * `detail` is the pod's own read of the failure (`DegradedCaptureDetail`):
 * its `failureClass` is better evidence than the reason token (a 402 under
 * `is_invalid_response` is a refusal, never a transient fault), so when it is
 * there the one failure door words it, closed by `detail.action`. Without
 * it, the reason token decides.
 */
export function describeDegradedCapture(
  reason: string | undefined | null,
  detail?: {
    failureClass?: AiFailureClass;
    action?: IsFailureAction;
  } | null
): { message: string; retryable: boolean } {
  if (detail?.failureClass) {
    const failure = describeAiFailure(detail.failureClass, {
      action: detail.action,
    });
    return { message: failure.message, retryable: failure.retryable };
  }
  return {
    message: describeDegradedForAgent(reason, detail?.action),
    retryable: isDegradedReasonRetryable(reason),
  };
}

/**
 * The re-call protocol, spelled out — the counterpart to the `followUp`
 * branch's `nextStep`, which teaches the identical loop for a clarifying
 * question. Names the ONE governed door so nothing routes around
 * `submitCaptureGraph` (see `__tripwires__/capture-graph-governance-linkage`).
 *
 * `salvageField` differs per door only in what the salvaged note is CALLED in
 * that door's own payload — the instruction itself is shared.
 */
export function buildDegradedNextStep(salvageField: string): string {
  return (
    `NOT captured — nothing was written and no plan was persisted, but YOUR TEXT IS NOT LOST: ` +
    `it is echoed as a single unstructured note in \`${salvageField}\`. ` +
    `To file it, call the governed capture door with that note passed as an EXPLICIT ` +
    `\`entities\` array — \`synap_capture\` (MCP) or POST /capture/execute — which writes it ` +
    `through the same governance path as any other capture. ` +
    `Do NOT re-run structuring first unless \`degradedRetryable\` is true. ` +
    `Report \`degradedMessage\` to the user rather than inventing a cause.`
  );
}
