/**
 * Intelligence Hub Client
 *
 * REST client for calling Intelligence Hub from Backend.
 *
 * Production hardening:
 *  - 30s AbortController timeout on all fetch calls
 *  - Exponential-backoff retry (2 retries) on non-streaming calls
 *  - Per-baseUrl in-memory circuit breaker (opens after 3 failures, half-open after 30s)
 */

import type {
  HubResponse,
  HubStreamEvent,
  ExtractedEntity,
  BranchDecision,
  TokenUsage,
  AIStep,
  CreatedProposal,
  IsFailureEnvelope,
} from "@synap-core/types";
import {
  decodeStructureProgressFrame,
  type StructureProgressEvent,
} from "@synap-core/types/capture";
import {
  IS_DELEGATION_HEADER,
  isDelegationHeaders,
  mintIsDelegationToken,
} from "@synap/database/is-delegation";
import type { AgentTurnOverrides } from "@synap/database";

import { iterateISChatStream, iterateSSEDataFrames } from "./is-chat-stream.js";
import { extractFailureEnvelope } from "./is-call-budget.js";

/**
 * Structured follow-up the IS `structure` endpoint may emit instead of a plain
 * string question. Mirrors `@synap-core/hub-rest-client` and the frontend
 * capture-pipeline contract EXACTLY — defined locally to keep this internal
 * service client free of a dependency on the published Hub REST SDK.
 */
export interface FollowUpChip {
  label: string;
  value: string;
  action:
    "link_entity" | "set_property" | "add_relation" | "confirm" | "dismiss";
  icon?: string;
  entityId?: string;
  propertyKey?: string;
  /** The AI's recommended answer — at most one per follow-up. */
  recommended?: boolean;
  /** One-line imperative consequence of this answer (≤140). */
  description?: string;
}

export interface StructuredFollowUp {
  question: string;
  /** One line: what answering changes (≤200). */
  why?: string;
  suggestions: FollowUpChip[];
}

export interface DynamicFormField {
  key: string;
  label: string;
  type: string;
  constraints?: {
    enum?: string[];
    min?: number;
    max?: number;
    pattern?: string;
  };
  required?: boolean;
  help?: string;
}

export interface DynamicFormSpec {
  title?: string;
  note?: string;
  fields: DynamicFormField[];
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  enabled?: boolean;
}

/**
 * Ephemeral caller-supplied context for one agent turn.
 *
 * The Intelligence Service validates and bounds this before it reaches a prompt.
 * It remains generic so callers can describe a current surface without coupling
 * this transport package to a particular UI.
 */
export type TurnContext = Record<string, unknown>;

/**
 * The stored personality Synap AI wears on one turn (the pod's `personalities`
 * row, resolved by the pod: the turn's pick, else the channel's, else the
 * space's; design 880e6ec7). The IS mirrors it (`StoredPersonalitySchema`):
 * instructions it wears, skills it loads by slug, context it reads first, a
 * tool EMPHASIS (never a grant) and a model-tier HINT (never a model).
 */
export interface TurnPersonalityBody {
  slug: string;
  name: string;
  instructions: string;
  skills: string[];
  contextRefs: { kind: string; id: string }[];
  toolEmphasis: string[];
  modelTier: string | null;
}

export interface IntelligenceHubRequest {
  query: string;
  threadId: string;
  /**
   * The pod made this conversation for this very question: the IS does not
   * read back a history that is empty. An older IS ignores it and reads.
   */
  newThread?: boolean;
  userId: string;
  agentId?: string;
  agentType?: string;
  agentConfig?: Record<string, unknown>;
  projectId?: string;
  /**
   * Active workspace lens for the turn.
   *
   * CONTRACT: a `null`/absent workspaceId means a POD-WIDE turn — the IS scopes
   * its Hub reads to the caller's user floor (its accessible workspaces + globals)
   * and the agent places each write in the workspace that fits per-signal. A
   * non-null workspaceId pins the turn to that one workspace (reads + write
   * placement), the prior behavior.
   */
  workspaceId?: string | null;
  /** ID of the user message that triggered this request — links proposals to the message */
  sourceMessageId?: string;
  /** Per-human AI agent user ID — used for proposal attribution in hub-protocol tool calls */
  agentUserId?: string;
  /**
   * An app started this turn (the Hub app turn door, `ctx.appTurn`): its
   * delegation is marked `ceiling_required`, so the hub bounds the turn by the
   * person's Synap AI ceiling alone, and a delegation that cannot be signed
   * THROWS (the turn is refused) instead of sending none, which would let the
   * IS fall back to its stored key. Never sent in the request body.
   */
  ceilingRequired?: boolean;
  /**
   * An OUTSIDE AI started this turn (an agent key on the Hub turn door): its
   * grant, serialized (`appGrantClaimOf`). Minted as the `caller_grant`
   * claim beside `ceilingRequired`, so the hub bounds the turn by the
   * ceiling ∩ this grant. Never sent in the request body.
   */
  callerGrant?: Record<string, unknown>;
  /**
   * That outside AI's user id, minted as the `caller_agent` claim beside
   * `ceilingRequired`: the write gate applies its own write mode inside the
   * turn too. Never sent in the request body.
   */
  callerAgentUserId?: string;
  // Data Pod credentials for Hub Protocol access
  dataPodUrl?: string;
  dataPodApiKey?: string;
  /** MCP server configs for this workspace — enables browser, shell, messaging tools */
  mcpServers?: McpServerConfig[];
  /** Distributed trace ID — propagated from the originating tRPC request */
  requestId?: string;
  /** Deep Analysis mode — routes to the COMPLEX tier (Opus) for max reasoning quality */
  deepAnalysis?: boolean;
  /** Workspace settings JSONB (e.g. `proactiveAi`) the IS may read for this turn. */
  workspaceSettings?: Record<string, unknown>;
  /**
   * The pod's `agent_configs` row for this turn (model, prompt append, tools,
   * max steps). `null` = the pod looked and there is none; omitted = the pod did
   * not look or the read failed, and the IS reads it from the pod itself.
   */
  agentOverrides?: AgentTurnOverrides | null;
  /** The stored personality this turn wears; omitted = none. */
  personality?: TurnPersonalityBody;
  /** Entity context: channel is scoped to this entity (thread + contextObjectType='entity') */
  contextObjectType?: string;
  contextObjectId?: string;
  /** Ephemeral, untrusted context about the caller's current surface for this turn only. */
  turnContext?: TurnContext;
  /**
   * Subject entity this conversation is about (e.g. the bound client). When set,
   * the IS loads it and injects its name + key props into the prompt — sent as
   * contextObjectType="entity" + contextObjectId on the wire so it reuses the
   * existing "## Context Entity" injection seam. Optional, backward-compatible.
   */
  contextEntityId?: string;
  /**
   * Name of a skill to force-load into this turn (e.g. Discord `/skill <name>`).
   * Forwarded to the IS, which injects the skill's content into the system prompt so
   * the agent runs WITH the skill as know-how. Optional, backward-compatible.
   */
  forcedSkillName?: string;
  /**
   * LLM scheduling priority for the IS FairSemaphore.
   * "interactive" (default) = user waiting; "background" = digests/sub-agents.
   * Forwarded on the wire so background work yields slots to live chat.
   */
  priority?: "interactive" | "background";
  /**
   * Optional customer email for IS LLM tier resolution (owner allowlist / pricing).
   * When set, multi-tenant IS can apply owner ×5 without LLM_TIER_MULTIPLIER=5.
   */
  customerEmail?: string;
  /** Billing channel: browser (included in subscription) | api (billable per-token) | relay */
  billingChannel?: "browser" | "api" | "relay";
  /** Channel kind: pm = private message / personal, group = workspace-shared channel */
  channelKind?: "pm" | "group";
  /**
   * Active focus session ID — when set, IS tags all hub calls with X-Session-Id
   * so proposals from this run link to the user-visible goal-bound session.
   */
  focusSessionId?: string;
  /** Abort the in-flight Pod → Intelligence Service request (never serialized). */
  signal?: AbortSignal;
  /**
   * `sendMessage` only (never serialized): one long answer the person pays for.
   * It gets this long, and is never asked for twice: only a connection that was
   * never made is tried again. Keep it under 300 000: `fetch` itself gives up
   * on an answer that has not started by then.
   */
  onceWithinMs?: number;
  /**
   * Timing only (never serialized): called with `"sent"` right before the streaming request leaves and with
   * `"headers"` when the service's response headers are back, answered or refused. An error it throws is ignored.
   */
  onPhase?: (phase: "sent" | "headers") => void;
}

