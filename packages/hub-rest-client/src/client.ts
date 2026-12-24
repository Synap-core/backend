/**
 * HubRestClient — typed HTTP client for the Synap Hub Protocol REST API.
 *
 * Uses the native `fetch` API (Node.js >= 18, browsers, Deno, Bun).
 * Zero runtime dependencies.
 *
 * @example
 * ```ts
 * const client = new HubRestClient({
 *   podUrl: "https://my-pod.synap.live",
 *   apiKey: "synap_hub_live_...",
 * });
 *
 * const entities = await client.searchEntities("meeting notes", { profileSlug: "note" });
 * ```
 */

import {
  HubApiError,
  HubOutcomeUnknownError,
  HubWritePendingError,
} from "./errors.js";

/**
 * Retry backoff tuning for `fetchWithRetry`.
 * MAX_RETRY_AFTER_MS caps how long a single attempt will honor a server's
 * `Retry-After` — a request-scoped HTTP client has no business blocking a
 * caller for minutes; a value above the cap means "not worth retrying
 * within this call" and the loop gives up rather than stalling on it.
 */
const RETRY_BASE_DELAY_MS = 1_000;
const RETRY_MAX_BACKOFF_MS = 10_000;
const MAX_RETRY_AFTER_MS = 30_000;

/** Methods that mutate server state: never re-sent once they may have landed. */
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Network error codes that mean the request never left this machine (no
 * connection was made), so re-sending a write cannot duplicate it. Anything
 * else (a timeout, a reset, a torn response) may have reached the pod.
 */
const FAILED_BEFORE_SEND_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/** True when `err` (or a cause in its chain) says no connection was made. */
function failedBeforeSend(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; cur && depth < 5; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string" && FAILED_BEFORE_SEND_CODES.has(code)) {
      return true;
    }
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Statuses that say nothing about whether a write landed: the pod's request
 * timeout answers 503 after its handler wrote, and an edge answers 502/504/408
 * while the pod keeps working.
 */
const OUTCOME_UNKNOWN_STATUSES = new Set([408, 502, 503, 504]);

/**
 * The caller's budget for a write, in ms: the pod answers 202 `pending` before
 * it runs out instead of letting this client hang up on a write that goes on
 * (backend `hub-request-guard.ts`, `DEADLINE_HEADER`).
 */
const DEADLINE_HEADER = "X-Synap-Deadline-Ms";

/** One guarded write read back by its id (`GET /api/hub/operations/:id`). */
export interface HubOperation {
  operationId: string;
  /** `lost`: its request died before it ended; it may or may not have landed. */
  status: "running" | "done" | "failed" | "lost";
  /** The write's own answer, once it ended. */
  answer?: { status: number; contentType: string | null; body: unknown };
}

const PENDING_POLL_START_MS = 1_000;
const PENDING_POLL_MAX_MS = 5_000;

/**
 * Combine a caller's `AbortSignal` with this attempt's timeout signal.
 *
 * SAME PORTABILITY CLASS AS the old Idempotency-Key minting (`crypto`), found while fixing it —
 * but NOT, unlike that one, a live bug. Stated precisely so nobody cites this
 * as a fixed outage: `AbortSignal.any` is Node **20.3+** / Chrome 116+ /
 * Safari 17.4+, while this package's header claims "Node.js >= 18, browsers,
 * Deno, Bun, and Raycast extensions". So it WOULD throw
 * `TypeError: AbortSignal.any is not a function` on those hosts — but only for
 * a caller that passes `signal`, and today NO PUBLIC METHOD accepts one: the
 * parameter exists on `private fetchWithRetry` and the three `protected
 * request*` helpers only. The path is reachable by a SUBCLASS, not by a
 * consumer.
 *
 * Guarded anyway because it is three lines, the baseline claim is real, and the
 * moment a public method grows a `signal` option this becomes the crypto bug
 * again — on a host we already know exists.
 *
 * The fallback wires both sources into one controller by hand, which is what
 * `AbortSignal.any` does. Listeners are `once` and the controller is discarded
 * with the attempt, so nothing accumulates across retries.
 */
function combineAbortSignals(
  caller: AbortSignal | undefined,
  timeout: AbortSignal
): AbortSignal {
  if (!caller) return timeout;
  const anyFn = (
    AbortSignal as unknown as {
      any?: (signals: AbortSignal[]) => AbortSignal;
    }
  ).any;
  if (typeof anyFn === "function") return anyFn([caller, timeout]);

  const controller = new AbortController();
  for (const src of [caller, timeout]) {
    if (src.aborted) {
      controller.abort(src.reason);
      return controller.signal;
    }
    src.addEventListener("abort", () => controller.abort(src.reason), {
      once: true,
    });
  }
  return controller.signal;
}

/**
 * Same 4xx-is-terminal rule as `isRetryableHubError` in
 * @synap/intelligence-client (408/429 are 4xx by number but temporal by
 * meaning — the request can succeed later with the same payload). Not
 * imported: this package is deliberately zero-runtime-dependency (see file
 * header) and intelligence-client pulls in @synap/database transitively;
 * this also classifies a bare status code before any error object exists,
 * a different point in the pipeline than the thrown-error check it mirrors.
 */
function isRetryableStatus(status: number): boolean {
  if (status === 408 || status === 429) return true;
  return status >= 500;
}