// ── Bulk CSV-mapping analysis types ─────────────────────────────────────────
//
// Mirror of the IS `PlanSchema` in apps/intelligence-hub/src/routes/
// structure-csv-mapping.ts. Kept structurally identical so the client can
// pass the response through to callers unchanged.

export interface ColumnMappingProposal {
  header: string;
  slug: string;
  label: string;
  valueType: "string" | "number" | "date" | "boolean";
  scope: "primary" | "companion" | "context" | "skip";
  scopeTarget?: string;
  isNew: boolean;
  confidence: number;
  reasoning: string;
}

export interface ImportAnalysisPlan {
  rowEntityType: string;
  rowEntityReasoning: string;
  titleColumn: string | null;
  titleFallback?: string;
  columnMappings: ColumnMappingProposal[];
  warnings: string[];
  overallConfidence: number;
}

/**
 * Mirror of the IS `WorkspaceTiebreakResult` (routes/workspace-tiebreak.ts).
 * `decider`/`model`/`probabilities` are absent on the IS's deterministic
 * <2-candidate paths and on older IS builds.
 */
export interface WorkspaceTiebreakResult {
  workspaceId: string | null;
  confidence: number;
  reason: string;
  decider?: "jev" | "llm";
  model?: string;
  /** JEV only: probability per candidate workspace id, plus `none` (abstain). */
  probabilities?: Record<string, number>;
}

// Re-export from types package
export type {
  HubResponse,
  ExtractedEntity,
  BranchDecision,
  TokenUsage,
  AIStep,
  CreatedProposal,
};

// Legacy interface for backwards compatibility
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface IntelligenceHubResponse extends HubResponse {
  // All fields inherited from HubResponse
}

// ── New naming aliases ────────────────────────────────────────────────────────

/** @alias IntelligenceHubRequest */
export type AgentHubRequest = IntelligenceHubRequest;

/** @alias IntelligenceHubResponse */
export type AgentHubResponse = IntelligenceHubResponse;

export function buildChatRequestBody(
  request: IntelligenceHubRequest,
  stream: boolean
): Record<string, unknown> {
  const onboardingSkill =
    request.forcedSkillName === "onboard" ||
    request.forcedSkillName === "agent-os"
      ? request.forcedSkillName
      : undefined;

  return {
    query: request.query,
    threadId: request.threadId,
    ...(request.newThread ? { newThread: true } : {}),
    userId: request.userId,
    agentId: request.agentId || "orchestrator",
    agentType: request.agentType,
    agentConfig: request.agentConfig,
    projectId: request.projectId,
    stream,
    workspaceId: request.workspaceId ?? undefined,
    sourceMessageId: request.sourceMessageId,
    agentUserId: request.agentUserId,
    dataPodUrl:
      request.dataPodUrl || process.env.PUBLIC_URL || "http://localhost:3000",
    dataPodApiKey: request.dataPodApiKey ?? "",
    mcpServers: request.mcpServers,
    deepAnalysis: request.deepAnalysis,
    workspaceSettings: request.workspaceSettings,
    ...(request.agentOverrides !== undefined
      ? { agentOverrides: request.agentOverrides }
      : {}),
    ...(request.personality ? { personality: request.personality } : {}),
    channelKind: request.channelKind,
    focusSessionId: request.focusSessionId,
    contextObjectType: request.contextEntityId
      ? "entity"
      : request.contextObjectType,
    contextObjectId: request.contextEntityId ?? request.contextObjectId,
    turnContext: request.turnContext,
    ...(onboardingSkill
      ? { onboardingSkill }
      : request.forcedSkillName
        ? { forcedSkillName: request.forcedSkillName }
        : {}),
    ...(request.priority ? { priority: request.priority } : {}),
    ...(request.customerEmail ? { customerEmail: request.customerEmail } : {}),
  };
}

// ── Cheap routing types ──────────────────────────────────────────────────────

// ── Circuit breaker ─────────────────────────────────────────────────────────

interface CircuitState {
  failures: number;
  openedAt: number | null;
}

const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_OPEN_DURATION_MS = 30_000;
const circuitBreaker = new Map<string, CircuitState>();

function isCircuitOpen(baseUrl: string): boolean {
  const state = circuitBreaker.get(baseUrl);
  if (!state || state.openedAt === null) return false;
  if (Date.now() - state.openedAt > CIRCUIT_OPEN_DURATION_MS) {
    // Transition to half-open: allow one request through
    state.openedAt = null;
    circuitBreaker.set(baseUrl, state);
    return false;
  }
  return true;
}

function recordSuccess(baseUrl: string): void {
  circuitBreaker.set(baseUrl, { failures: 0, openedAt: null });
}

function recordFailure(baseUrl: string): void {
  const state = circuitBreaker.get(baseUrl) ?? { failures: 0, openedAt: null };
  state.failures++;
  if (state.failures >= CIRCUIT_FAILURE_THRESHOLD) {
    state.openedAt = Date.now();
    console.error(
      `[IntelligenceHubClient] Circuit opened for ${baseUrl} after ${state.failures} failures`
    );
  }
  circuitBreaker.set(baseUrl, state);
}

// ── Auth-failure signal ──────────────────────────────────────────────────────
//
// Distinguishes an UPSTREAM credential failure (IS returned 401/403 → the pod's
// API key is rejected) from every other failure mode (5xx, validation, timeout,
// network), which all still surface as a graceful `null` return. Callers that
// must drive the re-provisioning loop (markServiceCredentialError) should catch
// THIS error type specifically and treat a plain `null` as a non-auth degrade.

export class IntelligenceAuthError extends Error {
  readonly status: number;
  constructor(status: number, message?: string) {
    super(message ?? `Intelligence Service auth failed: HTTP ${status}`);
    this.name = "IntelligenceAuthError";
    this.status = status;
  }
}