/** Parse `Retry-After` (delay-seconds or HTTP-date) into a millisecond delay. */
/** A 503 the pod answered `WRITE_LOOKUP_FAILED`: it sent nothing (`outcome: "not_sent"`). */
async function isWriteLookupFailed(res: Response): Promise<boolean> {
  if (res.status !== 503) return false;
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { code?: unknown } | null;
  return body?.code === "WRITE_LOOKUP_FAILED";
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
  const dateMs = Date.parse(header);
  if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

/** Exponential backoff with full jitter (AWS-style), capped. */
function backoffWithJitter(attempt: number): number {
  const cap = Math.min(
    RETRY_MAX_BACKOFF_MS,
    RETRY_BASE_DELAY_MS * 2 ** (attempt - 1)
  );
  return Math.random() * cap;
}
import type {
  HubEntity,
  HubChannel,
  HubWorkspace,
  HubUser,
  HubMemoryResult,
  HubListResponse,
  HubSingleResponse,
  HubWorkspacesListResponse,
  CreateEntityInput,
  UpdateEntityInput,
  StoreMemoryInput,
  SendToChannelInput,
  CaptureStructureInput,
  CaptureStructureResponse,
  CaptureExecuteInput,
  CaptureExecuteResponse,
  AskResponse,
  KnowledgeAnswerResponse,
  KnowledgeAnswerDetail,
  HubEntityUpdateResult,
  HubDiagnoseInput,
  HubDiagnoseResult,
  CreateFocusSessionInput,
  CreateFocusSessionResult,
  HubFocusSession,
  ListFocusSessionsOptions,
  HubFocusSessionListItem,
  GetWorkGraphOptions,
  HubWorkGraph,
  GetFocusSessionOptions,
  HubFocusSessionWithContinuation,
  UpdateFocusSessionInput,
  UpdateFocusSessionResult,
  CompleteFocusSessionInput,
  CompleteFocusSessionResult,
  RerunFocusSessionInput,
  RerunFocusSessionResult,
  HubDocument,
  HubRelation,
  HubEntityNeighbours,
  HubGraphResult,
  HubConnectionsResult,
  HubProfile,
  HubPropertyDef,
  HubDiscoverResult,
  HubDiscoverOptions,
  HubOrientOptions,
  HubOrientResult,
  HubThread,
  HubMessage,
  HubThreadContext,
  HubProposal,
  HubFileUrl,
  HubView,
  HubSurfaceAnchorKind,
  HubSurfacesForObject,
  HubSurfaceRef,
  HubCreateSurfaceInput,
  HubCreateSurfaceResult,
  HubAttachSurfaceInput,
  HubAttachSurfaceResult,
  HubDetachSurfaceResult,
  HubWidgetDefinition,
  HubSearchResult,
  HubCommand,
  HubAgentUser,
  HubUserContext,
  HubGovernanceResult,
  CreateThreadInput,
  CreateRelationInput,
  CreateProjectInput,
  HubCreateProjectResult,
  HubProject,
  UpdateProjectInput,
  HubUpdateProjectResult,
  HubLinkProjectWorkspaceResult,
  ReviseProposalInput,
  DeclareWorkspaceSourceInput,
  AttachFacetInput,
  HubAttachFacetResult,
  CreateViewInput,
  UpdateViewInput,
  ArrangeBentoViewInput,
  HubBentoArrangementResult,
  ExecuteCommandInput,
  CreateDocumentInput,
  UpdateDocumentInput,
  CreateDocumentProposalInput,
  PatchDocumentInput,
  HubDocumentProposalResult,
  HubCapability,
  HubCapabilityCatalogResult,
  HubRunnableCapabilityActionsResult,
  ExecuteCapabilityInput,
  ExecuteCapabilityResult,
  ListAgentSkillsOptions,
  HubAgentSkillsResult,
  HubAgentSkill,
  GetCapabilityBriefsInput,
  HubCapabilityBriefsResult,
  SubmitCaptureGraphInput,
  SubmitCaptureGraphResult,
  HubAutomation,
  CreateAutomationInput,
  UpdateAutomationInput,
  AutomationStatus,
  CreateProfileInput,
  HubCreateProfileResult,
  CreateWorkspaceFromDefinitionInput,
  HubWorkspaceFromDefinitionResult,
  DefineCellInput,
  HubDefineCellResult,
  ListPlaybooksOptions,
  HubPlaybook,
  HubPlaybookPage,
  CreatePlaybookInput,
  HubCreatePlaybookResult,
  RunPlaybookInput,
  HubRunPlaybookResult,
  CreateSkillInput,
  HubCreateSkillResult,
  CreateRuleInput,
  HubCreateRuleResult,
  ReactionKind,
  ReactionLens,
  HubReactionEvent,
  CreateNotificationInput,
  HubWebhookDelivery,
} from "./types.js";
import type {
  AdvanceTrackInput,
  FocusSessionTrackScope,
  HubAdvanceTrackResult,
  HubStartStageSessionResult,
  HubStartTrackResult,
  HubTrack,
  HubTrackStatus,
  HubTrackWriteResult,
  ReopenTrackInput,
  ConvertToGoalInput,
  HubConvertToGoalResult,
  TrackCloseInput,
  UpdateTrackInput,
  AcceptTrackCriterionInput,
  ListTracksOptions,
  ListAllTracksOptions,
  HubTrackPage,
  StartStageSessionInput,
  StartTrackInput,
} from "./tracks.js";
import type {
  AddTrackParticipantInput,
  AnswerTrackCommitmentInput,
  HubTrackParticipantsResult,
} from "./track-participants.js";
import type {
  GrantProfileAccessInput,
  HubArchiveWorkspaceResult,
  HubGrantProfileAccessResult,
  HubMoveEntitiesResult,
  HubRenameWorkspaceResult,
  MoveEntitiesInput,
} from "./space-ops.js";

export interface HubRestClientConfig {
  /** Pod URL, e.g. https://my-pod.synap.live */
  podUrl: string;
  /** Hub Protocol API key (Bearer token) */
  apiKey: string;
  /**
   * Default workspace ID for a call that names none: reads, and every write
   * that places content (`createEntity`, `submitCaptureGraph`,
   * `executeCapability`, relations, facets, threads, views, documents...), so
   * what you create shows in your next list scoped to it. Definitions keep
   * their own home when you name none: `createProject`, `createSkill` and
   * `defineCell` stay pod-wide, `runPlaybook` runs in the playbook's own
   * workspace. For a pod-wide entity, use a client with no default.
   */
  workspaceId?: string;
  /** Optional request timeout in ms (default: 30000). Fallback when read/write timeouts are unset. */
  timeoutMs?: number;
  /** Optional read (GET) timeout in ms (default: timeoutMs ?? 30000). */
  readTimeoutMs?: number;
  /** Optional write (non-GET) timeout in ms (default: timeoutMs ?? 30000). */
  writeTimeoutMs?: number;
  /**
   * Max attempts for a request (default: 3). Retries ONLY on network failure or
   * 5xx — never on 4xx, never on a caller-provided abort. Set to 1 to disable.
   */
  maxAttempts?: number;
  /**
   * How long a write that answered 202 `pending` is followed through
   * `GET /operations/:id` before the call throws `HubWritePendingError`
   * (default: 60000). The pod keeps running it either way.
   */
  pendingWaitMs?: number;
}

function normalizeUrl(url: string): string {
  return url.replace(/\/$/, "");
}

function formatHubErrorMessage(
  status: number,
  statusText: string,
  errorBody: unknown
): string {
  let detail = "";
  if (errorBody && typeof errorBody === "object" && "error" in errorBody) {
    detail = String((errorBody as { error: unknown }).error);
  }
  const base = `Hub API error: ${status} ${statusText}`;
  let msg = detail ? `${base} — ${detail}` : base;
  if (status === 403 && /hub-protocol\.write/i.test(detail)) {
    msg +=
      " Create or reconnect an API key that includes the hub-protocol.write scope (Settings → API keys on your pod).";
  }
  return msg;
}

/**
 * Unwrap a Hub list body into a plain array.
 *
 * The Hub does NOT have one list envelope. Endpoints return, variously:
 *   - a bare array                       (`/views`, `/commands`, `/entities`, …)
 *   - `{ data: [...] }`                  (the nominal envelope)
 *   - `{ <resourceName>: [...] }`        (`/relations`, `/proposals`,
 *                                         `/property-defs`, `/automations`)
 *   - `{ items: [...], lens }`           (`/subscriptions`)
 *
 * `envelopeKey` names the resource-specific key for that last family. Passing
 * it is NOT optional decoration: without it a `{ relations: [...] }` body falls
 * through to `[]`, and the caller sees an empty list instead of an error. That
 * is exactly what happened — FIVE methods here returned `[]` unconditionally,
 * on every call, for as long as they have existed:
 * `getRelations`, `listProposals`, `listPropertyDefs`, `listAutomations`,
 * `listSubscriptions`. All five verified live against a pod.
 *
 * The `{ workspaces }` case had already been found ONCE and fixed with a
 * bespoke `unwrapWorkspacesResponse` helper, whose comment noted the exact
 * defect — and it was never generalized, so the same bug kept shipping. That
 * helper is now folded in here: one door, no second table to drift.
 *
 * If you add a list method, CHECK THE BODY the route actually returns (curl it)
 * rather than assuming `{ data }`. A silent `[]` is indistinguishable from an
 * empty result at every call site.
 */
function unwrapList<T>(
  // `object` (not `Record<string, unknown>`) so declared interfaces without an
  // index signature — e.g. `HubWorkspacesListResponse` — are accepted too.
  result: T[] | HubListResponse<T> | object,
  envelopeKey?: string
): T[] {
  if (Array.isArray(result)) return result;
  if (!result || typeof result !== "object") return [];
  const obj = result as Record<string, unknown>;
  if (Array.isArray(obj.data)) return obj.data as T[];
  if (envelopeKey && Array.isArray(obj[envelopeKey])) {
    return obj[envelopeKey] as T[];
  }
  return [];
}

function unwrapSingle<T>(result: T | HubSingleResponse<T>): T {
  if (result && typeof result === "object" && "data" in result) {
    return (result as HubSingleResponse<T>).data;
  }
  return result as T;
}

export class HubRestClient {
  private readonly base: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly readTimeoutMs: number;
  private readonly writeTimeoutMs: number;
  private readonly maxAttempts: number;
  private readonly pendingWaitMs: number;
  readonly workspaceId: string | undefined;

  /** Cached from GET /users/me — avoids repeated identity calls. */
  private resolvedUserId: string | null = null;

  constructor(config: HubRestClientConfig) {
    this.base = normalizeUrl(config.podUrl);
    this.headers = {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    };
    this.workspaceId = config.workspaceId;
    this.timeoutMs = config.timeoutMs ?? 30_000;
    this.readTimeoutMs = config.readTimeoutMs ?? this.timeoutMs;
    this.writeTimeoutMs = config.writeTimeoutMs ?? this.timeoutMs;
    this.maxAttempts = Math.max(1, config.maxAttempts ?? 3);
    this.pendingWaitMs = Math.max(0, config.pendingWaitMs ?? 60_000);
  }

  /** User id for the current API key (Hub REST requires userId on several GETs). */
  private async resolveUserId(): Promise<string> {
    if (this.resolvedUserId) return this.resolvedUserId;
    const me = await this.getMe();
    this.resolvedUserId = me.id;
    return me.id;
  }

  /**
   * The ONE shared request loop. Per-method timeout (GET = read, else write, or a
   * caller override) + up to `maxAttempts` with jittered exponential backoff.
   * Retries on a network failure, 5xx, or a 408/429 (temporal 4xx — see
   * `isRetryableStatus`); NEVER on any other 4xx or a caller abort. A 429/503
   * `Retry-After` is honored (capped — see `MAX_RETRY_AFTER_MS`) in place of the
   * computed backoff. Returns the raw `Response` for any non-retried status (ok
   * OR a terminal 4xx) — the typed entry points below decide how to interpret
   * it. This is the single source of retry/timeout truth, shared by the CLI and
   * the IS's `ISHubClient` (which reuses the protected entry points rather than
   * re-implementing fetch).
   *
   * A WRITE (POST/PUT/PATCH/DELETE) is re-sent only when it cannot have
   * reached the pod: a connection that was never made
   * (`FAILED_BEFORE_SEND_CODES`) or a 429 (the rate limiter refuses before any
   * handler runs). After a timeout, a reset or a 408/502/503/504 it throws
   * `HubOutcomeUnknownError` instead, and another 5xx is returned to the
   * caller as terminal: the pod's idempotency cache is per process and keeps a
   * response only once the first request has finished, so re-sending a write
   * still running there ran it twice (findings 3cbfd0fa, 26aa479c). Reads keep
   * the full retry policy.
   *
   * THE WRITE PROTOCOL (backend `guarded-write.ts`): a write carries
   * `X-Synap-Deadline-Ms` (its per-attempt timeout), so the pod answers 202
   * `pending` + `operationId` before this client hangs up; that answer, and a
   * 409 `IN_PROGRESS` that names an operation, are followed to the write's own
   * answer (`settleWrite`) or end in `HubWritePendingError`. A 503
   * `WRITE_LOOKUP_FAILED` means NOTHING was sent: it is retried like a 429.
   * A 422 `IDEMPOTENCY_KEY_REUSED` is terminal (`HubApiError.code`).
   *
   * The client mints no `Idempotency-Key`: a write is never re-sent once it
   * may have reached the pod, so a key per call protected nothing and cost
   * the pod a durable write receipt for every write. A caller that can name
   * its write stably (an agent turn + tool call) passes its own key via
   * `extraHeaders`; the pod's write receipts then answer a retry with the
   * first write's result.
   */
  private async fetchWithRetry(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    timeoutMsOverride?: number,
    extraHeaders?: Record<string, string>
  ): Promise<Response> {
    const url = `${this.base}${path}`;
    const perAttemptTimeout =
      timeoutMsOverride ??
      (method.toUpperCase() === "GET"
        ? this.readTimeoutMs
        : this.writeTimeoutMs);

    const headers: Record<string, string> = extraHeaders
      ? { ...this.headers, ...extraHeaders }
      : { ...this.headers };
    const isWrite = MUTATING_METHODS.has(method.toUpperCase());
    if (
      isWrite &&
      !Object.keys(headers).some(
        (h) => h.toLowerCase() === DEADLINE_HEADER.toLowerCase()
      )
    ) {
      headers[DEADLINE_HEADER] = String(perAttemptTimeout);
    }
    const outcomeUnknown = (statusCode?: number, cause?: unknown) =>
      new HubOutcomeUnknownError({
        method: method.toUpperCase(),
        path,
        idempotencyKey:
          headers["Idempotency-Key"] ?? headers["idempotency-key"],
        statusCode,
        cause,
      });

    let lastError: unknown;
    let lastNotSent: Response | null = null;
    let retryAfterMs: number | null = null;
    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      if (attempt > 0) {
        const delay = retryAfterMs ?? backoffWithJitter(attempt);
        await new Promise((r) => setTimeout(r, delay));
        retryAfterMs = null;
      }
      const timeout = AbortSignal.timeout(perAttemptTimeout);
      const combined = combineAbortSignals(signal, timeout);
      try {
        const res = await fetch(url, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: combined,
        });
        if (!isRetryableStatus(res.status)) {
          // ok or terminal 4xx — caller decides; a write the pod took as
          // pending is followed to its answer first.
          return isWrite
            ? await this.settleWrite(res, method, path, signal)
            : res;
        }
        // 503 WRITE_LOOKUP_FAILED: the pod sent nothing, so a re-send is safe.
        const notSent = isWrite && (await isWriteLookupFailed(res));
        if (notSent) {
          // Only the last refusal is kept for the final error: free the rest.
          void lastNotSent?.body?.cancel().catch(() => undefined);
          lastNotSent = res;
        }
        if (isWrite && res.status !== 429 && !notSent) {
          // The write reached the pod: never re-send it from here.
          if (OUTCOME_UNKNOWN_STATUSES.has(res.status)) {
            throw outcomeUnknown(res.status);
          }
          return res; // another 5xx: terminal, the caller reads its body
        }
        if (res.status === 429 || res.status === 503) {
          const honored = parseRetryAfterMs(res.headers.get("retry-after"));
          if (honored !== null && honored > MAX_RETRY_AFTER_MS) {
            // Server says "not soon" — waiting it out here would stall this
            // call far past its own purpose. Give up now instead of hanging.
            throw new HubApiError(
              `HTTP ${res.status} with Retry-After beyond ${MAX_RETRY_AFTER_MS}ms — not retrying`,
              res.status
            );
          }
          retryAfterMs = honored;
        }
        if (!notSent) void res.body?.cancel().catch(() => undefined);
        lastError = new Error(`HTTP ${res.status}`); // 5xx/408/429 — retry until exhausted
      } catch (err) {
        if (signal?.aborted) throw err; // caller asked to abort — honor it
        if (err instanceof HubApiError) throw err; // Retry-After too long — give up now
        if (err instanceof HubOutcomeUnknownError) throw err;
        if (err instanceof HubWritePendingError) throw err;
        if (isWrite && !failedBeforeSend(err)) {
          throw outcomeUnknown(undefined, err);
        }
        lastError = err; // network/abort-timeout, or a write never sent — retry
      }
    }
    if (lastNotSent) throw await this.toHubError(lastNotSent);
    throw lastError;
  }

  /**
   * A guarded write the pod answered 202 `pending` (or a twin 409
   * `IN_PROGRESS` that names the operation): follow it through
   * `GET /operations/:id` until it ends, and return the write's OWN answer as
   * a Response (its status and body), so every typed entry point reads it as
   * if the first call had answered. Still running after `pendingWaitMs`:
   * `HubWritePendingError`. `lost` (its request died first): the outcome is
   * unknown. Any other response is returned untouched.
   */
  private async settleWrite(
    res: Response,
    method: string,
    path: string,
    signal?: AbortSignal
  ): Promise<Response> {
    if (res.status !== 202 && res.status !== 409) return res;
    const peek = (await res
      .clone()
      .json()
      .catch(() => null)) as {
      outcome?: unknown;
      code?: unknown;
      operationId?: unknown;
    } | null;
    const operationId =
      typeof peek?.operationId === "string" ? peek.operationId : null;
    const pending =
      res.status === 202
        ? peek?.outcome === "pending"
        : peek?.code === "IN_PROGRESS";
    if (!pending || !operationId) return res;
    // The 202/409 body was read through a clone: release the original.
    void res.body?.cancel().catch(() => undefined);

    const give = (code: "pending" | "unknown", cause?: unknown): never => {
      throw code === "pending"
        ? new HubWritePendingError({
            method: method.toUpperCase(),
            path,
            operationId,
          })
        : new HubOutcomeUnknownError({
            method: method.toUpperCase(),
            path,
            cause,
          });
    };
    const until = Date.now() + this.pendingWaitMs;
    const honored = parseRetryAfterMs(res.headers.get("retry-after"));
    let delay = Math.min(honored ?? PENDING_POLL_START_MS, PENDING_POLL_MAX_MS);
    for (;;) {
      const left = until - Date.now();
      if (left <= 0) return give("pending");
      await new Promise((r) => setTimeout(r, Math.min(delay, left)));
      if (signal?.aborted) throw signal.reason ?? new Error("aborted");
      // The operation id is known: a failed poll (404, 5xx, network) never
      // hides it. The write is running or done, so end as pending with the id.
      // The poll never waits past the deadline: its budget is what is left.
      let op: HubOperation;
      try {
        const budget = until - Date.now();
        if (budget <= 0) return give("pending");
        op = await this.pollOperation(operationId, budget, signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        return give("pending");
      }
      if (op.status === "lost") {
        return give("unknown", new Error(`operation ${operationId} was lost`));
      }
      if ((op.status === "done" || op.status === "failed") && op.answer) {
        const { status, contentType, body } = op.answer;
        const text =
          body === null || body === undefined
            ? ""
            : typeof body === "string"
              ? body
              : JSON.stringify(body);
        const noBody = status === 204 || status === 205 || status === 304;
        return new Response(noBody ? null : text, {
          status,
          headers: { "Content-Type": contentType ?? "application/json" },
        });
      }
      delay = Math.min(Math.round(delay * 1.5), PENDING_POLL_MAX_MS);
    }
  }

  /** One poll of `getOperation`, bounded by `budgetMs` (retries included). */
  private async pollOperation(
    operationId: string,
    budgetMs: number,
    signal?: AbortSignal
  ): Promise<HubOperation> {
    const bounded = combineAbortSignals(signal, AbortSignal.timeout(budgetMs));
    const res = await this.fetchWithRetry(
      "GET",
      `/api/hub/operations/${encodeURIComponent(operationId)}`,
      undefined,
      bounded,
      budgetMs
    );
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined);
      throw new HubApiError(`HTTP ${res.status}`, res.status);
    }
    return this.parseBody<HubOperation>(res);
  }

  /**
   * Read a guarded write that answered `pending` (`GET /api/hub/operations/:id`):
   * `running`, `done` / `failed` with the write's own answer, or `lost`.
   * A 404 (no such operation for this caller) throws `HubApiError`.
   */
  async getOperation(
    operationId: string,
    signal?: AbortSignal
  ): Promise<HubOperation> {
    return this.request<HubOperation>(
      "GET",
      `/api/hub/operations/${encodeURIComponent(operationId)}`,
      undefined,
      signal
    );
  }

  /** Build a HubApiError from a non-ok Response (reads the JSON error body). */
  private async toHubError(res: Response): Promise<HubApiError> {
    const errorBody = await res.json().catch(() => ({}));
    return new HubApiError(
      formatHubErrorMessage(res.status, res.statusText, errorBody),
      res.status,
      errorBody
    );
  }

  /** Parse a 2xx body, tolerating an empty/204 response (returns undefined). */
  private async parseBody<T>(res: Response): Promise<T> {
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /**
   * Typed JSON request — throws `HubApiError` on any non-2xx. Protected so the IS
   * subclass reuses it. Tolerates an empty/204 body (returns `undefined`).
   */
  protected async request<T>(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    extraHeaders?: Record<string, string>
  ): Promise<T> {
    const res = await this.fetchWithRetry(
      method,
      path,
      body,
      signal,
      undefined,
      extraHeaders
    );
    if (!res.ok) throw await this.toHubError(res);
    return this.parseBody<T>(res);
  }

  /**
   * Like `request<T>` but returns `null` on 404/403 (the "absent/forbidden →
   * empty" contract several IS reads use) instead of throwing.
   */
  protected async requestOrNull<T>(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    extraHeaders?: Record<string, string>
  ): Promise<T | null> {
    const res = await this.fetchWithRetry(
      method,
      path,
      body,
      signal,
      undefined,
      extraHeaders
    );
    if (res.status === 404 || res.status === 403) return null;
    if (!res.ok) throw await this.toHubError(res);
    return this.parseBody<T | null>(res);
  }

  /**
   * The raw `Response` (same retry/timeout infra), for the few callers that read
   * `.text()`, branch on status themselves, or need a per-call timeout override.
   */
  protected async requestRaw(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    timeoutMsOverride?: number,
    extraHeaders?: Record<string, string>
  ): Promise<Response> {
    return this.fetchWithRetry(
      method,
      path,
      body,
      signal,
      timeoutMsOverride,
      extraHeaders
    );
  }

  // ─── Identity ─────────────────────────────────────────────────────────────

  async getMe(): Promise<HubUser> {
    return this.request<HubUser>("GET", "/api/hub/users/me");
  }

  async getWorkspaces(): Promise<HubWorkspace[]> {
    const result = await this.request<
      HubWorkspace[] | HubListResponse<HubWorkspace> | HubWorkspacesListResponse
    >("GET", "/api/hub/workspaces");
    return unwrapList<HubWorkspace>(result, "workspaces");
  }

  async provisionAgentWorkspace(input: {
    agentUserId: string;
    workspaceName?: string;
  }): Promise<{ workspaceId: string; created: boolean }> {
    return this.request<{ workspaceId: string; created: boolean }>(
      "POST",
      "/api/hub/workspaces/provision-agent",
      input
    );
  }

  /**
   * Get full activity context for a user — recent entities, active threads, workspace summary.
   * Use at session start to orient the agent to the user's current state.
   */
  async getUserContext(
    userId: string,
    options?: { workspaceId?: string }
  ): Promise<HubUserContext> {
    const params = new URLSearchParams();
    const wsId = options?.workspaceId ?? this.workspaceId;
    if (wsId) params.set("workspaceId", wsId);
    const qs = params.toString() ? `?${params}` : "";
    return this.request<HubUserContext>(
      "GET",
      `/api/hub/users/${userId}/context${qs}`
    );
  }

  // ─── Entities ─────────────────────────────────────────────────────────────

  async searchEntities(
    query: string,
    options?: {
      profileSlug?: string;
      workspaceId?: string;
      /**
       * "workspace" (default) — applies the client workspaceId filter.
       * "all" — omits workspaceId entirely so results span all workspaces.
       */
      scope?: "workspace" | "all";
      limit?: number;
    },
    signal?: AbortSignal
  ): Promise<HubEntity[]> {
    const params = new URLSearchParams({ q: query });
    if (options?.profileSlug) params.set("profileSlug", options.profileSlug);
    // When scope === "all", intentionally omit workspaceId for cross-workspace search.
    if (options?.scope !== "all") {
      const wsId = options?.workspaceId ?? this.workspaceId;
      if (wsId) params.set("workspaceId", wsId);
    }
    if (options?.limit) params.set("limit", String(options.limit));

    const result = await this.request<HubEntity[] | HubListResponse<HubEntity>>(
      "GET",
      `/api/hub/entities?${params}`,
      undefined,
      signal
    );
    return unwrapList(result);
  }

  async getEntity(id: string): Promise<HubEntity> {
    const result = await this.request<HubEntity | HubSingleResponse<HubEntity>>(
      "GET",
      `/api/hub/entities/${id}`
    );
    return unwrapSingle(result);
  }

  async getRecentEntities(options?: {
    profileSlug?: string;
    workspaceId?: string;
    limit?: number;
    /** "all" — omits workspaceId so results span all workspaces the user can access. */
    scope?: "workspace" | "all";
  }): Promise<HubEntity[]> {
    const params = new URLSearchParams({
      sort: "updatedAt:desc",
      limit: String(options?.limit ?? 20),
    });
    if (options?.profileSlug) params.set("profileSlug", options.profileSlug);
    if (options?.scope !== "all") {
      const wsId = options?.workspaceId ?? this.workspaceId;
      if (wsId) params.set("workspaceId", wsId);
    }

    const result = await this.request<HubEntity[] | HubListResponse<HubEntity>>(
      "GET",
      `/api/hub/entities?${params}`
    );
    return unwrapList(result);
  }

  /**
   * Create an entity in the `workspaceId` you pass, else in the client's
   * default workspace, so a list scoped to that default shows it. With
   * neither, it lands where its kind's scope puts it (a pod-wide kind
   * pod-wide).
   */
  async createEntity(input: CreateEntityInput): Promise<HubGovernanceResult> {
    const { content, url, status, priority, dueDate, properties, ...rest } =
      input;
    const workspaceId = rest.workspaceId ?? this.workspaceId;
    return this.request<HubGovernanceResult>("POST", "/api/hub/entities", {
      ...rest,
      // Like every content write, the client default fills an unnamed
      // workspace (founder, 21 Nov 2026, finding f4afb522).
      ...(workspaceId ? { workspaceId } : {}),
      ...(content !== undefined ? { content } : {}),
      properties: {
        ...properties,
        ...(url !== undefined ? { url } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(priority !== undefined ? { priority } : {}),
        ...(dueDate !== undefined ? { dueDate } : {}),
      },
    });
  }

  async updateEntity(
    id: string,
    input: UpdateEntityInput
  ): Promise<HubEntityUpdateResult> {
    // The pod answers the applied RECEIPT (`status: "updated"`, the entity id,
    // the fields that landed — never the entity itself) or a governance
    // envelope (proposed/denied). Check `status` first. An empty patch is
    // refused (400), never "updated".
    const { properties, content, url, status, priority, dueDate, ...rest } =
      input;
    return this.request<HubEntityUpdateResult>(
      "PATCH",
      `/api/hub/entities/${id}`,
      {
        ...rest,
        metadata: {
          ...properties,
          ...(content !== undefined ? { content } : {}),
          ...(url !== undefined ? { url } : {}),
          ...(status !== undefined ? { status } : {}),
          ...(priority !== undefined ? { priority } : {}),
          ...(dueDate !== undefined ? { dueDate } : {}),
        },
      }
    );
  }

  // ─── Projects ─────────────────────────────────────────────────────────────

  /**
   * Create a project. Governed: an agent key may get `proposed` (with
   * `reviewUrl`, and `duplicateCheck` when a similar project or the same one
   * still waiting for review is why), or `deduped` when an exact-name project
   * already exists. Agent keys must pass `evidenceEntityIds`.
   * The pod reads the acting user from the key, so no userId is sent. Placement
   * is a write decision: the client default workspace is NOT stamped, and an
   * omitted workspace means pod-wide.
   */
  async createProject(
    input: CreateProjectInput
  ): Promise<HubCreateProjectResult> {
    const res = await this.requestRaw("POST", "/api/hub/projects", input);
    if (!res.ok) throw await this.toHubError(res);
    return this.parseBody<HubCreateProjectResult>(res);
  }

  /** Projects the caller can see, newest first (each with usedWorkspaceIds). */
  async listProjects(options?: {
    status?: "active" | "archived" | "completed";
    limit?: number;
  }): Promise<HubProject[]> {
    const params = new URLSearchParams();
    if (options?.status) params.set("status", options.status);
    if (options?.limit) params.set("limit", String(options.limit));
    const qs = params.toString();
    return this.request<HubProject[]>(
      "GET",
      `/api/hub/projects${qs ? `?${qs}` : ""}`
    );
  }

  /** One project, with the workspaces it runs through hydrated. */
  async getProject(projectId: string): Promise<HubProject> {
    return this.request<HubProject>(
      "GET",
      `/api/hub/projects/${encodeURIComponent(projectId)}`
    );
  }

  /**
   * Update a project. Governed: an agent key gets `{ status: "proposed" }`
   * with the review link instead of the updated row.
   */
  async updateProject(
    projectId: string,
    input: UpdateProjectInput
  ): Promise<HubUpdateProjectResult> {
    return this.request<HubUpdateProjectResult>(
      "PATCH",
      `/api/hub/projects/${encodeURIComponent(projectId)}`,
      input
    );
  }

  /**
   * Stamp `project --uses--> workspace` (the INDEX of domains an engagement
   * runs through — not an ACL). Idempotent. Governed: may propose.
   */
  async linkProjectToWorkspace(input: {
    projectId: string;
    workspaceId: string;
    reasoning?: string;
  }): Promise<HubLinkProjectWorkspaceResult> {
    return this.request<HubLinkProjectWorkspaceResult>(
      "POST",
      "/api/hub/links",
      {
        workspaceId: input.workspaceId,
        fromType: "project",
        fromId: input.projectId,
        toType: "workspace",
        toId: input.workspaceId,
        linkType: "uses",
        ...(input.reasoning ? { reasoning: input.reasoning } : {}),
      }
    );
  }

  /**
   * Amend a PENDING proposal you authored — the other half of the review loop:
   * the reviewer's `rejectionReason` comes back on the row, you fix the payload
   * and resubmit rather than filing a second proposal. Does NOT approve it.
   */
  async reviseProposal(
    proposalId: string,
    input: ReviseProposalInput
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      "PATCH",
      `/api/hub/proposals/${encodeURIComponent(proposalId)}`,
      input
    );
  }

  /**
   * Declare a workspace's cross-workspace data edges (provides / consumes and
   * the default source per domain). Merges per domain. Governed: may propose.
   */
  async declareWorkspaceSource(
    workspaceId: string,
    input: DeclareWorkspaceSourceInput
  ): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(
      "PATCH",
      `/api/hub/workspaces/${encodeURIComponent(workspaceId)}/source-edges`,
      input
    );
  }

  // ─── Unified Search ───────────────────────────────────────────────────────

  /**
   * Unified full-text search across entities, documents, and views.
   * Use when you don't know the content type. For entity-only search use searchEntities().
   *
   * Note: The backend GET /search requires userId as a query param; this method resolves
   * the current user automatically.
   */
  async search(
    query: string,
    options?: {
      collections?: Array<"entities" | "documents" | "views">;
      workspaceId?: string;
      limit?: number;
    },
    signal?: AbortSignal
  ): Promise<HubSearchResult> {
    const userId = await this.resolveUserId();
    const wsId = options?.workspaceId ?? this.workspaceId;
    const params = new URLSearchParams({ userId, query });
    if (wsId) params.set("workspaceId", wsId);
    if (options?.collections?.length)
      params.set("collections", options.collections.join(","));
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<HubSearchResult>(
      "GET",
      `/api/hub/search?${params}`,
      undefined,
      signal
    );
  }

  // ─── Relations & Graph ────────────────────────────────────────────────────

  /**
   * Get an entity's neighbours — the entities on the other end of its relations
   * (inbound and outbound) plus its config links. Use to discover connections
   * before graph traversal.
   *
   * The pod answers `{ entities, configLinks }` for an entity, not relation
   * rows; a body without those arrays throws rather than reading as "no
   * connections".
   *
   * This method resolves userId automatically; workspaceId falls back to the
   * client default. Without any workspace the pod reads pod-wide (every
   * accessible workspace + pod globals); a workspace narrows to that lens.
   */
  async getRelations(
    entityId: string,
    options?: { workspaceId?: string }
  ): Promise<HubEntityNeighbours> {
    const userId = await this.resolveUserId();
    const wsId = options?.workspaceId ?? this.workspaceId;
    const params = new URLSearchParams({ userId, entityId });
    if (wsId) params.set("workspaceId", wsId);
    const result = await this.request<HubEntityNeighbours>(
      "GET",
      `/api/hub/relations?${params}`
    );
    if (
      !Array.isArray(result?.entities) ||
      !Array.isArray(result?.configLinks)
    ) {
      throw new Error(
        "GET /api/hub/relations?entityId answered an unexpected shape (expected { entities, configLinks })"
      );
    }
    return result;
  }

  /**
   * Create a typed relation between two entities.
   * Type is NOT a free string: it must be an existing relation-def slug of the
   * effective workspace or the pod-wide base layer (e.g. "relates_to",
   * "works_at", "references"). An unknown slug is rejected, and the error lists
   * the valid slugs; `GET /api/hub/discover` returns them as `relationTypes`.
   * Goes through governance — may return "proposed".
   * workspaceId is optional: without one the pod derives the workspace from the
   * two endpoints.
   */
  async createRelation(
    input: CreateRelationInput
  ): Promise<HubGovernanceResult> {
    const userId = input.userId ?? (await this.resolveUserId());
    const wsId = input.workspaceId ?? this.workspaceId;
    return this.request<HubGovernanceResult>("POST", "/api/hub/relations", {
      userId,
      ...(wsId ? { workspaceId: wsId } : {}),
      sourceEntityId: input.sourceEntityId,
      targetEntityId: input.targetEntityId,
      type: input.type,
    });
  }

  /**
   * Attach a role-profile through the canonical governed facet door. A result
   * may be `proposed`; callers must surface its review information instead of
   * claiming the role was applied.
   */
  async attachFacet(input: AttachFacetInput): Promise<HubAttachFacetResult> {
    const userId = await this.resolveUserId();
    return this.request<HubAttachFacetResult>(
      "POST",
      `/api/hub/entities/${input.entityId}/facets`,
      {
        userId,
        profileSlug: input.profileSlug,
        profileId: input.profileId,
        workspaceId: input.workspaceId ?? this.workspaceId,
        contextEntityId: input.contextEntityId,
        status: input.status,
        properties: input.properties,
        reasoning: input.reasoning,
      }
    );
  }

  /**
   * Delete a relation by ID.
   */
  async deleteRelation(relationId: string): Promise<void> {
    const userId = await this.resolveUserId();
    await this.request<unknown>("DELETE", `/api/hub/relations/${relationId}`, {
      userId,
    });
  }

  /**
   * Traverse the knowledge graph from an entity using BFS.
   * Returns nodes and edges up to maxDepth hops away.
   * maxDepth: 1=direct neighbors, 2=neighborhood (recommended), 3=extended (expensive).
   *
   * @example
   * const graph = await client.traverseGraph(projectId, { maxDepth: 2 });
   * const tasks = graph.nodes.filter(n => n.profileSlug === "task");
   */
  async traverseGraph(
    entityId: string,
    options?: { maxDepth?: number; workspaceId?: string }
  ): Promise<HubGraphResult> {
    const userId = await this.resolveUserId();
    const params = new URLSearchParams({
      userId,
      startEntityId: entityId,
      maxDepth: String(options?.maxDepth ?? 2),
    });
    const wsId = options?.workspaceId ?? this.workspaceId;
    if (wsId) params.set("workspaceId", wsId);
    return this.request<HubGraphResult>(
      "GET",
      `/api/hub/graph/traverse?${params}`
    );
  }

  /**
   * Unified view of everything connected to an entity across the local graph:
   *   1. Graph relations — explicit rows in the relations table (both directions)
   *   2. Structural links — inbound and outbound `entity_id` property edges
   *   3. Channel and focus-session connections around this entity
   *
   * Prefer this over `getRelations()` / `traverseGraph()` when you want the complete
   * picture — those only see the relations table and miss property-based links that
   * haven't been synced (notably custom profiles without a `relationDefId` mapping).
   *
   * Each connection carries a `source` field so callers can filter by origin.
   *
   * @example
   * const { connections } = await client.getConnections(entityId);
   * const tasks = connections.filter(c => c.entity?.profileSlug === "task");
   */
  async getConnections(
    entityId: string,
    options?: { workspaceId?: string; limit?: number }
  ): Promise<HubConnectionsResult> {
    const userId = await this.resolveUserId();
    const wsId = options?.workspaceId ?? this.workspaceId;
    const params = new URLSearchParams({ userId });
    if (wsId) params.set("workspaceId", wsId);
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<HubConnectionsResult>(
      "GET",
      `/api/hub/entities/${entityId}/connections?${params}`
    );
  }

  // ─── Session orientation & profile discovery ─────────────────────────────

  /**
   * Canonical session bootstrap shared by the MCP, CLI, and external surfaces.
   * It is deliberately a lens map, not a profile/schema dump; use discover()
   * only for the selected profiles needed by the next action.
   */
  async orient(options?: HubOrientOptions): Promise<HubOrientResult> {
    const params = new URLSearchParams();
    if (options?.detail) params.set("detail", options.detail);
    if (options?.scope?.length) params.set("scope", options.scope.join(","));
    if (options?.workspaceId) params.set("workspaceId", options.workspaceId);
    if (options?.projectId) params.set("projectId", options.projectId);
    if (options?.briefing === false) params.set("briefing", "false");
    const qs = params.toString() ? `?${params}` : "";
    return this.request<HubOrientResult>("GET", `/api/hub/orient${qs}`);
  }

  /**
   * The caller's brand kit — `GET /brand/kit`. The pod resolves the Brand
   * space and the brand identity in it: the project's brand, else the brand
   * flagged default, else the only brand. "No brand" throws a 404
   * `HubApiError` whose body carries a typed `reason` (`no-brand-space` |
   * `no-brand-for-project` | `no-default-brand`) and a human `message`; any
   * other failure throws too — never an empty kit.
   */
  async getBrandKit(options?: {
    format?:
      | "json"
      | "css"
      | "frame-md"
      | "od-design-system"
      | "dtcg"
      | "synap-css"
      | "css-shadcn";
    projectId?: string;
    workspaceId?: string;
  }): Promise<{
    format:
      | "json"
      | "css"
      | "frame-md"
      | "od-design-system"
      | "dtcg"
      | "synap-css"
      | "css-shadcn";
    content: string;
    hash: string;
    brandWorkspaceId: string;
    brandIdentityId: string;
    projectId: string | null;
    resolvedVia: "project" | "default-flag" | "only-brand";
    /** The brand card agents see at session start; null unless a project's own brand. Absent on a pod that predates it. */
    card?: string | null;
  }> {
    const params = new URLSearchParams();
    if (options?.format) params.set("format", options.format);
    if (options?.projectId) params.set("projectId", options.projectId);
    if (options?.workspaceId) params.set("workspaceId", options.workspaceId);
    const qs = params.toString() ? `?${params}` : "";
    return this.request("GET", `/api/hub/brand/kit${qs}`);
  }

  // ─── Profiles & Schema ────────────────────────────────────────────────────

  /**
   * List all entity profile types in the workspace.
   * Always call before creating entities to discover what types are available.
   * Returns system profiles (always present) + custom workspace profiles.
   */
  async listProfiles(
    workspaceId: string,
    options?: { detail?: "full" }
  ): Promise<HubProfile[]> {
    const userId = await this.resolveUserId();
    const params = new URLSearchParams({ userId, workspaceId });
    if (options?.detail) params.set("detail", options.detail);
    const result = await this.request<
      HubProfile[] | HubListResponse<HubProfile>
    >("GET", `/api/hub/profiles?${params}`);
    return unwrapList(result);
  }

  /**
   * List property definitions for a workspace, optionally filtered by profile.
   */
  async listPropertyDefs(
    workspaceId: string,
    options?: { profileSlug?: string }
  ): Promise<HubPropertyDef[]> {
    const userId = await this.resolveUserId();
    const params = new URLSearchParams({ userId, workspaceId });
    if (options?.profileSlug) params.set("profileId", options.profileSlug);
    const result = await this.request<
      HubPropertyDef[] | HubListResponse<HubPropertyDef>
    >("GET", `/api/hub/property-defs?${params}`);
    return unwrapList(result, "propertyDefs");
  }

  /**
   * Runtime discovery — profiles with property schemas + command tree.
   *
   * Call once per session at session start. Returns ground-truth profile
   * schemas (including custom workspace profiles) and the canonical CLI
   * command map. Replaces static skill file profile descriptions.
   */
  async discover(
    options?: string | HubDiscoverOptions
  ): Promise<HubDiscoverResult> {
    const userId = await this.resolveUserId();
    const normalized =
      typeof options === "string" ? { workspaceId: options } : (options ?? {});
    const params = new URLSearchParams({ userId });
    // No configured fallback: an omitted workspace asks for the base schema,
    // while an explicit one resolves only that workspace's overlays.
    if (normalized.workspaceId)
      params.set("workspaceId", normalized.workspaceId);
    if (normalized.summary !== undefined)
      params.set("summary", String(normalized.summary));
    if (normalized.profileSlugs?.length)
      params.set("profileSlugs", normalized.profileSlugs.join(","));
    // Only sent when asked. The route reads `fill === "true"` and skips the
    // aggregate entirely otherwise, so an omitted option costs nothing.
    // Forwarded here and not merely declared on the options type: an option a
    // caller can set but the client never sends is the declared-but-unwired
    // defect this codebase keeps paying for.
    if (normalized.fill) params.set("fill", "true");
    return this.request<HubDiscoverResult>(
      "GET",
      `/api/hub/discover?${params}`
    );
  }

  // ─── Threads & Channels ───────────────────────────────────────────────────

  /**
   * List threads (channels) accessible to a user.
   */
  async listThreads(
    userId: string,
    options?: { workspaceId?: string; type?: string }
  ): Promise<HubThread[]> {
    const wsId = options?.workspaceId ?? this.workspaceId;
    const params = new URLSearchParams({ userId });
    if (wsId) params.set("workspaceId", wsId);
    if (options?.type) params.set("type", options.type);
    const result = await this.request<HubThread[] | HubListResponse<HubThread>>(
      "GET",
      `/api/hub/threads?${params}`
    );
    return unwrapList(result);
  }

  /**
   * Get the user's personal channel — their private AI conversation thread.
   * Use as default destination for messages and proactive posts.
   *
   * Note: The backend GET /channels/personal requires both userId and workspaceId.
   */
  async getPersonalChannel(
    userId: string,
    workspaceId?: string
  ): Promise<HubThread> {
    const wsId = workspaceId ?? this.workspaceId;
    if (!wsId)
      throw new Error("workspaceId is required for getPersonalChannel");
    const params = new URLSearchParams({ userId, workspaceId: wsId });
    return this.request<HubThread>(
      "GET",
      `/api/hub/channels/personal?${params}`
    );
  }

  /**
   * Create a new thread. Pass entityId to auto-link on creation.
   *
   * Note: The backend POST /threads requires workspaceId in the body.
   */
  async createThread(input: CreateThreadInput): Promise<HubThread> {
    const userId = input.userId ?? (await this.resolveUserId());
    const wsId = input.workspaceId ?? this.workspaceId;
    if (!wsId) throw new Error("workspaceId is required for createThread");
    return this.request<HubThread>("POST", "/api/hub/threads", {
      userId,
      workspaceId: wsId,
      title: input.name,
      agentType: input.agentType,
      contextObjectType: input.entityId
        ? "entity"
        : input.documentId
          ? "document"
          : undefined,
      contextObjectId: input.entityId ?? input.documentId,
    });
  }

  /**
   * Get full thread context: messages + all linked entities and documents.
   * Call before sending a message to orient the AI with conversation history.
   */
  async getThreadContext(threadId: string): Promise<HubThreadContext> {
    return this.request<HubThreadContext>(
      "GET",
      `/api/hub/threads/${threadId}/context`
    );
  }

  /**
   * Get messages in a thread.
   */
  async getMessages(
    threadId: string,
    _options?: { limit?: number; before?: string }
  ): Promise<HubMessage[]> {
    // The backend GET /threads/:threadId/messages does not accept query params in
    // the current implementation — returns all messages ordered by timestamp.
    const result = await this.request<
      HubMessage[] | HubListResponse<HubMessage>
    >("GET", `/api/hub/threads/${threadId}/messages`);
    return unwrapList(result);
  }

  /**
   * Link an entity to a thread so it appears in thread context for AI.
   */
  async linkEntityToThread(threadId: string, entityId: string): Promise<void> {
    const userId = await this.resolveUserId();
    await this.request<unknown>(
      "POST",
      `/api/hub/threads/${threadId}/link-entity`,
      { userId, entityId }
    );
  }

  /**
   * Link a document to a thread.
   */
  async linkDocumentToThread(
    threadId: string,
    documentId: string
  ): Promise<void> {
    const userId = await this.resolveUserId();
    await this.request<unknown>(
      "POST",
      `/api/hub/threads/${threadId}/link-document`,
      { userId, documentId }
    );
  }

  /**
   * Get research branches of a thread — parallel AI investigations.
   */
  async getThreadBranches(
    threadId: string
  ): Promise<
    Array<{ channelId: string; branchPurpose: string | null; status: string }>
  > {
    const result = await this.request<{
      branches: Array<{
        channelId: string;
        branchPurpose: string | null;
        status: string;
      }>;
    }>("GET", `/api/hub/threads/${threadId}/branches`);
    return result.branches ?? [];
  }

  // ─── Memory ───────────────────────────────────────────────────────────────

  async storeMemory(input: StoreMemoryInput): Promise<{ id: string }> {
    const userId = await this.resolveUserId();
    const fact =
      input.context && String(input.context).trim().length > 0
        ? `[${String(input.context).trim()}] ${input.fact}`
        : input.fact;
    return this.request<{ id: string }>("POST", "/api/hub/memory", {
      userId,
      fact,
    });
  }

  async recallMemory(
    query: string,
    options?: { workspaceId?: string; limit?: number }
  ): Promise<HubMemoryResult[]> {
    const wsId = options?.workspaceId ?? this.workspaceId;
    const userId = await this.resolveUserId();
    const params = new URLSearchParams({
      userId,
      query,
      limit: String(options?.limit ?? 10),
    });
    if (wsId) params.set("workspaceId", wsId);

    const result = await this.request<
      HubMemoryResult[] | HubListResponse<HubMemoryResult>
    >("GET", `/api/hub/memory?${params}`);
    return unwrapList(result);
  }

  /**
   * Delete a stored memory fact by ID.
   */
  async deleteMemory(memoryId: string): Promise<void> {
    const userId = await this.resolveUserId();
    const params = new URLSearchParams({ userId });
    await this.request<unknown>(
      "DELETE",
      `/api/hub/memory/${memoryId}?${params}`
    );
  }

  // ─── Channels (Hub REST: channels are listed via GET /threads) ────────────

  async getChannels(options?: { workspaceId?: string }): Promise<HubChannel[]> {
    const wsId = options?.workspaceId ?? this.workspaceId;
    const userId = await this.resolveUserId();
    const params = new URLSearchParams({ userId });
    if (wsId) params.set("workspaceId", wsId);

    const result = await this.request<
      HubChannel[] | HubListResponse<HubChannel>
    >("GET", `/api/hub/threads?${params}`);
    return unwrapList(result);
  }

  async sendToChannel(input: SendToChannelInput): Promise<{ id: string }> {
    const userId = input.userId ?? (await this.resolveUserId());
    return this.request<{ id: string }>(
      "POST",
      `/api/hub/threads/${input.channelId}/messages`,
      {
        role: input.role ?? "user",
        content: input.content,
        userId,
        ...(input.autoRespond !== undefined
          ? { autoRespond: input.autoRespond }
          : {}),
      }
    );
  }

  // ─── Files ────────────────────────────────────────────────────────────────

  /**
   * A short-lived signed GET for a file entity's stored blob
   * (`GET /api/hub/files/{entityId}/url`). Bounded by the key's grant: a file
   * the key cannot read answers 403, an unknown one 404.
   *
   * The URL downloads (`attachment`) and is served with the type the blob was
   * stored with — `mimeType` says which. Never put it in an `<img>`/`<iframe>`
   * for an active type (HTML, SVG); decide drawability on `mimeType`.
   */
  async getFileUrl(entityId: string): Promise<HubFileUrl> {
    return this.request<HubFileUrl>(
      "GET",
      `/api/hub/files/${encodeURIComponent(entityId)}/url`
    );
  }

  // ─── Proposals ────────────────────────────────────────────────────────────

  /**
   * List proposals — the audit trail of AI writes.
   *
   * Filter by status: "pending" (needs review), "approved", "rejected",
   * "auto_approved" (the write EXECUTED immediately under governance and filed
   * this row as its audit receipt), "reverted", "approval_failed",
   * "withdrawn", "expired", or "all". Mirrors the server-side `PROPOSAL_STATUS_FILTERS`.
   */
  /**
   * ONE proposal, in full — the "why did my write not land?" read.
   *
   * `listProposals` is a queue; this is the row. It carries the whole `data`
   * payload plus, for a proposal whose approve FAILED, `rejectionReason` (the
   * classified sentence) and `data.failure` { errorClass, providerRef,
   * missingFields }. The raw upstream error text is stripped server-side.
   *
   * Accepts the short id the queue prints as well as a full uuid.
   */
  async getProposal(proposalId: string): Promise<HubProposal> {
    return this.request<HubProposal>(
      "GET",
      `/api/hub/proposals/${encodeURIComponent(proposalId)}`
    );
  }

  async listProposals(options?: {
    status?:
      | "pending"
      | "approved"
      | "rejected"
      | "auto_approved"
      | "reverted"
      | "approval_failed"
      | "withdrawn"
      | "expired"
      | "all";
    workspaceId?: string;
    /**
     * "workspace" (default) — applies the client workspaceId filter.
     * "all" — omits workspaceId so results span every workspace the user can see.
     */
    scope?: "workspace" | "all";
    /**
     * AIP-157 representation. The ROUTE defaults to `full`, so a caller that
     * wants the compact row must ask: `basic`. Worth asking for — a full queue
     * runs ~6k chars a row (33 rows measured at 283,737), past an agent's
     * tool-output ceiling. `full` carries `data` and `rejectionReason`.
     */
    view?: "basic" | "full";
    limit?: number;
    /** Rows to skip. Pair with `listProposalsPage` to page a queue. */
    offset?: number;
    /**
     * Only these proposals (≤ 100 uuids). A filter on the same floor and key
     * grant as the rest of the queue: an id the caller cannot see is simply
     * absent from the result. Pass `status: "all"` to resolve ids whatever
     * their status, and a `limit` at least the batch size. An empty array
     * matches nothing.
     */
    proposalIds?: string[];
  }): Promise<HubProposal[]> {
    const userId = await this.resolveUserId();
    const params = new URLSearchParams({ userId });
    // When scope === "all", intentionally omit workspaceId — matches searchEntities/
    // getRecentEntities so a "review everything" caller isn't silently narrowed to
    // just the connection's default workspace.
    if (options?.scope !== "all") {
      const wsId = options?.workspaceId ?? this.workspaceId;
      if (wsId) params.set("workspaceId", wsId);
    }
    if (options?.status) params.set("status", options.status);
    if (options?.view) params.set("view", options.view);
    if (options?.limit) params.set("limit", String(options.limit));
    if (options?.offset !== undefined) {
      params.set("offset", String(options.offset));
    }
    if (options?.proposalIds) {
      params.set("proposalIds", options.proposalIds.join(","));
    }
    const result = await this.request<
      HubProposal[] | HubListResponse<HubProposal>
    >("GET", `/api/hub/proposals?${params}`);
    return unwrapList(result, "proposals");
  }

  /**
   * Same query as `listProposals`, but returns the SERVER'S pagination envelope
   * instead of just the rows.
   *
   * `listProposals` is typed to an array, so `total` / `hasMore` are dropped on
   * the floor — and a caller that cannot see `total` has to infer the size of
   * the queue from the size of the page. That inference is the exact bug this
   * pagination work exists to kill: three surfaces rendered 322 / 100 / 50 for
   * one question, two of them page sizes wearing a total's clothes.
   *
   * This is an ADDITIVE sibling rather than a changed return type on
   * `listProposals`, on purpose: the Intelligence Service overrides
   * `listProposals` with a deliberately different signature, and widening the
   * base method's return would break that override silently.
   *
   * `total` is the size of the whole matching queue; `proposals.length` is the
   * size of this page. They are different numbers — do not render the second
   * where you mean the first.
   */
  async listProposalsPage(options?: {
    status?:
      | "pending"
      | "approved"
      | "rejected"
      | "auto_approved"
      | "reverted"
      | "approval_failed"
      | "withdrawn"
      | "expired"
      | "all";
    workspaceId?: string;
    scope?: "workspace" | "all";
    limit?: number;
    offset?: number;
    /**
     * Only these proposals (≤ 100 uuids). A filter on the same floor and key
     * grant as the rest of the queue: an id the caller cannot see is simply
     * absent from the result. Pass `status: "all"` to resolve ids whatever
     * their status, and a `limit` at least the batch size. An empty array
     * matches nothing.
     */
    proposalIds?: string[];
  }): Promise<{
    proposals: HubProposal[];
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  }> {
    const userId = await this.resolveUserId();
    const params = new URLSearchParams({ userId });
    if (options?.scope !== "all") {
      const wsId = options?.workspaceId ?? this.workspaceId;
      if (wsId) params.set("workspaceId", wsId);
    }
    if (options?.status) params.set("status", options.status);
    if (options?.limit !== undefined)
      params.set("limit", String(options.limit));
    if (options?.offset !== undefined) {
      params.set("offset", String(options.offset));
    }
    if (options?.proposalIds) {
      params.set("proposalIds", options.proposalIds.join(","));
    }
    const result = await this.request<Record<string, unknown>>(
      "GET",
      `/api/hub/proposals?${params}`
    );
    const proposals = unwrapList<HubProposal>(result, "proposals");
    // A pod that predates the pagination fix returns `{ proposals }` with no
    // envelope fields. Degrade HONESTLY rather than inventing a total: report
    // the page length and `hasMore:false`, which is what the old wire actually
    // supports — never a fabricated count.
    const total =
      typeof result.total === "number" ? result.total : proposals.length;
    return {
      proposals,
      total,
      limit: typeof result.limit === "number" ? result.limit : proposals.length,
      offset: typeof result.offset === "number" ? result.offset : 0,
      hasMore: result.hasMore === true,
    };
  }

  /**
   * Approve or reject a proposal.
   *
   * Note: The backend PATCH /proposals/:id is an AI-revision endpoint that updates
   * the proposal data/summary, not a review (approve/reject) endpoint.
   * Use this to update proposal data before human review.
   */
  async reviewProposal(
    proposalId: string,
    decision: "approved" | "rejected",
    reason?: string
  ): Promise<HubProposal> {
    return this.request<HubProposal>(
      "PATCH",
      `/api/hub/proposals/${proposalId}`,
      {
        data: { status: decision },
        summary: reason,
      }
    );
  }

  // ─── Views ────────────────────────────────────────────────────────────────

  /**
   * List data views in a workspace.
   */
  async listViews(
    workspaceId: string,
    options?: { profileSlug?: string }
  ): Promise<HubView[]> {
    const userId = await this.resolveUserId();
    const params = new URLSearchParams({ userId, workspaceId });
    if (options?.profileSlug) params.set("profileId", options.profileSlug);
    const result = await this.request<HubView[] | HubListResponse<HubView>>(
      "GET",
      `/api/hub/views?${params}`
    );
    return unwrapList(result);
  }

  /**
   * Every surface ONE object carries (GET /surfaces): its kind's renderers,
   * its body document, views pinned to it, its home or start page, session
   * outputs and Sites. A store the pod could not read is listed in
   * `unavailable`, never folded into an empty `rows`. A missing or invisible
   * anchor throws a 404 `HubApiError`.
   */
  async listSurfaces(input: {
    kind: HubSurfaceAnchorKind;
    id: string;
    workspaceId?: string;
  }): Promise<HubSurfacesForObject> {
    const params = new URLSearchParams({ kind: input.kind, id: input.id });
    if (input.workspaceId) params.set("workspaceId", input.workspaceId);
    return this.request<HubSurfacesForObject>(
      "GET",
      `/api/hub/surfaces?${params}`
    );
  }

  /**
   * Make a surface FOR one object (POST /surfaces): the body (view, bento,
   * whiteboard, document, html, cell) and its `attaches` link, one governed
   * act. An agent key's call is a proposal (`status: 'proposed'`).
   */
  async createSurface(
    input: HubCreateSurfaceInput
  ): Promise<HubCreateSurfaceResult> {
    return this.request<HubCreateSurfaceResult>(
      "POST",
      "/api/hub/surfaces",
      input
    );
  }

  /** Put an existing surface on one more object (POST /surfaces/attach). */
  async attachSurface(
    input: HubAttachSurfaceInput
  ): Promise<HubAttachSurfaceResult> {
    return this.request<HubAttachSurfaceResult>(
      "POST",
      "/api/hub/surfaces/attach",
      input
    );
  }

  /** Take a surface off an object (DELETE /surfaces/attach); it stays. */
  async detachSurface(input: {
    anchor: { kind: HubSurfaceAnchorKind; id: string };
    surface: HubSurfaceRef;
    reasoning?: string;
  }): Promise<HubDetachSurfaceResult> {
    return this.request<HubDetachSurfaceResult>(
      "DELETE",
      "/api/hub/surfaces/attach",
      input
    );
  }

  /**
   * Create a new view. Goes through governance.
   */
  async createView(input: CreateViewInput): Promise<HubGovernanceResult> {
    const userId = input.userId ?? (await this.resolveUserId());
    return this.request<HubGovernanceResult>("POST", "/api/hub/views", {
      userId,
      workspaceId: input.workspaceId ?? this.workspaceId,
      name: input.name,
      type: input.type,
      profileId: input.profileSlug,
      config: input.config,
      metadata: input.metadata,
      agentUserId: input.agentUserId,
      reasoning: input.reasoning,
      sourceMessageId: input.sourceMessageId,
    });
  }

  /** Update a view through the existing governed Hub route. */
  async updateView(
    viewId: string,
    input: UpdateViewInput
  ): Promise<HubView | HubGovernanceResult> {
    const userId = input.userId ?? (await this.resolveUserId());
    return this.request<HubView | HubGovernanceResult>(
      "PATCH",
      `/api/hub/views/${viewId}`,
      {
        userId,
        workspaceId: input.workspaceId ?? this.workspaceId,
        name: input.name,
        config: input.config,
        metadata: input.metadata,
        agentUserId: input.agentUserId,
        reasoning: input.reasoning,
        sourceMessageId: input.sourceMessageId,
      }
    );
  }

  /** Replace a bento view's widget arrangement through the existing Hub route. */
  async arrangeBentoView(
    viewId: string,
    input: ArrangeBentoViewInput
  ): Promise<HubBentoArrangementResult> {
    const userId = input.userId ?? (await this.resolveUserId());
    const workspaceId = input.workspaceId ?? this.workspaceId;
    if (!workspaceId) {
      throw new Error("workspaceId is required for arrangeBentoView");
    }
    return this.request<HubBentoArrangementResult>(
      "POST",
      `/api/hub/views/${viewId}/arrange`,
      {
        userId,
        workspaceId,
        widgets: input.widgets,
        agentUserId: input.agentUserId,
        reasoning: input.reasoning,
        sourceMessageId: input.sourceMessageId,
      }
    );
  }

  /**
   * The cell catalog: the cell types you may place (curated built-ins plus the
   * generated / frame rows installed on the pod). GET /widget-definitions
   * already merges the built-in catalog (listRenderables) — do not copy the
   * catalog into callers.
   */
  async listCellTypes(options?: {
    workspaceId?: string;
  }): Promise<HubWidgetDefinition[]> {
    const params = new URLSearchParams();
    const workspaceId = options?.workspaceId ?? this.workspaceId;
    if (workspaceId) params.set("workspaceId", workspaceId);
    const qs = params.toString() ? `?${params}` : "";
    const result = await this.request<
      HubWidgetDefinition[] | HubListResponse<HubWidgetDefinition>
    >("GET", `/api/hub/widget-definitions${qs}`);
    return unwrapList(result, "widgets");
  }

  /**
   * @deprecated The old name of {@link listCellTypes} (founder, 23 Nov 2026:
   * the word is Cell). Same request, same answer.
   */
  async listWidgetDefinitions(options?: {
    workspaceId?: string;
  }): Promise<HubWidgetDefinition[]> {
    return this.listCellTypes(options);
  }

  // ─── Documents ────────────────────────────────────────────────────────────

  /**
   * Get a document by ID with full markdown content.
   */
  async getDocument(documentId: string): Promise<HubDocument> {
    const userId = await this.resolveUserId();
    const params = new URLSearchParams({ userId });
    const result = await this.request<HubDocument | { document: HubDocument }>(
      "GET",
      `/api/hub/documents/${documentId}?${params}`
    );
    return "document" in result ? result.document : result;
  }

  /**
   * Create a document. Use for long-form content: meeting notes, research, writeups.
   * Goes through governance.
   */
  async createDocument(
    input: CreateDocumentInput & { workspaceId?: string }
  ): Promise<HubGovernanceResult> {
    const userId = await this.resolveUserId();
    return this.request<HubGovernanceResult>("POST", "/api/hub/documents", {
      userId,
      workspaceId: input.workspaceId ?? this.workspaceId,
      title: input.title,
      content: input.content ?? "",
      type: input.type,
      reasoning: input.reasoning,
      agentUserId: input.agentUserId,
      sourceMessageId: input.sourceMessageId,
      sessionId: input.sessionId,
    });
  }

  /** Propose a full document-content replacement through the governed Hub route. */
  async updateDocument(
    documentId: string,
    input: UpdateDocumentInput
  ): Promise<HubDocumentProposalResult> {
    const userId = await this.resolveUserId();
    return this.request<HubDocumentProposalResult>(
      "PATCH",
      `/api/hub/documents/${documentId}`,
      {
        userId,
        content: input.content,
        title: input.title,
        agentUserId: input.agentUserId,
        sourceMessageId: input.sourceMessageId,
        sessionId: input.sessionId,
      }
    );
  }

  /**
   * Edit a document with ops (section / exact-once text / append / full) —
   * applied or proposed per governance. The result carries a per-section
   * `preview` and advisory `diagnostics`.
   */
  async patchDocument(
    documentId: string,
    input: PatchDocumentInput
  ): Promise<HubDocumentProposalResult> {
    const userId = await this.resolveUserId();
    return this.request<HubDocumentProposalResult>(
      "POST",
      `/api/hub/documents/${documentId}/patch`,
      { userId, ...input }
    );
  }

  /** Full replacement — an alias of `patchDocument` with one `replace_all` op. */
  async createDocumentProposal(
    input: CreateDocumentProposalInput
  ): Promise<HubDocumentProposalResult> {
    const userId = await this.resolveUserId();
    return this.request<HubDocumentProposalResult>(
      "POST",
      "/api/hub/documents/proposals",
      {
        userId,
        ...input,
      }
    );
  }

  // ─── Capabilities & teaching substrate ───────────────────────────────────

  /**
   * Flat capability read-model. Prefer getCapabilityCatalog() for presentation.
   * Without a workspace the pod reads pod-wide (merged across accessible
   * workspaces).
   */
  async listCapabilities(options?: {
    workspaceId?: string;
  }): Promise<HubCapability[]> {
    const workspaceId = options?.workspaceId ?? this.workspaceId;
    const params = new URLSearchParams();
    if (workspaceId) params.set("workspaceId", workspaceId);
    const result = await this.request<{ capabilities: HubCapability[] }>(
      "GET",
      `/api/hub/capabilities?${params}`
    );
    return result.capabilities;
  }

  /** Status-computed, pack-grouped capability catalog for every external surface. */
  async getCapabilityCatalog(options?: {
    workspaceId?: string;
    extraKey?: string;
    /** Only the card whose key or id matches (e.g. the built-in Synap Core pack). */
    key?: string;
  }): Promise<HubCapabilityCatalogResult> {
    const workspaceId = options?.workspaceId ?? this.workspaceId;
    if (!workspaceId) {
      throw new Error("workspaceId is required for getCapabilityCatalog");
    }
    const params = new URLSearchParams({ workspaceId });
    if (options?.extraKey) params.set("extraKey", options.extraKey);
    if (options?.key) params.set("key", options.key);
    return this.request<HubCapabilityCatalogResult>(
      "GET",
      `/api/hub/capabilities/catalog?${params}`
    );
  }

  /** List only approved, connected actions that this client can execute now. */
  async listRunnableCapabilityActions(options?: {
    workspaceId?: string;
    query?: string;
    kind?: string;
    limit?: number;
  }): Promise<HubRunnableCapabilityActionsResult> {
    const workspaceId = options?.workspaceId ?? this.workspaceId;
    if (!workspaceId) {
      throw new Error(
        "workspaceId is required for listRunnableCapabilityActions"
      );
    }
    const params = new URLSearchParams({ workspaceId });
    if (options?.query) params.set("query", options.query);
    if (options?.kind) params.set("kind", options.kind);
    if (options?.limit !== undefined)
      params.set("limit", String(options.limit));
    return this.request<HubRunnableCapabilityActionsResult>(
      "GET",
      `/api/hub/capabilities/actions?${params}`
    );
  }

  /** Run one registered capability through the shared governance gate. */
  async executeCapability(
    input: ExecuteCapabilityInput
  ): Promise<ExecuteCapabilityResult> {
    const workspaceId = input.workspaceId ?? this.workspaceId;
    return this.request<ExecuteCapabilityResult>(
      "POST",
      "/api/hub/capabilities/execute",
      {
        ...input,
        // Same rule as createEntity: the client default fills an unnamed one.
        ...(workspaceId ? { workspaceId } : {}),
      }
    );
  }

  /** List the compact system teaching catalog, or search the available skill index. */
  async listAgentSkills(
    options?: ListAgentSkillsOptions
  ): Promise<HubAgentSkillsResult> {
    const params = new URLSearchParams();
    if (options?.topic) params.set("topic", options.topic);
    if (options?.query) params.set("q", options.query);
    if (options?.tag) params.set("tag", options.tag);
    if (options?.system !== undefined)
      params.set("system", String(options.system));
    const workspaceId = options?.workspaceId ?? this.workspaceId;
    if (workspaceId) params.set("workspaceId", workspaceId);
    if (options?.limit !== undefined)
      params.set("limit", String(options.limit));
    if (options?.offset !== undefined)
      params.set("offset", String(options.offset));
    const qs = params.toString() ? `?${params}` : "";
    return this.request<HubAgentSkillsResult>(
      "GET",
      `/api/hub/agent-skills${qs}`
    );
  }

  /** Load one skill body only when it is relevant to the agent's next action. */
  async getAgentSkillBySlug(
    slug: string,
    options?: { workspaceId?: string }
  ): Promise<HubAgentSkill> {
    const workspaceId = options?.workspaceId ?? this.workspaceId;
    const qs = workspaceId ? `?${new URLSearchParams({ workspaceId })}` : "";
    return this.request<HubAgentSkill>(
      "GET",
      `/api/hub/agent-skills/by-slug/${encodeURIComponent(slug)}${qs}`
    );
  }

  /** Compose just-in-time teaching and governance briefs for selected tools. */
  async getCapabilityBriefs(
    input: GetCapabilityBriefsInput
  ): Promise<HubCapabilityBriefsResult> {
    if (input.tools.length === 0) return { briefs: {} };
    const workspaceId = input.workspaceId ?? this.workspaceId;
    const params = new URLSearchParams({ tools: input.tools.join(",") });
    if (workspaceId) params.set("workspaceId", workspaceId);
    if (input.door) params.set("door", input.door);
    return this.request<HubCapabilityBriefsResult>(
      "GET",
      `/api/hub/briefs?${params}`
    );
  }

  // ─── Commands & Agents ────────────────────────────────────────────────────

  /**
   * List available commands (automation shortcuts) in the workspace.
   */
  async listCommands(workspaceId?: string): Promise<HubCommand[]> {
    const wsId = workspaceId ?? this.workspaceId;
    const params = new URLSearchParams();
    if (wsId) params.set("workspaceId", wsId);
    const qs = params.toString() ? `?${params}` : "";
    const result = await this.request<
      HubCommand[] | HubListResponse<HubCommand>
    >("GET", `/api/hub/commands${qs}`);
    return unwrapList(result);
  }

  /**
   * Execute a command by slug.
   *
   * Note: The backend POST /commands/execute uses a `command` field (the shell command
   * string) and `userId`, not a `slug`. This maps ExecuteCommandInput.slug to `command`.
   */
  async executeCommand(
    input: ExecuteCommandInput
  ): Promise<{ status: string; result?: unknown }> {
    const userId = input.userId ?? (await this.resolveUserId());
    return this.request<{ status: string; result?: unknown }>(
      "POST",
      "/api/hub/commands/execute",
      {
        command: input.slug,
        userId,
        workspaceId: input.workspaceId ?? this.workspaceId,
        ...(input.parameters ? { parameters: input.parameters } : {}),
      }
    );
  }

  /**
   * List agent users provisioned in the workspace.
   */
  async listAgentUsers(workspaceId?: string): Promise<HubAgentUser[]> {
    const wsId = workspaceId ?? this.workspaceId;
    const params = new URLSearchParams();
    if (wsId) params.set("workspaceId", wsId);
    const qs = params.toString() ? `?${params}` : "";
    const result = await this.request<
      HubAgentUser[] | HubListResponse<HubAgentUser>
    >("GET", `/api/hub/agent-users${qs}`);
    return unwrapList(result);
  }

  // ─── Proactive posting ────────────────────────────────────────────────────

  /**
   * Post a proactive message to the user's personal channel.
   * For AI-initiated insights and summaries. Rate-limited: 3/hour, 10/day.
   * proactiveType must be one of: insight, suggestion, alert, nudge,
   * morning_briefing, weekly_digest, health_check.
   */
  async postProactive(
    userId: string,
    content: string,
    options?: { workspaceId?: string; type?: string }
  ): Promise<{ id: string }> {
    const wsId = options?.workspaceId ?? this.workspaceId;
    if (!wsId) throw new Error("workspaceId is required for postProactive");
    return this.request<{ id: string }>("POST", "/api/hub/proactive/post", {
      userId,
      workspaceId: wsId,
      content,
      proactiveType: options?.type ?? "insight",
    });
  }

  // ─── Capture pipeline ─────────────────────────────────────────────────────

  async captureStructure(
    input: CaptureStructureInput
  ): Promise<CaptureStructureResponse> {
    // Mirror the server's CaptureStructureRequestSchema `.refine`: at least
    // one of text/file/url is required. Fail fast client-side rather than
    // send a request the server will 400 on.
    if (!input.text && !input.file && !input.url) {
      throw new Error(
        "captureStructure requires at least one of `text`, `file`, or `url`"
      );
    }
    const userId = await this.resolveUserId();
    return this.request<CaptureStructureResponse>(
      "POST",
      "/api/hub/capture/structure",
      {
        userId,
        text: input.text,
        file: input.file,
        url: input.url,
        html: input.html,
        context: input.context,
        instructions: input.instructions,
        workspaceId: input.workspaceId ?? this.workspaceId,
        previousEntities: input.previousEntities,
      }
    );
  }

  async captureExecute(
    input: CaptureExecuteInput & { workspaceId?: string }
  ): Promise<CaptureExecuteResponse> {
    const userId = await this.resolveUserId();
    return this.request<CaptureExecuteResponse>(
      "POST",
      "/api/hub/capture/execute",
      {
        userId,
        entities: input.entities,
        relations: input.relations ?? [],
        workspaceId: input.workspaceId ?? this.workspaceId,
        // Keep this exact routing bundle in lockstep with CaptureExecuteInput
        // and the REST codec. Dropping it here silently made CLI/Raycast capture
        // behave differently from MCP despite all three using the same backend.
        projectId: input.projectId,
        targetWorkspaceId: input.targetWorkspaceId,
        keepRaw: input.keepRaw,
        file: input.file,
        idempotencyKey: input.idempotencyKey,
        workspaceRouting: input.workspaceRouting,
        aiWorkspaceId: input.aiWorkspaceId,
        aiWorkspaceConfidence: input.aiWorkspaceConfidence,
        aiWorkspaceReason: input.aiWorkspaceReason,
        workspaceChoice: input.workspaceChoice,
      }
    );
  }

  /**
   * Submit a designed entity graph as ONE reviewable composite proposal.
   *
   * This is intentionally distinct from captureExecute(): execute materializes
   * a prior structure result immediately, while this door keeps an autonomous
   * graph plan reviewable and applies entities, relations, and bindings together
   * only after approval.
   */
  async submitCaptureGraph(
    input: SubmitCaptureGraphInput
  ): Promise<SubmitCaptureGraphResult> {
    const {
      workspaceId,
      relations,
      bindings,
      sessions,
      documents,
      projects,
      links,
      ...body
    } = input;
    const resolvedWorkspaceId =
      workspaceId === undefined ? this.workspaceId : workspaceId;
    return this.request<SubmitCaptureGraphResult>(
      "POST",
      "/api/hub/capture/graph",
      {
        ...body,
        // Same rule as createEntity: the client default fills an unnamed
        // workspace; an explicit null keeps the graph pod-wide.
        ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
        relations: relations ?? [],
        bindings: bindings ?? [],
        // CONNECTED PLAN steps — only included when provided, so existing
        // entity-only callers see no change to the wire body.
        ...(sessions ? { sessions } : {}),
        ...(documents ? { documents } : {}),
        ...(projects ? { projects } : {}),
        ...(links ? { links } : {}),
      }
    );
  }

  // ─── Recall: the one door ──────────────────────────────────────────────────

  /**
   * `ask` — the unified recall verb. Routes a natural-language question across
   * all knowledge substrates (semantic entities, procedural runbooks, episodic
   * facts) server-side and returns ONE provenance-tagged answer. The canonical
   * recall door — prefer it over the fragmented searchEntities / recallMemory.
   * The server builds the profile catalog from the caller's workspace; the
   * client only sends the query (+ optional scope).
   */
  async ask(input: {
    query: string;
    workspaceId?: string;
    /** Optional project lens — orthogonal to workspaceId. */
    projectId?: string;
    limit?: number;
    /**
     * Return just the glass-box understanding + routing (no retrieval) — for a
     * caller that routes a query before fetching results (e.g. a palette
     * completing a type word). `answers` comes back empty.
     */
    parseOnly?: boolean;
  }): Promise<AskResponse> {
    return this.request<AskResponse>("POST", "/api/hub/knowledge/ask", {
      query: input.query,
      workspaceId: input.workspaceId ?? this.workspaceId,
      projectId: input.projectId,
      limit: input.limit,
      parseOnly: input.parseOnly,
    });
  }

  /**
   * `answer` — wrap existing POST /knowledge/answer (retrieve + synthesize).
   * Same retrieval as `ask`, then one focused synthesis. `answer` is null when
   * synthesis is unavailable; `sources` and `pending` still return so the
   * caller can show matches instead of inventing an empty success.
   */
  async answer(input: {
    query: string;
    workspaceId?: string;
    projectId?: string;
    limit?: number;
    /** sources | brief | full (default) — see `KnowledgeAnswerDetail`. */
    detail?: KnowledgeAnswerDetail;
  }): Promise<KnowledgeAnswerResponse> {
    return this.request<KnowledgeAnswerResponse>(
      "POST",
      "/api/hub/knowledge/answer",
      {
        query: input.query,
        workspaceId: input.workspaceId ?? this.workspaceId,
        projectId: input.projectId,
        limit: input.limit,
        detail: input.detail,
      }
    );
  }

  /**
   * `diagnose` — third door alongside ask + capture. Mode derived from payload,
   * not a chosen endpoint: {} → whole-pod health · {type} → class surface ·
   * {id} → auto-detect object · {agentId} → agent scorecard · {runId,flowType}
   * / {flowType,flowId} → run feed/detail.
   */
  async diagnose(input?: HubDiagnoseInput): Promise<HubDiagnoseResult> {
    return this.request<HubDiagnoseResult>(
      "POST",
      "/api/hub/diagnose",
      input ?? {}
    );
  }

  // ─── Focus Sessions ────────────────────────────────────────────────────────

  /**
   * Declare a focus session — Raycast/CLI "I'm starting work on X".
   * Wraps POST /api/hub/focus-sessions. Provide `workspaceId` and/or
   * `projectId` (at least one). `userId` is resolved from GET /users/me.
   *
   * This is declaration only — not the session runtime (no update/complete).
   * A `status: "proposed"` result is normal under governance; not an error.
   */
  async createFocusSession(
    input: CreateFocusSessionInput & FocusSessionTrackScope
  ): Promise<CreateFocusSessionResult> {
    const userId = await this.resolveUserId();
    // Project-only (and track-born — a track names its project) creates must
    // stay workspace-null — do not stamp this.workspaceId.
    const workspaceId =
      input.workspaceId ??
      (input.projectId || input.trackId ? undefined : this.workspaceId);
    return this.request<CreateFocusSessionResult>(
      "POST",
      "/api/hub/focus-sessions",
      {
        ...input,
        userId,
        ...(workspaceId ? { workspaceId } : {}),
      }
    );
  }

  /**
   * List focus sessions in a workspace. Wraps GET /api/hub/focus-sessions.
   * `workspaceId` is required by the door — defaults to the client's own.
   * Agent-facing defaults (`status`/`lens`/`kind` all `"all"`) intentionally
   * differ from the human tRPC lens — see the route's own note.
   */
  async listFocusSessions(
    options?: ListFocusSessionsOptions
  ): Promise<HubFocusSessionListItem[]> {
    const workspaceId = options?.workspaceId ?? this.workspaceId;
    const params = new URLSearchParams();
    if (workspaceId) params.set("workspaceId", workspaceId);
    if (options?.status) params.set("status", options.status);
    if (options?.limit !== undefined)
      params.set("limit", String(options.limit));
    if (options?.lens) params.set("lens", options.lens);
    if (options?.kind) params.set("kind", options.kind);
    if (options?.playbookId) params.set("playbookId", options.playbookId);
    if (options?.automationId) params.set("automationId", options.automationId);
    if (options?.subjectEntityId)
      params.set("subjectEntityId", options.subjectEntityId);
    return this.request<HubFocusSessionListItem[]>(
      "GET",
      `/api/hub/focus-sessions?${params}`
    );
  }

  /**
   * The work graph — every open session, every session settled in the last
   * `windowHours`, and the far end of every edge, in one read. Wraps
   * GET /api/hub/focus-sessions/graph. Pod-wide unless a lens is passed (the
   * client's own `workspaceId` is NOT applied: a graph is pod-wide by default).
   */
  async getWorkGraph(options?: GetWorkGraphOptions): Promise<HubWorkGraph> {
    const params = new URLSearchParams();
    if (options?.workspaceId) params.set("workspaceId", options.workspaceId);
    if (options?.projectId) params.set("projectId", options.projectId);
    if (options?.windowHours !== undefined)
      params.set("windowHours", String(options.windowHours));
    if (options?.kind) params.set("kind", options.kind);
    if (options?.lens) params.set("lens", options.lens);
    if (options?.trackId) params.set("trackId", options.trackId);
    if (options?.rootSessionId)
      params.set("rootSessionId", options.rootSessionId);
    const qs = params.toString() ? `?${params}` : "";
    return this.request<HubWorkGraph>(
      "GET",
      `/api/hub/focus-sessions/graph${qs}`
    );
  }

  /**
   * Read one focus session by id — the row plus its continuation packet
   * (rerun rule + criteria/verdict/evaluations when evaluable). Wraps
   * GET /api/hub/focus-sessions/:id. Throws `HubApiError` (404) when the
   * session does not exist or is not this caller's — never a plausible-looking
   * empty result, and never `null` (see `requestOrNull`'s own contract): a
   * missing session and a failed read must not collapse into one shape here.
   */
  async getFocusSession(
    id: string,
    options?: GetFocusSessionOptions
  ): Promise<HubFocusSessionWithContinuation> {
    const params = new URLSearchParams();
    if (options?.workspaceId) params.set("workspaceId", options.workspaceId);
    const qs = params.toString() ? `?${params}` : "";
    return this.request<HubFocusSessionWithContinuation>(
      "GET",
      `/api/hub/focus-sessions/${id}${qs}`
    );
  }

  /**
   * Update a focus session — progress, status, criteria, expected outputs, and
   * more. Wraps PATCH /api/hub/focus-sessions/:id. A `status: "proposed"`
   * result is normal under governance, not an error; the applied-row shape
   * merges `blockGuidelines`/`follow` only when this call triggered them.
   */
  async updateFocusSession(
    id: string,
    input: UpdateFocusSessionInput
  ): Promise<UpdateFocusSessionResult> {
    return this.request<UpdateFocusSessionResult>(
      "PATCH",
      `/api/hub/focus-sessions/${id}`,
      input
    );
  }

  /**
   * Close a focus session (any terminal exit — `closed`/`cancelled`/`failed`,
   * default `closed`). Wraps POST /api/hub/focus-sessions/:id/complete. Same
   * service as MCP `synap_complete_session`; returns the close pack
   * (pendingProposals, counts, warnings). A `status: "proposed"` result is
   * normal under governance — never an error.
   */
  async completeFocusSession(
    id: string,
    input?: CompleteFocusSessionInput
  ): Promise<CompleteFocusSessionResult> {
    return this.request<CompleteFocusSessionResult>(
      "POST",
      `/api/hub/focus-sessions/${id}/complete`,
      input ?? {}
    );
  }

  /**
   * Spawn a NEW session `spawned_from` this one, re-analysing its stored
   * sources with the current guidelines. Wraps
   * POST /api/hub/focus-sessions/:id/rerun. `mode: "replace"` is refused
   * (403 → thrown) for an agent credential — reverting approved work is a
   * human decision; `dryRun: true` reports counts + the cap verdict without
   * writing anything. CP already curates `synap_rerun_session`, so this
   * mirrors that door's precedent.
   */
  async rerunFocusSession(
    id: string,
    input: RerunFocusSessionInput
  ): Promise<RerunFocusSessionResult> {
    return this.request<RerunFocusSessionResult>(
      "POST",
      `/api/hub/focus-sessions/${id}/rerun`,
      input
    );
  }

  // ─── Structure doors: kinds, roles, workspaces, cells ─────────────────────
  //
  // GOVERNED writes. An agent caller gets `status: "proposed"` back as DATA —
  // success, awaiting the owner's review. Failures throw `HubApiError`; nothing
  // is swallowed into an empty result.

  /**
   * Define an entity kind (default) or a role (`profileKind: "role"`),
   * optionally with fields. Slug-idempotent. Same door as MCP
   * `synap_define_kind` / `synap_define_role`.
   */
  async createProfile(
    input: CreateProfileInput
  ): Promise<HubCreateProfileResult> {
    const userId = input.userId ?? (await this.resolveUserId());
    const workspaceId = input.workspaceId ?? this.workspaceId;
    if (!workspaceId)
      throw new Error("workspaceId is required for createProfile");
    return this.request<HubCreateProfileResult>("POST", "/api/hub/profiles", {
      ...input,
      userId,
      workspaceId,
    });
  }

  /**
   * Create a workspace from a definition. An agent caller — and any definition
   * that declares a kind the pod does not have yet — gets
   * `{ status: "proposed", proposalId }`.
   */
  async createWorkspaceFromDefinition(
    input: CreateWorkspaceFromDefinitionInput
  ): Promise<HubWorkspaceFromDefinitionResult> {
    return this.request<HubWorkspaceFromDefinitionResult>(
      "POST",
      "/api/hub/workspaces/from-definition",
      input
    );
  }

  /**
   * Define a cell (renderer source). Omit `workspaceId` for a pod-global cell —
   * the client's workspace is NOT substituted. An agent caller gets
   * `status: "proposed"`; a direct define returns `{ success, typeKey }`.
   */
  async defineCell(input: DefineCellInput): Promise<HubDefineCellResult> {
    return this.request<HubDefineCellResult>(
      "POST",
      "/api/hub/cells/define",
      input
    );
  }

  // ─── Playbooks ─────────────────────────────────────────────────────────────

  /**
   * List playbooks visible to the caller across the pod (member workspaces +
   * pod-wide). `workspaceId` narrows only. Follow `nextCursor` to page.
   */
  async listPlaybooks(
    options?: ListPlaybooksOptions
  ): Promise<HubPlaybookPage> {
    const params = new URLSearchParams();
    if (options?.workspaceId) params.set("workspaceId", options.workspaceId);
    if (options?.status) params.set("status", options.status);
    if (options?.limit) params.set("limit", String(options.limit));
    if (options?.cursor) params.set("cursor", options.cursor);
    const qs = params.toString();
    return this.request<HubPlaybookPage>(
      "GET",
      `/api/hub/playbooks${qs ? `?${qs}` : ""}`
    );
  }

  /**
   * Get a single playbook by ID with full details including stages and declared params.
   */
  async getPlaybook(playbookId: string): Promise<HubPlaybook> {
    return this.request<HubPlaybook>(
      "GET",
      `/api/hub/playbooks/${encodeURIComponent(playbookId)}`
    );
  }

  /** Create a playbook. An agent caller gets `status: "proposed"` + `reviewUrl`. */
  async createPlaybook(
    input: CreatePlaybookInput
  ): Promise<HubCreatePlaybookResult> {
    const workspaceId = input.workspaceId ?? this.workspaceId;
    if (!workspaceId) {
      throw new Error("workspaceId is required for createPlaybook");
    }
    return this.request<HubCreatePlaybookResult>("POST", "/api/hub/playbooks", {
      ...input,
      workspaceId,
    });
  }

  /**
   * Run a playbook. Returns `running`, `proposed` (agent launch awaiting
   * review), `blocked` (nothing ran: it uses skills that are not enabled —
   * `enableProposals` holds the requests filed to enable them), or
   * `already_running` (nothing started: your live run of it on the subject, or
   * on the goal criteria named, is `session`; pass `startAnother` for a second run).
   */
  async runPlaybook(
    playbookId: string,
    input?: RunPlaybookInput
  ): Promise<HubRunPlaybookResult> {
    return this.request<HubRunPlaybookResult>(
      "POST",
      `/api/hub/playbooks/${encodeURIComponent(playbookId)}/run`,
      input ?? {}
    );
  }

  // ─── Automations ───────────────────────────────────────────────────────────

  /**
   * List automations for the current user, optionally filtered by workspace and status.
   */
  async listAutomations(options?: {
    workspaceId?: string;
    status?: AutomationStatus;
    limit?: number;
  }): Promise<HubAutomation[]> {
    const userId = await this.resolveUserId();
    const wsId = options?.workspaceId ?? this.workspaceId;
    const params = new URLSearchParams({ userId });
    if (wsId) params.set("workspaceId", wsId);
    if (options?.status) params.set("status", options.status);
    if (options?.limit) params.set("limit", String(options.limit));
    const result = await this.request<
      HubAutomation[] | HubListResponse<HubAutomation>
    >("GET", `/api/hub/automations?${params}`);
    return unwrapList(result, "automations");
  }

  /**
   * Get a single automation by ID.
   */
  async getAutomation(
    automationId: string,
    options?: { workspaceId?: string }
  ): Promise<HubAutomation> {
    const userId = await this.resolveUserId();
    const wsId = options?.workspaceId ?? this.workspaceId;
    const params = new URLSearchParams({ userId });
    if (wsId) params.set("workspaceId", wsId);
    return this.request<HubAutomation>(
      "GET",
      `/api/hub/automations/${automationId}?${params}`
    );
  }

  /**
   * Create an automation. Defaults to status=draft.
   * Use activateAutomation() to enable it.
   */
  async createAutomation(input: CreateAutomationInput): Promise<HubAutomation> {
    const userId = input.userId ?? (await this.resolveUserId());
    const wsId = input.workspaceId ?? this.workspaceId;
    return this.request<HubAutomation>("POST", "/api/hub/automations/create", {
      ...input,
      userId,
      workspaceId: wsId ?? null,
    });
  }

  /**
   * Update an automation's definition or metadata.
   */
  async updateAutomation(
    automationId: string,
    input: UpdateAutomationInput
  ): Promise<HubAutomation> {
    const userId = input.userId ?? (await this.resolveUserId());
    const wsId = input.workspaceId ?? this.workspaceId;
    if (!wsId) throw new Error("workspaceId is required for updateAutomation");
    return this.request<HubAutomation>(
      "PATCH",
      `/api/hub/automations/${automationId}`,
      { ...input, userId, workspaceId: wsId }
    );
  }

  /**
   * Manually trigger an automation once with an optional payload.
   * Bypasses the automation's normal trigger config.
   */
  async triggerAutomation(
    automationId: string,
    options?: {
      payload?: Record<string, unknown>;
      workspaceId?: string;
    }
  ): Promise<{ status: string; runId?: string; result?: unknown }> {
    const userId = await this.resolveUserId();
    const wsId = options?.workspaceId ?? this.workspaceId;
    return this.request<{ status: string; runId?: string; result?: unknown }>(
      "POST",
      `/api/hub/automations/${automationId}/trigger`,
      { userId, workspaceId: wsId ?? null, payload: options?.payload }
    );
  }

  /**
   * Activate a draft or paused automation (sets status=active).
   */
  async activateAutomation(
    automationId: string,
    options?: { workspaceId?: string }
  ): Promise<HubAutomation> {
    const userId = await this.resolveUserId();
    const wsId = options?.workspaceId ?? this.workspaceId;
    if (!wsId)
      throw new Error("workspaceId is required for activateAutomation");
    return this.request<HubAutomation>(
      "POST",
      `/api/hub/automations/${automationId}/activate`,
      { userId, workspaceId: wsId }
    );
  }

  /**
   * Pause an active automation (sets status=paused).
   */
  async pauseAutomation(
    automationId: string,
    options?: { workspaceId?: string }
  ): Promise<HubAutomation> {
    const userId = await this.resolveUserId();
    const wsId = options?.workspaceId ?? this.workspaceId;
    if (!wsId) throw new Error("workspaceId is required for pauseAutomation");
    return this.request<HubAutomation>(
      "POST",
      `/api/hub/automations/${automationId}/pause`,
      { userId, workspaceId: wsId }
    );
  }

  // ─── Subscriptions / Reactions (Pulse) ────────────────────────────────────

  /**
   * List the user-wide Pulse feed — the timestamp-sorted union of reactive events.
   * Call getSubscriptionFanout() on an individual event for its dense reactions[].
   */
  async listSubscriptions(options?: {
    workspaceId?: string;
    kind?: ReactionKind;
    eventType?: string;
    lens?: ReactionLens;
    limit?: number;
  }): Promise<HubReactionEvent[]> {
    const wsId = options?.workspaceId ?? this.workspaceId;
    const params = new URLSearchParams();
    if (wsId) params.set("workspaceId", wsId);
    if (options?.kind) params.set("kind", options.kind);
    if (options?.eventType) params.set("eventType", options.eventType);
    if (options?.lens) params.set("lens", options.lens);
    if (options?.limit) params.set("limit", String(options.limit));
    const qs = params.toString() ? `?${params}` : "";
    const result = await this.request<
      HubReactionEvent[] | HubListResponse<HubReactionEvent>
    >("GET", `/api/hub/subscriptions${qs}`);
    return unwrapList(result, "items");
  }

  /**
   * Get the reaction fan-out for a single event — full reactions[] populated.
   */
  async getSubscriptionFanout(
    eventId: string,
    options?: { lens?: ReactionLens }
  ): Promise<HubReactionEvent> {
    const params = new URLSearchParams();
    if (options?.lens) params.set("lens", options.lens);
    const qs = params.toString() ? `?${params}` : "";
    return this.request<HubReactionEvent>(
      "GET",
      `/api/hub/subscriptions/${eventId}/fanout${qs}`
    );
  }

  // ─── Notifications ─────────────────────────────────────────────────────────

  /**
   * Persist a notification and emit notification:new to the frontend.
   * Use for IS-originated events (skill.triggered, agent actions, etc.).
   * Backend-originated notifications (vault, proposals) use NotificationService directly.
   */
  async createNotification(
    input: CreateNotificationInput
  ): Promise<{ id: string }> {
    return this.request<{ id: string }>(
      "POST",
      "/api/hub/notifications",
      input
    );
  }

  // ─── Webhooks ──────────────────────────────────────────────────────────────

  /**
   * List delivery log for a webhook subscription.
   * Powers the Reactions Health tab and replay flows.
   */
  async getWebhookDeliveries(
    subscriptionId: string,
    options?: { limit?: number }
  ): Promise<HubWebhookDelivery[]> {
    const params = new URLSearchParams();
    if (options?.limit) params.set("limit", String(options.limit));
    const qs = params.toString() ? `?${params}` : "";
    const result = await this.request<
      HubWebhookDelivery[] | HubListResponse<HubWebhookDelivery>
    >("GET", `/api/hub/webhooks/${subscriptionId}/deliveries${qs}`);
    return unwrapList(result);
  }

  // ─── Skills & rules (prompt-injecting authoring doors) ─────────────────────
  //
  // Both of these write PROSE that the pod's dynamic-skill-loader can inject
  // into the OWNER's own agents' prompts. The pod — not this client — is what
  // keeps that safe: the capability gate routes an agent-authored write to a
  // proposal, and an agent-authored skill/rule is born UNAPPROVED so it cannot
  // load into a prompt before a human approves it. Neither method exposes an
  // approve/auto-approve affordance, and neither may ever grow one.

  /**
   * Author a skill — Documentation (`body`) + OPTIONAL executable (`code`).
   *
   * `kind` is DERIVED by the pod from code presence; prose-only is a teaching
   * skill and needs a `slug`, because `load_skill` resolves `skills.body` BY
   * SLUG and by nothing else. An agent key gets `status: "proposed"` — that is
   * a SUCCESS, queued for the owner's review.
   */
  async createSkill(input: CreateSkillInput): Promise<HubCreateSkillResult> {
    return this.request<HubCreateSkillResult>("POST", "/api/hub/skills", input);
  }

  /**
   * Create a rule — `intent` alone is a prose FACT rule; `intent` + `sentence`
   * is a BEHAVIOUR rule the pod compiles into an automation or REFUSES.
   *
   * A refusal (`status: "denied"`) comes back as HTTP 403 and therefore THROWS
   * a `HubApiError` carrying the pod's reason — it is a verdict, not a
   * transient error, so resending it unchanged fails identically.
   * `status: "proposed"` resolves normally and is a SUCCESS.
   */
  async createRule(input: CreateRuleInput): Promise<HubCreateRuleResult> {
    return this.request<HubCreateRuleResult>("POST", "/api/hub/rules", input);
  }

  // ─── Tracks (a method running inside a project) ────────────────────────────
  //
  // ONE set of track methods for every consumer (IS, CLI, Raycast). Writes are
  // governed server-side (checkPermissionOrPropose): `status: "proposed"` is a
  // SUCCESS, queued for review. `missingDomains` / `domainsNote` and
  // `domainFallback` / `domainNote` are returned UNTOUCHED — they are the
  // pod's honest report that a stage's domain has no workspace to run in.

  /** A project's tracks (archived omitted unless `includeArchived`). */
  async listTracks(
    projectId: string,
    options?: ListTracksOptions
  ): Promise<HubTrack[]> {
    const params = new URLSearchParams({ projectId });
    if (options?.includeArchived) params.set("includeArchived", "true");
    const res = await this.request<{ items?: HubTrack[] }>(
      "GET",
      `/api/hub/tracks?${params.toString()}`
    );
    return res?.items ?? [];
  }

  /**
   * Every goal (track) the caller can see, pod-wide — the Goals collection
   * (W5). Newest first, paged: pass the page's `nextCursor` back as `cursor`
   * until it is `null`. Same read and visibility as {@link listTracks}.
   */
  async listAllTracks(options?: ListAllTracksOptions): Promise<HubTrackPage> {
    const params = new URLSearchParams();
    if (options?.includeArchived) params.set("includeArchived", "true");
    if (options?.limit !== undefined)
      params.set("limit", String(options.limit));
    if (options?.cursor) params.set("cursor", options.cursor);
    const query = params.toString();
    const res = await this.request<HubTrackPage>(
      "GET",
      `/api/hub/tracks${query ? `?${query}` : ""}`
    );
    return { items: res.items, nextCursor: res.nextCursor ?? null };
  }

  /** One track, with its pinned stages positioned against `currentStage`. */
  async getTrack(trackId: string): Promise<HubTrack> {
    return this.request<HubTrack>(
      "GET",
      `/api/hub/tracks/${encodeURIComponent(trackId)}`
    );
  }

  /** Start a method (project-scoped playbook) on a project. Idempotent. */
  async startTrack(input: StartTrackInput): Promise<HubStartTrackResult> {
    return this.request<HubStartTrackResult>("POST", "/api/hub/tracks", input);
  }

  /** Move a track to any declared stage. Returns the entered stage's `offer`. */
  async advanceTrack(
    trackId: string,
    input: AdvanceTrackInput
  ): Promise<HubAdvanceTrackResult> {
    return this.request<HubAdvanceTrackResult>(
      "POST",
      `/api/hub/tracks/${encodeURIComponent(trackId)}/advance`,
      input
    );
  }

  /**
   * Move a track through its lifecycle. Closing (`completed`) or dropping
   * (`archived`) needs `close` (the verdict); both are final — reopen with
   * {@link reopenTrack}. An agent's close always comes back `proposed`.
   * `expectedStatus` is the status the caller read the track in — an agent
   * always sends it; if the track moved meanwhile the pod answers 409 and
   * writes nothing.
   */
  async setTrackStatus(
    trackId: string,
    status: HubTrackStatus,
    reasoning?: string,
    close?: TrackCloseInput,
    expectedStatus?: HubTrackStatus
  ): Promise<HubTrackWriteResult> {
    return this.request<HubTrackWriteResult>(
      "PATCH",
      `/api/hub/tracks/${encodeURIComponent(trackId)}`,
      {
        status,
        ...(reasoning ? { reasoning } : {}),
        ...(close?.verdict ? { verdict: close.verdict } : {}),
        ...(close?.verdictReason ? { verdictReason: close.verdictReason } : {}),
        ...(expectedStatus ? { expectedStatus } : {}),
      }
    );
  }

  /**
   * Put someone on a goal — a judge (a person), a delegate (a person or an
   * agent, with a commitment) or an integrator. Owner or judge only; handing
   * a goal to ANOTHER agent comes back `proposed` (a person approves).
   */
  async addTrackParticipant(
    trackId: string,
    input: AddTrackParticipantInput
  ): Promise<HubTrackParticipantsResult> {
    return this.request<HubTrackParticipantsResult>(
      "POST",
      `/api/hub/tracks/${encodeURIComponent(trackId)}/participants`,
      input
    );
  }

  /** Take someone off a goal (never its owner). Owner or judge only. */
  async removeTrackParticipant(
    trackId: string,
    participantId: string
  ): Promise<HubTrackParticipantsResult> {
    return this.request<HubTrackParticipantsResult>(
      "DELETE",
      `/api/hub/tracks/${encodeURIComponent(trackId)}/participants/${encodeURIComponent(participantId)}`
    );
  }

  /**
   * The delegate answers their OWN commitment: accept · counter (text) ·
   * decline (text optional) · report_impossible (text, after accepting). A
   * report is not the goal's verdict — the judge still decides.
   */
  async answerTrackCommitment(
    trackId: string,
    participantId: string,
    input: AnswerTrackCommitmentInput
  ): Promise<HubTrackParticipantsResult> {
    return this.request<HubTrackParticipantsResult>(
      "POST",
      `/api/hub/tracks/${encodeURIComponent(trackId)}/participants/${encodeURIComponent(participantId)}/answer`,
      input
    );
  }

  /** The owner or judge acknowledges an "impossible" report (a person's act). */
  async acknowledgeTrackReport(
    trackId: string,
    participantId: string
  ): Promise<HubTrackParticipantsResult> {
    return this.request<HubTrackParticipantsResult>(
      "POST",
      `/api/hub/tracks/${encodeURIComponent(trackId)}/participants/${encodeURIComponent(participantId)}/acknowledge`,
      {}
    );
  }

  /**
   * "Make it a goal": a goal / objective / okr ENTITY becomes a goal, once
   * (linked `promoted_to`; an ended entity arrives closed or dropped). An
   * agent's conversion comes back `proposed`.
   */
  async convertToGoal(
    input: ConvertToGoalInput
  ): Promise<HubConvertToGoalResult> {
    return this.request<HubConvertToGoalResult>(
      "POST",
      "/api/hub/tracks/convert",
      input
    );
  }

  /**
   * "Keep watching it": from a goal closed as met, a new goal of kind
   * operation that keeps its result alive (linked `spawned_from`).
   */
  async startOperationFrom(
    trackId: string,
    input?: ReopenTrackInput
  ): Promise<HubStartTrackResult> {
    return this.request<HubStartTrackResult>(
      "POST",
      `/api/hub/tracks/${encodeURIComponent(trackId)}/operation`,
      input ?? {}
    );
  }

  /** Reopen a closed or dropped goal as a NEW version (linked `replaces`). */
  async reopenTrack(
    trackId: string,
    input?: ReopenTrackInput
  ): Promise<HubStartTrackResult> {
    return this.request<HubStartTrackResult>(
      "POST",
      `/api/hub/tracks/${encodeURIComponent(trackId)}/reopen`,
      input ?? {}
    );
  }

  /**
   * Set where the goal is heading, its KPI and what it holds (end state,
   * criteria, drop conditions, kind of work, uncertainty). An agent's write
   * comes back `proposed`; criteria it sets always do.
   */
  async updateTrack(
    trackId: string,
    input: UpdateTrackInput
  ): Promise<HubTrackWriteResult> {
    return this.request<HubTrackWriteResult>(
      "PATCH",
      `/api/hub/tracks/${encodeURIComponent(trackId)}/direction`,
      input
    );
  }

  /**
   * The goal's JUDGE accepts a claimed criterion, sends it back or rejects
   * it (R2). Refused for an agent key and for anyone but the judge.
   */
  async acceptTrackCriterion(
    trackId: string,
    criterionKey: string,
    input: AcceptTrackCriterionInput
  ): Promise<{ status: "updated" | "unchanged"; track: HubTrack }> {
    return this.request<{ status: "updated" | "unchanged"; track: HubTrack }>(
      "POST",
      `/api/hub/tracks/${encodeURIComponent(trackId)}/criteria/${encodeURIComponent(criterionKey)}/acceptance`,
      input
    );
  }

  /** Answer (some of) the method's params — merged; `null` clears one. */
  async setTrackParams(
    trackId: string,
    params: Record<string, unknown>,
    reasoning?: string
  ): Promise<HubTrackWriteResult> {
    return this.request<HubTrackWriteResult>(
      "PATCH",
      `/api/hub/tracks/${encodeURIComponent(trackId)}/params`,
      { params, ...(reasoning ? { reasoning } : {}) }
    );
  }

  /**
   * Start the session a stage offers (idempotent). Without `stageKey` the
   * track's CURRENT stage is used — read from GET /tracks/:id, because the
   * Hub route names the stage in its path. A track standing on no stage is
   * refused here with the pod's own wording rather than guessed.
   */
  async startStageSession(
    trackId: string,
    input?: StartStageSessionInput
  ): Promise<HubStartStageSessionResult> {
    let stageKey = input?.stageKey;
    if (!stageKey) {
      const track = await this.getTrack(trackId);
      if (!track.currentStage && (track.stages ?? []).length === 0) {
        // A STAGE-LESS track (a goal): its work is a session filed
        // into it — the session door with `trackId`, never a refusal.
        const created = await this.createFocusSession({
          trackId,
          goal: input?.goal || track.name,
        });
        if (created.status === "proposed") {
          // The proposed arm of the union (HubFocusSession's index signature
          // keeps TS from narrowing it on `status` alone).
          const p = created as Extract<
            CreateFocusSessionResult,
            { session: null }
          >;
          return {
            status: "proposed",
            proposalId: p.proposalId,
            ...(p.reviewUrl ? { reviewUrl: p.reviewUrl } : {}),
            ...(p.message ? { message: p.message } : {}),
            stageKey: null,
          };
        }
        return {
          status: "created",
          stageKey: null,
          session: created as HubFocusSession,
        };
      }
      if (!track.currentStage) {
        throw new HubApiError(
          `Goal "${track.name}" stands on no stage — pass stageKey.`,
          400,
          { error: "no_current_stage" }
        );
      }
      stageKey = track.currentStage;
    }
    const body: Record<string, string> = {};
    if (input?.title) body.title = input.title;
    if (input?.goal) body.goal = input.goal;
    return this.request<HubStartStageSessionResult>(
      "POST",
      `/api/hub/tracks/${encodeURIComponent(trackId)}/stages/${encodeURIComponent(stageKey)}/sessions`,
      body
    );
  }

  // ─── Space operations (the Hub rest/workspace-ops.ts routes, R8a) ─────────
  //
  // Thin wrappers — every guard, floor and audit row lives in the governed
  // tRPC procedure the route forwards to. An agent key gets `status:
  // "proposed"` (202): a SUCCESS, queued for review.

  /**
   * Archive a space (hides it, PAUSES its space-scoped automations) — or, with
   * `restore`, un-archive it (restore re-enables nothing). DESTRUCTIVE.
   */
  async archiveWorkspace(
    workspaceId: string,
    options?: { restore?: boolean; reasoning?: string }
  ): Promise<HubArchiveWorkspaceResult> {
    const verb = options?.restore ? "restore" : "archive";
    return this.request<HubArchiveWorkspaceResult>(
      "POST",
      `/api/hub/workspaces/${encodeURIComponent(workspaceId)}/${verb}`,
      options?.reasoning ? { reasoning: options.reasoning } : {}
    );
  }

  /** Rename / re-describe a space. Settings are deliberately not editable. */
  async renameWorkspace(
    workspaceId: string,
    input: { name?: string; description?: string }
  ): Promise<HubRenameWorkspaceResult> {
    return this.request<HubRenameWorkspaceResult>(
      "PATCH",
      `/api/hub/workspaces/${encodeURIComponent(workspaceId)}`,
      input
    );
  }

  /** Move entities into another space — per entity: moved | proposed | error. */
  async moveEntities(input: MoveEntitiesInput): Promise<HubMoveEntitiesResult> {
    return this.request<HubMoveEntitiesResult>(
      "POST",
      "/api/hub/entities/move",
      input
    );
  }

  /** Let another space see and use a SHARED kind. Widens visibility. */
  async grantProfileAccess(
    input: GrantProfileAccessInput
  ): Promise<HubGrantProfileAccessResult> {
    return this.request<HubGrantProfileAccessResult>(
      "POST",
      "/api/hub/profiles/grant-access",
      input
    );
  }
}