/** True for HTTP statuses that mean the pod's IS credentials are rejected. */
function isAuthStatus(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * WHY `structure()` returned `null`, reported through its `onFailure` option.
 * The `null` contract is unchanged; this only stops the cause from living in a
 * `console.warn` line alone (issue 1c252b3b: a degraded capture nobody could
 * explain without host log access).
 *
 *   http    — a non-OK answer (auth excepted: that one throws), or a 200 body
 *             that would not parse;
 *   stream  — a non-200 `result` frame, an `error` frame, or a stream cut
 *             before its result;
 *   network — the request never got an answer;
 *   timeout — aborted, on the deadline or by the caller.
 *
 * `failure` is the IS failure envelope (`{ code, retryable, … }`) when the
 * answer carried one; never the rest of the body. `message` is the transport
 * error's own text on a `network` failure (ECONNREFUSED, fetch failed): the
 * evidence a classifier reads, not words for a person.
 */
export interface StructureFailure {
  cause: "http" | "stream" | "network" | "timeout";
  status?: number;
  failure?: unknown;
  message?: string;
}

/** A failed `structure()` read that already knows its cause. */
class StructureFailureError extends Error {
  constructor(
    readonly failure: StructureFailure,
    message: string
  ) {
    super(message);
  }
}

/** Hand a failure to the caller's sink; a broken sink never fails the call. */
function reportStructureFailure(
  sink: ((failure: StructureFailure) => void) | undefined,
  failure: StructureFailure
): void {
  try {
    sink?.(failure);
  } catch (sinkErr) {
    console.warn(
      `[IntelligenceHubClient] structure onFailure threw: ${sinkErr instanceof Error ? sinkErr.message : String(sinkErr)}`
    );
  }
}

/** The IS failure envelope off an answer body, when there is one. */
function failureEnvelopeOf(body: unknown): { failure?: unknown } {
  const failure =
    body && typeof body === "object"
      ? (body as Record<string, unknown>).failure
      : undefined;
  return failure && typeof failure === "object" ? { failure } : {};
}

// ── Transcription ────────────────────────────────────────────────────────────

/** `GET /api/transcribe` — whether the IS can transcribe, and with what. */
export interface TranscriptionStatus {
  available: boolean;
  model: string | null;
  provider: string | null;
  /** Set when `available` is false for a reason other than "no provider". */
  reason?: "is_route_missing";
}

/** `POST /api/transcribe` — a transcript, or the IS's named refusal. */
export type TranscribeOutcome =
  | {
      ok: true;
      text: string;
      language?: string;
      durationMs?: number;
      model: string | null;
      provider: string | null;
    }
  | {
      ok: false;
      /** The IS's HTTP status. */
      status: number;
      /** e.g. transcription_not_configured, transcription_provider_failed,
       *  llm_budget_exceeded, audio_too_large, unsupported_audio_type,
       *  is_route_missing (older IS), is_invalid_response. */
      code: string;
      error: string;
    };

// ── Import labels ────────────────────────────────────────────────────────────

/**
 * `POST /api/import/label` (plan 4ad38d8f "segment first, the AI labels",
 * founder decision 7 of 27 Dec 2026): a note's units, cut by the pod, each
 * labelled once. At most 40 units per call; the caller batches.
 */
export interface ImportLabelRequest {
  note: { path: string; title: string };
  units: Array<{
    n: number;
    text: string;
    headingPath: string[];
    /** At most 200 characters of the unit before and after it. */
    prev?: string;
    next?: string;
  }>;
  kinds: Array<{
    slug: string;
    label: string;
    description?: string;
    /** `options`: the field's closed list; at most 50, each at most 200 chars. */
    fields: Array<{ key: string; type: string; options?: string[] }>;
  }>;
  spaces?: Array<{ id: string; name: string }>;
  projects?: Array<{ id: string; name: string }>;
  /** The model to pin (the first batch's `meta.model`). */
  model?: string;
}

/** One unit's label: kept as a record of `kind`, or skipped with a reason. */
export interface ImportUnitLabel {
  n: number;
  keep: boolean;
  /** Always set when `keep` is false. */
  reason?: string;
  kind?: string;
  title?: string;
  /** A verbatim span of the unit's text. */
  claim?: string;
  properties?: Record<string, unknown>;
  names?: Array<{ name: string; kind: string }>;
  /**
   * The `n` of an earlier kept unit of the note, under the same headings,
   * whose idea this unit only continues: it joins that unit's record instead
   * of being one of its own (one record per idea). The pod checks it again.
   * An older IS sends none.
   */
  joins?: number | null;
  /** What the IS changed in the label (e.g. "claim_dropped", "join_dropped"). */
  flags?: string[];
}

export interface ImportLabelAnswer {
  units: ImportUnitLabel[];
  note?: {
    targetWorkspaceId?: string | null;
    targetProjectId?: string | null;
  };
  meta?: {
    model: string | null;
    provider: string | null;
    promptVersion: string;
    timings?: { modelMs?: number };
  };
}

/**
 * An answer, or the IS's refusal as a value. `is_route_missing`: an IS that
 * has no label route (404 with no code of its own), told apart from a failure
 * so the import can read the run with its other engine and say so.
 * `is_unreachable`: no answer at all (network, timeout). Rejected
 * credentials throw (`IntelligenceAuthError`), as every call of this client.
 */
export type ImportLabelOutcome =
  | { ok: true; answer: ImportLabelAnswer }
  | {
      ok: false;
      /** The IS's HTTP status; 0 when nothing answered. */
      status: number;
      /** e.g. is_route_missing, is_unreachable, MODEL_UNAVAILABLE (no provider
       *  serves the model), MODEL_BUSY (every provider failed for now),
       *  is_invalid_response, or the IS's own code. */
      code: string;
      error: string;
    };

// ── Fetch helper ─────────────────────────────────────────────────────────────

const FETCH_TIMEOUT_MS = 30_000;
/**
 * Chat-specific abort timeout (streaming + its non-streaming fallback).
 *
 * Chat runs a conversational LLM that can take far longer than the generic 30s
 * (e.g. self-hosted Qwen3 with a reasoning trace measured at 35-48s). Streaming
 * yields progressively, so a 30s TOTAL abort wrongly kills a stream that is
 * actively producing tokens. We give chat a much longer ceiling (default 120s),
 * overridable via CHAT_FETCH_TIMEOUT_MS. The short timeouts on
 * embeddings/classify/route/extract/structure are intentionally left untouched
 * — those must stay fast.
 */
const CHAT_FETCH_TIMEOUT_MS = Number(
  process.env.CHAT_FETCH_TIMEOUT_MS ?? 120_000
);
const MAX_RETRIES = 2;
const RETRY_DELAYS_MS = [500, 1_000];

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs = FETCH_TIMEOUT_MS,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abortFromCaller = () => controller.abort();
  externalSignal?.addEventListener("abort", abortFromCaller, { once: true });
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", abortFromCaller);
  }
}

/** The connection was never made, so nothing was asked of anyone. */
function neverConnected(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return (
    typeof cause?.code === "string" &&
    [
      "ECONNREFUSED",
      "ENOTFOUND",
      "EAI_AGAIN",
      "UND_ERR_CONNECT_TIMEOUT",
    ].includes(cause.code)
  );
}

/** Tells a request's timing hook where the call is; the hook never affects the call. */
function notifyPhase(
  request: IntelligenceHubRequest,
  phase: "sent" | "headers"
): void {
  try {
    request.onPhase?.(phase);
  } catch {
    // timing only
  }
}

/**
 * Intelligence Hub REST Client
 */
/**
 * Pull a short, user-safe reason out of the IS's validation envelope.
 *
 * The IS answers a schema rejection with `{ error: "Validation error",
 * details: ZodIssue[] }` (see `routes/chat-stream.ts`). Those messages are
 * OUR OWN strings, written to be read, so they are safe to surface. Anything
 * that is not that exact shape returns undefined and stays in the logs only.
 */
function extractValidationDetail(body: string): string | undefined {
  if (!body) return undefined;
  try {
    const parsed = JSON.parse(body) as {
      error?: unknown;
      details?: Array<{ message?: unknown; path?: unknown }>;
    };
    if (
      parsed?.error !== "Validation error" ||
      !Array.isArray(parsed.details)
    ) {
      return undefined;
    }
    const messages = parsed.details
      .map((issue) => {
        const message =
          typeof issue?.message === "string" ? issue.message : undefined;
        if (!message) return undefined;
        const path = Array.isArray(issue.path)
          ? issue.path
              .filter((p) => typeof p === "string" || typeof p === "number")
              .join(".")
          : "";
        return path ? `${path}: ${message}` : message;
      })
      .filter((m): m is string => Boolean(m));
    if (messages.length === 0) return undefined;
    // Bounded — this text can reach a user-facing sentence.
    return messages.slice(0, 3).join("; ").slice(0, 300);
  } catch {
    return undefined;
  }
}

/**
 * Refusals about THIS ACCOUNT, not about the IS's health. They must not feed
 * the circuit breaker (three account refusals used to open it, and every
 * later turn then read "assistant temporarily unavailable") and must not be
 * retried — the same request is refused the same way until the account
 * changes.
 */
const ACCOUNT_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "account_quota_exceeded",
  "not_entitled",
  // The IS account gate (cached Control Plane billing state).
  "credits_empty",
  "spend_limit_reached",
  "access_suspended",
  "account_inactive",
  "llm_budget_exceeded",
]);

function isAccountRefusal(failure: IsFailureEnvelope | undefined): boolean {
  return failure?.code != null && ACCOUNT_REFUSAL_CODES.has(failure.code);
}

/**
 * The error a non-2xx IS answer becomes. Carries `.status`, the IS's own
 * validation `.detail`, and its `.failure` envelope — `classifyAiFailure`
 * (api `utils/ai-failure.ts`) prefers that envelope over the status.
 */
function hubHttpError(
  response: Response,
  responseBody: string,
  baseUrl: string,
  failure: IsFailureEnvelope | undefined
): Error {
  const hubError = new Error(
    `Intelligence Hub error: ${response.status} ${response.statusText} at ${baseUrl}`
  ) as Error & {
    status?: number;
    detail?: string;
    failure?: IsFailureEnvelope;
  };
  // ONLY our own validation envelope becomes `.detail`. A raw upstream body
  // is left in the logs, because it is not ours to put in front of a user
  // and may carry provider detail we have not reviewed.
  const parsedDetail = extractValidationDetail(responseBody);
  if (parsedDetail) hubError.detail = parsedDetail;
  if (failure) hubError.failure = failure;
  hubError.status = response.status;
  return hubError;
}

/**
 * Is a thrown Intelligence Hub error worth retrying with the SAME payload?
 *
 * Lives here because this module is what throws it (and what stamps `.status`),
 * so there is one owner for the question rather than a second copy of the
 * status ladder in every worker.
 *
 * A 4xx means the request itself was refused: replaying it byte-for-byte
 * produces the identical refusal. The 2026-08-20 Companion outage made this
 * concrete — a schema rejection was retried three times (`retryLimit: 3`),
 * turning one impossible request into four, quadrupling the log noise and
 * delaying the user's error by the whole retry chain.
 *
 * 408 and 429 are the deliberate exceptions: they are 4xx by number but
 * temporal by meaning — the same payload can succeed later.
 */
export function isRetryableHubError(error: unknown): boolean {
  const status =
    typeof error === "object" && error !== null
      ? (error as { status?: unknown }).status
      : undefined;
  if (typeof status !== "number") return true; // no evidence ⇒ keep today's behaviour
  if (status === 408 || status === 429) return true;
  return !(status >= 400 && status < 500);
}

export class IntelligenceHubClient {
  private baseUrl: string;
  private apiKey: string;

  constructor(baseUrl?: string, apiKey?: string) {
    this.baseUrl =
      baseUrl || process.env.INTELLIGENCE_HUB_URL || "http://localhost:3002";
    this.apiKey = apiKey || process.env.INTELLIGENCE_HUB_API_KEY || "";
  }

  /**
   * D4: the per-turn delegation the IS sends back on every hub call of this
   * turn — `sub` = the operator the caller resolved (`request.userId`, the
   * TurnPrincipal), `aud` = this service. Minted once per call (a retry
   * re-sends the same turn); `{}` when this pod cannot sign yet. An app's turn
   * (`ceilingRequired`) is marked so and never goes unsigned: it throws.
   */
  private turnDelegationHeaders(
    request: IntelligenceHubRequest
  ): Record<string, string> {
    const grant = {
      isUrl: this.baseUrl,
      operatorUserId: request.userId,
      agentUserId: request.agentUserId,
      channelId: request.threadId,
      runId: request.requestId,
    };
    return request.ceilingRequired
      ? {
          [IS_DELEGATION_HEADER]: mintIsDelegationToken({
            ...grant,
            ceilingRequired: true,
            ...(request.callerGrant
              ? { callerGrant: request.callerGrant }
              : {}),
            ...(request.callerAgentUserId
              ? { callerAgentUserId: request.callerAgentUserId }
              : {}),
          }),
        }
      : isDelegationHeaders(grant);
  }

  /**
   * Send message to orchestrator agent (non-streaming, with retry + circuit breaker)
   */
  async sendMessage(
    request: IntelligenceHubRequest
  ): Promise<IntelligenceHubResponse> {
    if (isCircuitOpen(this.baseUrl)) {
      throw new Error(
        `Intelligence service ${this.baseUrl} is temporarily unavailable (circuit open)`
      );
    }

    let lastError: Error | null = null;
    const delegation = this.turnDelegationHeaders(request);

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt - 1]));
      }
      // Whoever asked is gone: nothing more is asked of the model for them.
      request.signal?.throwIfAborted();

      try {
        const response = await fetchWithTimeout(
          `${this.baseUrl}/api/chat/stream`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-API-Key": this.apiKey,
              ...delegation,
              ...(request.requestId
                ? { "X-Request-Id": request.requestId }
                : {}),
              ...(request.billingChannel
                ? { "X-Synap-Channel": request.billingChannel }
                : {}),
            },
            body: JSON.stringify(buildChatRequestBody(request, false)),
          },
          // Chat (non-streaming fallback) can run a slow conversational LLM —
          // use the longer chat timeout, not the generic 30s.
          request.onceWithinMs ?? CHAT_FETCH_TIMEOUT_MS,
          request.signal
        );

        if (!response.ok) {
          const responseBody = await response
            .text()
            .catch(() => "<unreadable>");
          const failure = extractFailureEnvelope(responseBody);
          // 401 = credential error — don't retry, surface immediately for auto-repair
          if (response.status === 401) {
            recordFailure(this.baseUrl);
            console.error(
              `[IntelligenceHubClient] IS authentication failed at ${this.baseUrl}/api/chat/stream — check API key in intelligence_services table (status=${response.status}, body=${responseBody.slice(0, 500)}, attempt=${attempt + 1}/${MAX_RETRIES + 1})`
            );
            throw new Error(
              `Intelligence Hub credential error: 401 Unauthorized at ${this.baseUrl}`
            );
          }
          console.error(
            `[IntelligenceHubClient] Request failed: url=${this.baseUrl}/api/chat/stream, status=${response.status}, statusText=${response.statusText}, body=${responseBody.slice(0, 500)}, attempt=${attempt + 1}/${MAX_RETRIES + 1}`
          );
          // Carry the IS's OWN validation reason and failure envelope forward.
          //
          // This body used to be logged here and then dropped: the thrown
          // Error held only `status statusText baseUrl`, so a request the IS
          // rejected for a precise, stateable reason reached the user as the
          // generic "the request was rejected as invalid". The 2026-08-20
          // Companion outage was exactly this — the IS said "turnContext may
          // not contain more than 20 items" and nobody downstream could see it.
          const hubError = hubHttpError(
            response,
            responseBody,
            this.baseUrl,
            failure
          );
          throw hubError;
        }

        const data = (await response.json()) as IntelligenceHubResponse;
        recordSuccess(this.baseUrl);
        return data;
      } catch (error) {
        // A caller that stopped is not an IS fault: no retry, no failure counted.
        request.signal?.throwIfAborted();
        lastError = error instanceof Error ? error : new Error(String(error));
        // Don't retry 401s — break immediately so auto-repair can kick in
        if (lastError.message.includes("401 Unauthorized")) {
          break;
        }
        // An account refusal answers the same on every retry and is not an
        // IS-health fault: stop here, and never reach recordFailure below.
        if (
          isAccountRefusal(
            (lastError as Error & { failure?: IsFailureEnvelope }).failure
          )
        ) {
          break;
        }
        // The model may have begun: a second try would be paid for again. One
        // slow answer says nothing about the service, so no failure is counted.
        if (request.onceWithinMs !== undefined && !neverConnected(error)) {
          break;
        }
        // Log network-level errors (connection refused, DNS failure, timeout)
        if (!lastError.message.includes("Intelligence Hub error:")) {
          console.error(
            `[IntelligenceHubClient] IS unreachable at ${this.baseUrl} — check INTELLIGENCE_HUB_URL or intelligence_services.webhookUrl (error=${lastError.message}, attempt=${attempt + 1}/${MAX_RETRIES + 1})`
          );
        }
        if (attempt === MAX_RETRIES) {
          recordFailure(this.baseUrl);
        }
      }
    }

    throw lastError!;
  }

  /**
   * Generate embedding for text. `model` = the pod's embedding model
   * (`readPodEmbeddingModel`), run by the IS on the pod's own provider; omit
   * it to let the IS use its default.
   */
  async generateEmbedding(text: string, model?: string): Promise<number[]> {
    const response = await fetchWithTimeout(`${this.baseUrl}/api/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": this.apiKey,
      },
      body: JSON.stringify({ text, ...(model ? { model } : {}) }),
    });

    if (!response.ok) {
      throw new Error(
        `Intelligence Hub embedding error: ${response.statusText}`
      );
    }

    const data = (await response.json()) as { embedding: number[] };
    return data.embedding;
  }

  /**
   * Send message with streaming support.
   * Streaming is not retried (partial content would be duplicated).
   * Circuit breaker still applies.
   */
  async *sendMessageStream(
    request: IntelligenceHubRequest
  ): AsyncGenerator<HubStreamEvent> {
    if (isCircuitOpen(this.baseUrl)) {
      throw new Error(
        `Intelligence service ${this.baseUrl} is temporarily unavailable (circuit open)`
      );
    }

    // Before the fetch: an app turn whose delegation cannot be signed is
    // refused here, never counted as an unreachable IS.
    const delegation = this.turnDelegationHeaders(request);
    let response: Response;
    try {
      notifyPhase(request, "sent");
      response = await fetchWithTimeout(
        `${this.baseUrl}/api/chat/stream`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            "X-API-Key": this.apiKey,
            ...delegation,
            ...(request.requestId ? { "X-Request-Id": request.requestId } : {}),
            ...(request.billingChannel
              ? { "X-Synap-Channel": request.billingChannel }
              : {}),
          },
          body: JSON.stringify(buildChatRequestBody(request, true)),
        },
        // Streaming yields progressively; a 30s TOTAL abort wrongly kills a
        // stream that is still producing tokens. Use the longer chat timeout.
        CHAT_FETCH_TIMEOUT_MS,
        request.signal
      );
    } catch (error) {
      recordFailure(this.baseUrl);
      const errMsg = error instanceof Error ? error.message : String(error);
      console.error(
        `[IntelligenceHubClient] IS unreachable at ${this.baseUrl} for streaming — check INTELLIGENCE_HUB_URL or intelligence_services.webhookUrl (error=${errMsg})`
      );
      throw error;
    }
    notifyPhase(request, "headers");

    if (!response.ok) {
      const responseBody = await response.text().catch(() => "<unreadable>");
      const failure = extractFailureEnvelope(responseBody);
      if (!isAccountRefusal(failure)) recordFailure(this.baseUrl);
      if (response.status === 401) {
        console.error(
          `[IntelligenceHubClient] IS authentication failed at ${this.baseUrl}/api/chat/stream — check API key in intelligence_services table (status=401, body=${responseBody.slice(0, 500)})`
        );
        throw new Error(
          `Intelligence Hub credential error: 401 Unauthorized at ${this.baseUrl}`
        );
      }
      console.error(
        `[IntelligenceHubClient] Stream request failed: url=${this.baseUrl}/api/chat/stream, status=${response.status}, body=${responseBody.slice(0, 500)}`
      );
      throw hubHttpError(response, responseBody, this.baseUrl, failure);
    }

    // Parse SSE stream — one shared reader (see is-chat-stream.ts). Map each
    // raw IS frame to the typed HubStreamEvent vocabulary (content → chunk).
    if (!response.body) {
      recordFailure(this.baseUrl);
      throw new Error("No response body");
    }

    let sawTerminalFrame = false;
    for await (const frame of iterateISChatStream(response)) {
      if (frame.type === "content" && frame.content) {
        yield { type: "chunk", content: frame.content };
      } else if (frame.type === "step" && frame.step) {
        yield { type: "step", step: frame.step as HubStreamEvent["step"] };
      } else if (frame.type === "entities" && frame.entities) {
        yield {
          type: "entities",
          entities: frame.entities as HubStreamEvent["entities"],
        };
      } else if (frame.type === "branch_decision" && frame.decision) {
        yield {
          type: "branch_decision",
          decision: frame.decision as HubStreamEvent["decision"],
        };
      } else if (frame.type === "route_to_channel" && frame.routing) {
        yield {
          type: "route_to_channel",
          routing: frame.routing as HubStreamEvent["routing"],
        };
      } else if (frame.type === "proposal" && frame.proposal) {
        yield {
          type: "proposal",
          proposal: frame.proposal as HubStreamEvent["proposal"],
        };
      } else if (frame.type === "error") {
        sawTerminalFrame = true;
        // Forward the IS's structured failure evidence alongside the prose.
        // Dropping it here was why the pod had to grep error strings.
        yield {
          type: "error",
          error: frame.error,
          ...(frame.failure
            ? { failure: frame.failure as HubStreamEvent["failure"] }
            : {}),
        };
      } else if (frame.type === "complete") {
        sawTerminalFrame = true;
        yield { type: "complete", data: frame.data };
      }
    }
    // Some older/custom Intelligence Services close the stream without a
    // terminal frame. Preserve that compatibility, but never manufacture a
    // second completion after an explicit complete (or error) frame.
    if (!sawTerminalFrame) {
      yield { type: "complete" };
    }
    recordSuccess(this.baseUrl);
  }

  /**
   * Extract structured entity data from a web page.
   * Used by the browser Save button's AI extraction strategy.
   *
   * Falls back gracefully — never throws (returns null on failure).
   *
   * @deprecated Use structure() instead
   */
  async extractEntity(input: {
    url: string;
    html: string;
    title?: string;
  }): Promise<{
    profileSlug: string;
    title: string;
    description?: string;
    properties?: Record<string, unknown>;
    confidence: number;
  } | null> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6_000); // 6s max
      try {
        const response = await fetch(`${this.baseUrl}/api/structure`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-API-Key": this.apiKey,
          },
          body: JSON.stringify({
            text: input.title || input.url,
            url: input.url,
            html: input.html,
          }),
          signal: controller.signal,
        });
        if (!response.ok) return null;
        const data = (await response.json()) as {
          entities: Array<{
            profileSlug: string;
            title: string;
            description?: string;
            properties?: Record<string, unknown>;
            confidence: number;
          }>;
        };
        const first = data.entities?.[0];
        return first ?? null;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return null;
    }
  }

  /**
   * Classify raw text/URL into a structured entity type.
   * Used by the intelligence.classifyCapture tRPC procedure.
   * Falls back gracefully — returns null on failure.
   *
   * @deprecated Use structure() instead
   */
  async classifyCapture(input: { text: string; url?: string }): Promise<{
    profileSlug: string;
    title: string;
    properties: Record<string, unknown>;
    confidence: number;
    tokensUsed: number;
  } | null> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6_000);
      try {
        const response = await fetch(`${this.baseUrl}/api/structure`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-API-Key": this.apiKey,
          },
          body: JSON.stringify({
            text: input.text,
            url: input.url,
          }),
          signal: controller.signal,
        });
        if (!response.ok) return null;
        const data = (await response.json()) as {
          entities: Array<{
            profileSlug: string;
            title: string;
            properties?: Record<string, unknown>;
            confidence: number;
          }>;
        };
        const first = data.entities?.[0];
        return first
          ? {
              profileSlug: first.profileSlug,
              title: first.title,
              properties: first.properties ?? {},
              confidence: first.confidence,
              tokensUsed: 0,
            }
          : null;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return null;
    }
  }

  /**
   * Multi-entity structure extraction from raw text.
   * Returns entity proposals with relations and optional follow-up question.
   * Used by the capture.structure tRPC procedure.
   * Falls back gracefully — returns null on failure.
   */
  async structure(
    input: {
      text?: string;
      /**
       * Binary/text source normalized to text via the hub's ContentExtractor
       * BEFORE structuring. Either `text` or `file` must be present.
       */
      file?: {
        content: string;
        mimeType: string;
        filename?: string;
        encoding?: "base64" | "utf8";
      };
      url?: string;
      html?: string;
      context?: string;
      /**
       * Optional free-text bias for the structuring pass (e.g. "new-lead intake:
       * prefer contact/company/lead; link to existing entities, don't duplicate").
       * Rides in the POST body to /api/structure; the IS prompt may use it.
       */
      instructions?: string;
      /**
       * The person's comments in the capture room since the last structure
       * round, oldest first — corrections that outrank the note. Pod-built
       * from the room, never client-supplied. An older IS ignores it.
       */
      comments?: string[];
      /**
       * The pod's preferred vision model id (`intelligenceDefaults.visionModelId`).
       * A PREFERENCE the IS honours only when it serves exactly that id; an older
       * IS ignores it.
       */
      visionModelId?: string;
      hints?: {
        preferredProfiles?: string[];
        existingEntityNames?: string[];
        /**
         * Kinds the structurer may pick, best-ranked first (at most 200 — the
         * IS refuses more). `propertyHints` only on the best-ranked few;
         * `spaces` names the spaces that hold the kind; `firstStatus` is
         * where its lifecycle starts (an older IS ignores both).
         */
        availableProfiles?: Array<{
          slug: string;
          displayName: string;
          description?: string;
          propertyHints?: string;
          spaces?: string[];
          firstStatus?: { property: string; value: string };
        }>;
        availableWorkspaces?: Array<{
          id: string;
          name: string;
          description?: string;
        }>;
        availableProjects?: Array<{
          id: string;
          name: string;
          description?: string;
        }>;
        previousEntities?: Array<{
          tempId: string;
          profileSlug: string;
          title: string;
          description?: string;
          properties?: Record<string, unknown>;
        }>;
        /**
         * Records this capture already settled — filed, waiting for approval
         * or rejected. The structurer must not propose them again. Pod-built
         * from the room; an older IS ignores it.
         */
        settledEntities?: Array<{
          profileSlug: string;
          title: string;
          outcome: "filed" | "awaiting_approval" | "rejected";
        }>;
        /**
         * The note this capture structures is itself already kept (relay saves
         * it as its own record): never propose it back as a record. An older
         * IS ignores it.
         */
        sourceNote?: { profileSlug: string; title: string };
        /**
         * Routing self-improvement memory: recent user corrections (negatives —
         * the AI's pick was moved) + confirmed routes (positives). Rendered as
         * few-shot examples in the workspace-routing prompt so the model learns
         * from the user's own history. Absent/empty on cold start.
         */
        routingMemory?: {
          corrections: Array<{
            textSnippet: string;
            correctWorkspaceName: string;
            wrongWorkspaceName?: string | null;
          }>;
          confirmations: Array<{
            textSnippet: string;
            correctWorkspaceName: string;
          }>;
        } | null;
        /**
         * The relation types that resolve for the capture's lens (the pod's
         * effective relation defs). The IS structurer emits only these slugs for
         * `relationType`. Optional and additive: an older IS ignores it, and an IS
         * that does not receive it falls back to the default relation-def slugs.
         */
        availableRelationTypes?: Array<{
          slug: string;
          displayName?: string;
          description?: string;
        }>;
      };
      /** Abort timeout in ms (default 25000). Imports raise this for long notes. */
      timeoutMs?: number;
    },
    options: {
      /**
       * Live progress. When present the request asks for
       * `Accept: text/event-stream`; an IS that streams sends decoded
       * stage/draft frames here before the result. An older IS ignores the
       * header and answers JSON — then this is never called.
       */
      onProgress?: (event: StructureProgressEvent) => void;
      /** Caller abort, in addition to `timeoutMs`. */
      signal?: AbortSignal;
      /** Why the call returned `null` (see {@link StructureFailure}). */
      onFailure?: (failure: StructureFailure) => void;
    } = {}
  ): Promise<{
    entities: Array<{
      tempId: string;
      profileSlug: string;
      title: string;
      description?: string;
      properties?: Record<string, unknown>;
      confidence: number;
      /** How sure the structurer is this record is wanted, from its confidence. */
      label?: "certain" | "likely" | "unsure";
      /**
       * Kind + Facets: role-profiles the IS proposes attaching to this entity
       * (a person who is a client + investor). `contextTempId` references
       * another extracted entity's `tempId` (the disambiguating context, e.g.
       * the deal a "client" role hangs off). Threaded through capture.structure
       * → capture.execute, which attaches them AFTER the entity materializes.
       */
      facets?: Array<{
        profileSlug: string;
        status?: string;
        properties?: Record<string, unknown>;
        contextTempId?: string;
      }>;
    }>;
    relations: Array<{
      sourceTempId: string;
      targetTempId: string;
      relationType: string;
    }>;
    followUp: string | StructuredFollowUp | null;
    targetWorkspaceId?: string | null;
    /**
     * The workspace NAME the AI chose, copied verbatim from the candidate list.
     * The backend reconciles this NAME → the real id (the model copies UUIDs
     * unreliably), so this is the authoritative pick signal, not the id above.
     */
    targetWorkspaceName?: string | null;
    /** AI's reason for routing to `targetWorkspaceId` (provenance). */
    targetWorkspaceReason?: string | null;
    /** AI's confidence (0–1) in the `targetWorkspaceId` routing. */
    targetWorkspaceConfidence?: number | null;
    /** Suggested cross-cutting project lens (mirror of `targetWorkspaceId`). */
    targetProjectId?: string | null;
    /** AI's reason for routing to `targetProjectId` (provenance). */
    targetProjectReason?: string | null;
    /** AI's confidence (0–1) in the `targetProjectId` routing. */
    targetProjectConfidence?: number | null;
    /**
     * Optional structured-form spec the IS may emit to drive a guided capture
     * form (mirror of the `targetProject*` routing fields — additive, null-safe).
     */
    formSpec?: DynamicFormSpec | null;
    /**
     * Soft meta-structure suggestions (display-only). Never materialize.
     * Additive / optional — absent when the model has nothing to suggest.
     */
    architectureSuggestions?: Array<{
      kind?:
        | "workspace_template"
        | "new_workspace"
        | "project"
        | "view"
        | "role"
        | "playbook";
      title: string;
      reason?: string;
      confidence?: number;
      payload?: Record<string, unknown>;
    }>;
    /** Honesty markers when an input could not be fully extracted/structured. */
    degraded?: boolean;
    degradedReason?: string;
    /** Summary of the extraction pass when a `file` input was normalized to text. */
    extraction?: {
      kind: string;
      extractor: string;
      metadata?: Record<string, unknown>;
      warnings?: string[];
      /**
       * Extracted body text, for the pod to persist as the document body of a
       * binary capture. Optional: the degraded early-return branch of
       * /api/structure omits it, and older IS builds never sent it.
       */
      text?: string;
      /** True when `text` was truncated by the IS. */
      textTruncated?: boolean;
      /**
       * The FILE was not read (e.g. a photo with no vision model) even when the
       * caption structured — the top-level `degraded` stays false in that case.
       */
      degraded?: boolean;
      degradedReason?: string;
    };
    /**
     * Run facts for the run manifest (`session.metadata.run`). `model` /
     * `provider` are the ones that ANSWERED — null when nothing did, which is
     * exactly when `engine` is "degraded". `promptVersion` is derived from the
     * prompt's content (`structure:<sha256-12>`), so it moves whenever the
     * prompt does. Optional: older IS builds never sent it.
     */
    meta?: {
      engine: "structure" | "degraded";
      model: string | null;
      provider: string | null;
      promptVersion: string;
      /** Where the IS time went (ms). Absent on a degraded answer / older IS. */
      timings?: {
        waitMs: number;
        extractMs: number;
        modelMs: number;
        salvaged: boolean;
      };
    };
  } | null> {
    const controller = new AbortController();
    // Where the call was when it failed: a throw while reading the answer is
    // a cut stream or an unreadable body, not a request that got no answer.
    let phase: "request" | "stream" | "body" = "request";
    try {
      const timer = setTimeout(
        () => controller.abort(),
        input.timeoutMs ?? 25_000
      );
      const abortFromCaller = () => controller.abort();
      options.signal?.addEventListener("abort", abortFromCaller, {
        once: true,
      });
      if (options.signal?.aborted) controller.abort();
      try {
        const response = await fetch(`${this.baseUrl}/api/structure`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-API-Key": this.apiKey,
            ...(options.onProgress ? { Accept: "text/event-stream" } : {}),
          },
          body: JSON.stringify(input),
          signal: controller.signal,
        });
        if (!response.ok) {
          console.warn(
            `[IntelligenceHubClient] structure failed: ${response.status} ${response.statusText} (baseUrl=${this.baseUrl}, hasApiKey=${!!this.apiKey})`
          );
          const body = await response.json().catch(() => null);
          const envelope = failureEnvelopeOf(body);
          // Auth failures are the ONLY failure that should drive re-provisioning;
          // surface them as a typed throw so callers can distinguish them from
          // the graceful `null` we return for every other non-ok status. An
          // ACCOUNT refusal answered 403 (`not_entitled`, `account_inactive`)
          // is not one: the credentials were accepted and the account said
          // no, so it is reported like every other refusal, envelope and all.
          if (
            isAuthStatus(response.status) &&
            !isAccountRefusal(envelope.failure as IsFailureEnvelope | undefined)
          ) {
            throw new IntelligenceAuthError(
              response.status,
              `Intelligence Service rejected credentials: ${response.status} ${response.statusText}`
            );
          }
          reportStructureFailure(options.onFailure, {
            cause: "http",
            status: response.status,
            ...envelope,
          });
          return null;
        }
        if (
          response.headers.get("content-type")?.includes("text/event-stream")
        ) {
          phase = "stream";
          return (await this.readStructureStream(
            response,
            options.onProgress
          )) as Awaited<ReturnType<typeof this.structure>> & {};
        }
        phase = "body";
        return (await response.json()) as Awaited<
          ReturnType<typeof this.structure>
        > & {};
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abortFromCaller);
      }
    } catch (err) {
      // Preserve the auth signal — it must not be flattened into a null.
      if (err instanceof IntelligenceAuthError) throw err;
      console.warn(
        `[IntelligenceHubClient] structure error: ${err instanceof Error ? err.message : String(err)} (baseUrl=${this.baseUrl})`
      );
      reportStructureFailure(
        options.onFailure,
        controller.signal.aborted
          ? { cause: "timeout" }
          : err instanceof StructureFailureError
            ? err.failure
            : phase === "stream"
              ? { cause: "stream" }
              : phase === "body"
                ? { cause: "http", status: 200 }
                : {
                    cause: "network",
                    message: err instanceof Error ? err.message : String(err),
                  }
      );
      return null;
    }
  }

  /**
   * The streamed `/api/structure` answer: progress frames, then ONE
   * `{type:"result", body}` whose body is exactly the JSON path's body.
   *
   * A stream that errors or ends without a result THROWS, so `structure()`'s
   * catch returns the same `null` a failed JSON call returns — a broken stream
   * is a failed read, never an empty structure. Progress frames are forwarded
   * only after `decodeStructureProgressFrame` accepts them; `done` is the
   * pod's to emit, not the IS's, so it is not forwarded.
   */
  private async readStructureStream(
    response: Response,
    onProgress: ((event: StructureProgressEvent) => void) | undefined
  ): Promise<unknown> {
    for await (const frame of iterateSSEDataFrames(response)) {
      if (!frame || typeof frame !== "object") continue;
      const { type, status, body, error } = frame as Record<string, unknown>;
      if (type === "result") {
        // The IS commits to 200 before it knows the outcome, so the real
        // status rides here. Non-200 means what a non-OK JSON response means.
        if (status !== 200) {
          if (typeof status === "number" && isAuthStatus(status)) {
            throw new IntelligenceAuthError(
              status,
              `Intelligence Service rejected credentials: ${status}`
            );
          }
          throw new StructureFailureError(
            {
              cause: "stream",
              ...(typeof status === "number" ? { status } : {}),
              ...failureEnvelopeOf(body),
            },
            `structure stream: result status ${String(status)}`
          );
        }
        if (!body || typeof body !== "object") {
          throw new StructureFailureError(
            { cause: "stream", status: 200 },
            "structure stream: result frame has no body"
          );
        }
        return body;
      }
      if (type === "error") {
        throw new StructureFailureError(
          { cause: "stream" },
          `structure stream error: ${typeof error === "string" ? error : "unknown"}`
        );
      }
      const event = decodeStructureProgressFrame(frame);
      if (!event || event.kind === "done" || !onProgress) continue;
      try {
        onProgress(event);
      } catch (sinkErr) {
        // Progress is an observer: a broken sink must not fail the structure.
        console.warn(
          `[IntelligenceHubClient] structure onProgress threw: ${sinkErr instanceof Error ? sinkErr.message : String(sinkErr)}`
        );
      }
    }
    throw new StructureFailureError(
      { cause: "stream" },
      "structure stream ended without a result frame"
    );
  }

  /**
   * Workspace tie-break (Wave 2, decision D3). Consulted ONLY when the backend
   * resolver reduced placement to >1 pre-approved candidates it couldn't
   * separate deterministically. The model picks one of `candidates` or abstains
   * — it may NOT invent a workspace. `null` workspaceId = abstain (→ the caller
   * keeps the ambient lens / asks). Graceful null on any transport failure, so a
   * tie-break outage degrades to "no move", never fails the capture.
   *
   * The IS decides WHO answers: the JEV decision model when configured (then
   * `decider: "jev"` with a `probabilities` distribution), else its LLM
   * cascade. `allowFallback: false` asks for JEV only — the IS answers 503
   * (→ null here) rather than spending a second LLM call.
   * `allowDecisionModel: false` makes the IS never call JEV for this request;
   * its LLM cascade answers. It is a PER-REQUEST opt-out for a route that
   * should not use the decision model — not a per-pod consent flag (that
   * TypeSafe-only flag was withdrawn 2026-09-20: which processors the fleet
   * uses is an operator decision, uniform across providers). An older IS
   * ignores the flag.
   */
  async workspaceTiebreak(input: {
    content: string;
    candidates: Array<{
      id: string;
      name: string;
      description?: string;
      hint?: string;
    }>;
    facetSlugs?: string[];
    routingMemory?: {
      corrections: Array<{
        textSnippet: string;
        correctWorkspaceName: string;
        wrongWorkspaceName?: string | null;
      }>;
      confirmations: Array<{
        textSnippet: string;
        correctWorkspaceName: string;
      }>;
    } | null;
    allowFallback?: boolean;
    allowDecisionModel?: boolean;
    timeoutMs?: number;
  }): Promise<WorkspaceTiebreakResult | null> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        input.timeoutMs ?? 15_000
      );
      try {
        const response = await fetch(`${this.baseUrl}/api/workspace-tiebreak`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-API-Key": this.apiKey,
          },
          body: JSON.stringify(input),
          signal: controller.signal,
        });
        if (!response.ok) {
          if (isAuthStatus(response.status)) {
            throw new IntelligenceAuthError(
              response.status,
              `Intelligence Service rejected credentials: ${response.status} ${response.statusText}`
            );
          }
          console.warn(
            `[IntelligenceHubClient] workspaceTiebreak failed: ${response.status} ${response.statusText} (baseUrl=${this.baseUrl})`
          );
          return null;
        }
        return (await response.json()) as WorkspaceTiebreakResult;
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      if (err instanceof IntelligenceAuthError) throw err;
      console.warn(
        `[IntelligenceHubClient] workspaceTiebreak error: ${err instanceof Error ? err.message : String(err)} (baseUrl=${this.baseUrl})`
      );
      return null;
    }
  }

  /**
   * Multi-entity structure extraction with SSE streaming.
   * Yields partial results as the LLM generates them, enabling progressive UI rendering.
   * Falls back gracefully — yields nothing on connection failure (no throw).
   */
  async *structureStream(input: {
    text: string;
    url?: string;
    html?: string;
    context?: string;
    hints?: {
      preferredProfiles?: string[];
      existingEntityNames?: string[];
      availableProfiles?: Array<{
        slug: string;
        displayName: string;
        description?: string;
        propertyHints?: string;
      }>;
    };
  }): AsyncGenerator<
    | { type: "partial"; data: Record<string, unknown> }
    | { type: "complete" }
    | { type: "error"; message: string }
  > {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(`${this.baseUrl}/api/structure-stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": this.apiKey,
        },
        body: JSON.stringify(input),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) return;

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split("\n\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            if (line.startsWith("data: ")) {
              try {
                yield JSON.parse(line.slice(6));
              } catch {
                /* skip malformed */
              }
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      // Graceful failure — caller gets no events
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Bulk multi-entity extraction with SSE streaming.
   *
   * Accepts up to 200 items; the IS runs `runStructure` for each with
   * bounded concurrency (default 4, max 8) and streams per-item results.
   *
   * Yields events as they arrive. If the caller disconnects (via
   * `signal`), in-flight LLM calls are aborted on the server.
   *
   * Used by hydration-style onboarding (LinkedIn, markdown dumps, Apple
   * Notes exports) so we don't ping /api/structure 340 times client-side.
   */
  async *structureBulk(
    input: {
      items: Array<{
        clientId: string;
        text?: string;
        html?: string;
        url?: string;
        context?: string;
        sourceHint?: string;
      }>;
      hints?: {
        availableProfiles?: Array<{
          slug: string;
          displayName: string;
          description?: string;
          propertyHints?: string;
        }>;
      };
      concurrency?: number;
    },
    signal?: AbortSignal
  ): AsyncIterable<
    | { type: "item-start"; clientId: string }
    | {
        type: "item-complete";
        clientId: string;
        result: {
          entities: Array<{
            tempId: string;
            profileSlug: string;
            title: string;
            description?: string;
            properties?: Record<string, unknown>;
            confidence: number;
          }>;
          relations: Array<{
            sourceTempId: string;
            targetTempId: string;
            relationType: string;
          }>;
          followUp: string | StructuredFollowUp | null;
          formSpec?: DynamicFormSpec | null;
        };
      }
    | { type: "item-error"; clientId: string; error: string }
    | {
        type: "batch-complete";
        totalCompleted: number;
        totalErrored: number;
      }
    | { type: "error"; message: string }
  > {
    const controller = new AbortController();
    const abortListener = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", abortListener, { once: true });
    }

    try {
      const response = await fetch(`${this.baseUrl}/api/structure-bulk`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": this.apiKey,
          Accept: "text/event-stream",
        },
        body: JSON.stringify(input),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        const text = await response.text().catch(() => "<unreadable>");
        yield {
          type: "error",
          message: `structureBulk HTTP ${response.status}: ${text.slice(0, 200)}`,
        };
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split("\n\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            try {
              yield JSON.parse(line.slice(6));
            } catch {
              // skip malformed
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        yield {
          type: "error",
          message: err instanceof Error ? err.message : String(err),
        };
      }
    } finally {
      if (signal) signal.removeEventListener("abort", abortListener);
    }
  }

  /**
   * Bulk CSV-mapping analysis.
   *
   * Given the headers + a few sample rows of a tabular bulk input plus the
   * workspace's available profiles, returns a plan describing how each column
   * should be routed to entity types, properties and relation metadata.
   *
   * Read-only — the caller shows the plan to the user, no mutations happen.
   * Falls back gracefully — returns null on failure.
   */
  async analyzeBulkMapping(input: {
    headers: string[];
    sampleRows: string[][];
    intent: string;
    availableProfiles: Array<{
      slug: string;
      displayName: string;
      description?: string;
      propertyHints?: string;
    }>;
    availableRelations?: string[];
    contextHint?: string;
  }): Promise<ImportAnalysisPlan | null> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25_000);
      try {
        const response = await fetch(
          `${this.baseUrl}/api/analyze-bulk-mapping`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-API-Key": this.apiKey,
            },
            body: JSON.stringify(input),
            signal: controller.signal,
          }
        );
        if (!response.ok) {
          const body = await response.text().catch(() => "<unreadable>");
          console.warn(
            `[IntelligenceHubClient] analyzeBulkMapping failed: ${response.status} ${response.statusText} (baseUrl=${this.baseUrl}, hasApiKey=${!!this.apiKey}, body=${body.slice(0, 500)})`
          );
          return null;
        }
        return (await response.json()) as ImportAnalysisPlan;
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      console.warn(
        `[IntelligenceHubClient] analyzeBulkMapping error: ${err instanceof Error ? err.message : String(err)} (baseUrl=${this.baseUrl})`
      );
      return null;
    }
  }

  /**
   * Can this IS transcribe right now? `GET /api/transcribe` — resolution only,
   * no provider call. An IS build without the route (404) answers
   * `{ available: false, reason: "is_route_missing" }`; any other failure
   * THROWS — an unreachable IS is not "transcription off".
   */
  async transcriptionStatus(): Promise<TranscriptionStatus> {
    const response = await fetchWithTimeout(
      `${this.baseUrl}/api/transcribe`,
      { headers: { "X-API-Key": this.apiKey } },
      5_000
    );
    if (response.status === 404) {
      return {
        available: false,
        model: null,
        provider: null,
        reason: "is_route_missing",
      };
    }
    if (isAuthStatus(response.status)) {
      throw new IntelligenceAuthError(response.status);
    }
    if (!response.ok) {
      throw new Error(
        `Intelligence Service transcription status failed: HTTP ${response.status}`
      );
    }
    const body = (await response.json()) as Partial<TranscriptionStatus>;
    return {
      available: body.available === true,
      model: body.model ?? null,
      provider: body.provider ?? null,
    };
  }

  /**
   * Synchronous speech-to-text — `POST /api/transcribe`. Every answer the IS
   * gives is returned as a value (`ok: false` carries its status + `code`);
   * only a network failure or rejected credentials THROW.
   */
  async transcribe(
    input: { content: string; mimeType: string; language?: string },
    options: { signal?: AbortSignal } = {}
  ): Promise<TranscribeOutcome> {
    const response = await fetchWithTimeout(
      `${this.baseUrl}/api/transcribe`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": this.apiKey,
        },
        body: JSON.stringify(input),
      },
      // The IS gives the provider 60s; leave room for the upload itself.
      75_000,
      options.signal
    );
    if (isAuthStatus(response.status)) {
      throw new IntelligenceAuthError(response.status);
    }
    const body = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (response.ok && body && typeof body.text === "string") {
      return {
        ok: true,
        text: body.text,
        ...(typeof body.language === "string"
          ? { language: body.language }
          : {}),
        ...(typeof body.durationMs === "number"
          ? { durationMs: body.durationMs }
          : {}),
        model: typeof body.model === "string" ? body.model : null,
        provider: typeof body.provider === "string" ? body.provider : null,
      };
    }
    return {
      ok: false,
      status: response.status,
      code:
        typeof body?.code === "string"
          ? body.code
          : response.status === 404
            ? "is_route_missing"
            : // An edge/body limit that answers before the route speaks no code.
              response.status === 413
              ? "audio_too_large"
              : "is_invalid_response",
      error:
        typeof body?.error === "string"
          ? body.error
          : `Intelligence Service answered HTTP ${response.status}`,
    };
  }

  /**
   * Label a note's units for an import, `POST /api/import/label`
   * (`ImportLabelRequest`). Every answer is returned as a value; an IS without
   * the route answers `code: "is_route_missing"`. Only rejected credentials
   * throw.
   */
  async importLabel(
    input: ImportLabelRequest,
    options: { timeoutMs?: number } = {}
  ): Promise<ImportLabelOutcome> {
    let response: Response;
    try {
      response = await fetchWithTimeout(
        `${this.baseUrl}/api/import/label`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-API-Key": this.apiKey,
          },
          body: JSON.stringify(input),
        },
        options.timeoutMs ?? 60_000
      );
    } catch (err) {
      return {
        ok: false,
        status: 0,
        code: "is_unreachable",
        error: err instanceof Error ? err.message : String(err),
      };
    }
    if (isAuthStatus(response.status)) {
      throw new IntelligenceAuthError(response.status);
    }
    const body = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const code = typeof body?.code === "string" ? body.code : undefined;
    if (response.ok && body && Array.isArray(body.units)) {
      return { ok: true, answer: body as unknown as ImportLabelAnswer };
    }
    return {
      ok: false,
      status: response.status,
      code:
        code ??
        (response.status === 404 ? "is_route_missing" : "is_invalid_response"),
      error:
        typeof body?.error === "string"
          ? body.error
          : `Intelligence Service answered HTTP ${response.status}`,
    };
  }

  /**
   * Health check
   */
  async healthCheck(): Promise<boolean> {
    try {
      const response = await fetchWithTimeout(
        `${this.baseUrl}/health`,
        {},
        5_000
      );
      return response.ok;
    } catch {
      return false;
    }
  }
}

// Singleton instance
export const intelligenceHubClient = new IntelligenceHubClient();

/** @alias IntelligenceHubClient */
export const AgentHubClient = IntelligenceHubClient;
