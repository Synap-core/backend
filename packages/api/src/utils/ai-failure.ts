/**
 * ONE door from an AI/IS failure to the words a user reads.
 *
 * The rule this module exists to enforce: **never assert a cause the code did
 * not verify, and never recommend an action that cannot work.** The bug it
 * replaces told users "the AI service is recovering from a temporary overload,
 * please try again shortly" while the real failure was `HTTP 402 Insufficient
 * Balance` — the LLM provider was out of credit. No amount of retrying could
 * ever have fixed that, and nothing was recovering from anything.
 *
 * Classification is EVIDENCE-ONLY: an HTTP status carried on the error, a
 * provider error code, or an unambiguous token in the error text. When there is
 * no evidence, the class is `unknown` and the copy SAYS so — it does not guess.
 *
 * Relationship to `classifyDispatchFailure` (connectors/external-dispatch.ts):
 * that is the sibling classifier for *connector dispatch* failures, which
 * always arrive with a known HTTP status and whose classes drive reconnect /
 * connect affordances in the browser. This one starts from a thrown `unknown`,
 * and needs the distinction that one does not carry — billing/quota exhaustion
 * (operator must act) vs. a retryable outage. It is deliberately a LEAF module
 * (no DB, no connector imports) so the MCP handlers and the chat send path can
 * import it without pulling the dispatch graph in. Keep the two precedence
 * orders in sync in spirit: no-credit and credential-rejection outrank
 * transient, because calling a 402 "temporary" is the exact defect above.
 */

/**
 * What the evidence actually showed.
 *
 *   quota            — 402 / insufficient balance / credit or billing exhausted
 *   plan_quota       — an allowance (provider quota, spend guard) is used up
 *   account_quota    — THIS account's monthly plan quota (IS quota middleware)
 *   not_entitled     — the account's plan does not include AI (IS entitlement middleware)
 *   credits_empty    — the pod's billing account has no AI credits left (IS account gate)
 *   spend_limit      — the pod reached the monthly AI spending limit its owner set (IS account gate)
 *   access_suspended — the account's subscription payment failed (IS account gate)
 *   account_inactive — this account's AI access is switched off (IS auth middleware)
 *   budget           — the shared monthly AI budget is used up (IS spend guard; NOT the provider)
 *   auth             — 401/403, credentials rejected by the AI service
 *   rate_limit       — 429
 *   timeout          — the call was aborted on our deadline
 *   circuit          — our client refused to call out (breaker open after repeated failures)
 *   entitlement_unavailable — the IS could not read the account's entitlement (Control Plane unreachable)
 *   no_service       — no AI service was ever connected to this pod
 *   upstream         — 5xx from the AI service
 *   bad_request      — 4xx: the request itself was rejected as invalid
 *   invalid_response — the call succeeded but the payload was unusable
 *   unknown          — no usable evidence. Say exactly that.
 */
import { isUnsetIntelligenceEndpoint } from "@synap-core/core";
import type {
  IsFailureAction,
  IsFailureActor,
  IsFailureEnvelope,
} from "@synap-core/types";
import {
  IS_FAILURE_ACTIONS,
  aiAvailabilityCopy,
  resolveAiFailureState,
  resolveAiRefusal,
} from "@synap-core/types/ai-availability";

export type AiFailureClass =
  | "quota"
  | "plan_quota"
  | "account_quota"
  | "not_entitled"
  | "credits_empty"
  | "spend_limit"
  | "access_suspended"
  | "account_inactive"
  | "budget"
  | "context_length"
  | "content_filter"
  | "cancelled"
  | "auth"
  | "rate_limit"
  | "timeout"
  | "circuit"
  | "entitlement_unavailable"
  | "no_service"
  | "upstream"
  | "bad_request"
  | "invalid_response"
  | "unknown";

/**
 * WIRE CONTRACT — the stable `code` emitted on `CHAT_STREAM_ERROR` alongside
 * `error` and `retryable`. The browser reads it to decide affordances (notably
 * whether a Retry button may be offered at all); it is NOT display text, so it
 * must stay stable even if the copy is reworded.
 *
 * One code per class we can actually EVIDENCE — no code exists for a state we
 * cannot distinguish. `upstream_error`, `bad_request` and `invalid_response`
 * are additions beyond the first six agreed with the app side; they are the
 * remaining classes this module can prove, and collapsing them into `unknown`
 * would throw away evidence we hold.
 *
 * The union itself lives in `@synap-core/types/ai-availability`
 * (`AI_FAILURE_CODES`), where the UI availability model classifies every code
 * at compile time — add a code THERE, and the build makes you classify it.
 */
export type { AiFailureCode } from "@synap-core/types/ai-availability";
import type { AiFailureCode } from "@synap-core/types/ai-availability";

export interface AiFailureDescription {
  readonly class: AiFailureClass;
  /** Stable wire code — see AiFailureCode. */
  readonly code: AiFailureCode;
  /** Can the SAME request succeed on a retry, with no human action? */
  readonly retryable: boolean;
  /** Does a human operator have to change something before it can ever work? */
  readonly needsOperator: boolean;
  /** User-facing text. Never asserts an unverified cause. */
  readonly message: string;
  /**
   * WHO must act: `payer` for an account refusal, `operator` for a state no
   * user can fix. Omitted when the class names neither (a transient fault, a
   * prompt the user must change).
   */
  readonly actor?: IsFailureActor;
  /**
   * WHAT the actor does (`top_up`, `ask_admin`, …), exactly as the IS stated
   * it for this caller; `none` for operator states. Omitted when not stated —
   * never guessed.
   */
  readonly action?: IsFailureAction;
}

/** Extract an HTTP status from whatever shape the failure arrived in. */
function extractStatus(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null) {
    const bag = error as Record<string, unknown>;
    for (const key of ["status", "statusCode"]) {
      const value = bag[key];
      if (typeof value === "number" && value >= 100 && value <= 599) {
        return value;
      }
    }
    const response = bag.response;
    if (typeof response === "object" && response !== null) {
      const nested = (response as Record<string, unknown>).status;
      if (typeof nested === "number") return nested;
    }
  }
  // Textual fallback, but only where the number is UNAMBIGUOUSLY a status: the
  // shapes our own clients throw ("Intelligence Hub error: 402 Payment
  // Required", "IS answer HTTP 503", "status=429"). A bare 3-digit number
  // anywhere in a message is NOT treated as a status — that would invent
  // evidence, which is the thing this module exists to prevent.
  const text = messageOf(error);
  const match = /(?:\berror:\s*|\bHTTP\s*|\bstatus[=:]\s*)(\d{3})\b/i.exec(
    text
  );
  if (match) {
    const parsed = Number(match[1]);
    if (parsed >= 100 && parsed <= 599) return parsed;
  }
  return undefined;
}

/**
 * A short, already-vetted reason carried on the error by the caller.
 *
 * `intelligence-hub-client` attaches `.detail` ONLY for the Intelligence
 * Service's own validation envelope, whose messages are our own strings. It is
 * never a raw upstream body, so it is safe to put in front of a user — and it
 * is the difference between "invalid" and "turnContext may not contain more
 * than 20 items".
 */
function detailOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const value = (error as Record<string, unknown>).detail;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 300) : undefined;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null) {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === "string") return message;
  }
  return "";
}

/** A provider error code, when one was carried on the error. */
function extractCode(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const bag = error as Record<string, unknown>;
    for (const key of ["code", "errorCode", "error_code", "name"]) {
      const value = bag[key];
      if (typeof value === "string") return value;
    }
  }
  return "";
}

/**
 * The Intelligence Service's own failure codes → our classes. EXPLICIT, so a
 * code we have never seen resolves to `unknown` (and says so) instead of being
 * string-matched onto whichever class looks closest.
 *
 * Note `insufficient_credit` and `quota_exhausted` are DIFFERENT things — one
 * is an empty wallet, the other a spent allowance — and they prove different
 * availability states (a provider issue, a paused budget), so they do not
 * share a class.
 * `cancelled` is not a fault at all; it is here because the IS can emit it.
 */
const IS_CODE_TO_CLASS: Record<string, AiFailureClass> = {
  insufficient_credit: "quota",
  quota_exhausted: "plan_quota",
  // The IS's own REFUSALS (quota / entitlement middleware), not provider
  // failures. Before they carried a code, the pod read the bare status: a
  // monthly-quota 429 became "rate-limited, try again shortly" and a
  // not-entitled 403 became "credentials rejected" — both false.
  account_quota_exceeded: "account_quota",
  not_entitled: "not_entitled",
  // The IS account gate (cached Control Plane billing state).
  credits_empty: "credits_empty",
  spend_limit_reached: "spend_limit",
  access_suspended: "access_suspended",
  account_inactive: "account_inactive",
  // OUR spend guard, not the provider: `quota_exhausted` above says "the AI
  // provider's quota", which is false for a fleet budget stop.
  llm_budget_exceeded: "budget",
  context_length_exceeded: "context_length",
  content_filter: "content_filter",
  auth: "auth",
  rate_limit: "rate_limit",
  timeout: "timeout",
  circuit_open: "circuit",
  // The IS could not read the account's entitlement (503): a moment, not a refusal.
  entitlement_unavailable: "entitlement_unavailable",
  provider_error: "upstream",
  cancelled: "cancelled",
  unknown: "unknown",
};

/** Read the IS failure envelope off an error, wherever it was attached. */
export function extractFailureEnvelope(
  error: unknown
): IsFailureEnvelope | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const bag = error as Record<string, unknown>;
  // Carried on `.failure` — how send-message attaches it to the Error it
  // throws for an SSE `error` frame. This is the ONLY unambiguous shape.
  if (typeof bag.failure === "object" && bag.failure !== null) {
    return bag.failure as IsFailureEnvelope;
  }
  // A bare envelope passed straight in. It must carry `retryable` to qualify:
  // a plain Error with a `.code` (e.g. a provider's "insufficient_quota", or
  // Node's "ECONNREFUSED") is NOT an IS envelope, and reading it as one would
  // send a perfectly classifiable failure to `unknown`.
  if (typeof bag.retryable === "boolean" && typeof bag.code === "string") {
    return bag as IsFailureEnvelope;
  }
  return undefined;
}

/**
 * Map a failure to its class using evidence only.
 *
 * Precedence is deliberate: quota and auth are checked BEFORE the transient
 * families, so a 402 whose body happens to mention a timeout is still reported
 * as "an operator must act", never as "try again".
 */
export function classifyAiFailure(error: unknown): AiFailureClass {
  // BEST evidence first: the IS's structured envelope. Its `code` is mapped
  // through an explicit table — never string-matched — and an unrecognised
  // code falls to `unknown` rather than guessing the nearest neighbour.
  const envelope = extractFailureEnvelope(error);
  if (envelope?.code) {
    return IS_CODE_TO_CLASS[envelope.code] ?? "unknown";
  }

  const status = extractStatus(error);
  const text = `${messageOf(error)} ${extractCode(error)}`;

  // quota — the provider will not serve us until someone pays. NOT retryable.
  if (
    status === 402 ||
    /insufficient[_ ](?:balance|quota|credit)|payment required|quota exceeded|out of credit|billing/i.test(
      text
    )
  ) {
    return "quota";
  }

  // auth — credentials rejected. NOT retryable by the user.
  if (
    status === 401 ||
    status === 403 ||
    /unauthorized|forbidden|invalid[_ ]api[_ ]key|authentication failed|credential/i.test(
      text
    )
  ) {
    return "auth";
  }

  if (status === 429 || /rate[_ ]?limit|too many requests/i.test(text)) {
    return "rate_limit";
  }

  // circuit — OUR client declined to call out. Checked before timeout because
  // the breaker message is our own and unambiguous.
  if (/circuit open/i.test(text)) return "circuit";

  if (
    status === 408 ||
    /\baborted?\b|timed? ?out|timeout|ETIMEDOUT/i.test(text)
  ) {
    return "timeout";
  }

  if (status !== undefined && status >= 500) return "upstream";

  // Transport-level failures are outages of the same shape as a 5xx, unless
  // the address called was only the built-in default: then nobody ever set up
  // an AI service here, and asking again can never work.
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed/i.test(text)) {
    return isUnsetIntelligenceEndpoint(text) ? "no_service" : "upstream";
  }

  if (status !== undefined && status >= 400) return "bad_request";

  return "unknown";
}

/**
 * Per class: the wire code, the retry verdict, whether an operator must act
 * and, for a class about the REQUEST only, its sentence.
 *
 * A class whose code proves an AI availability state (`resolveAiFailureState`
 * in `@synap-core/types/ai-availability`: credits, plan, payment, a paused
 * budget, a provider or service state) carries NO sentence here: its words
 * come from the one copy deck (`aiAvailabilityCopy`), the same words every
 * surface shows for that state. That is what keeps billing policy ("next
 * month", "raise the budget", "an operator has to top up") out of the pod: the
 * deck states only facts that arrive as data. The guard test derives that
 * split from the classification, so a class cannot keep a sentence of its own
 * once its code maps to a state.
 */
const COPY: Record<
  AiFailureClass,
  {
    code: AiFailureCode;
    retryable: boolean;
    needsOperator: boolean;
    message?: string;
  }
> = {
  quota: { code: "provider_no_credit", retryable: false, needsOperator: true },
  plan_quota: {
    code: "quota_exhausted",
    retryable: false,
    needsOperator: true,
  },
  // The account's own refusals: no operator fix exists, and the same request
  // cannot succeed until the account changes.
  account_quota: {
    code: "account_quota_exceeded",
    retryable: false,
    needsOperator: false,
  },
  not_entitled: {
    code: "not_entitled",
    retryable: false,
    needsOperator: false,
  },
  credits_empty: {
    code: "credits_empty",
    retryable: false,
    needsOperator: false,
  },
  spend_limit: {
    code: "spend_limit_reached",
    retryable: false,
    needsOperator: false,
  },
  access_suspended: {
    code: "access_suspended",
    retryable: false,
    needsOperator: false,
  },
  // The account itself is switched off: not a credentials fault.
  account_inactive: {
    code: "account_inactive",
    retryable: false,
    needsOperator: false,
  },
  budget: {
    code: "llm_budget_exceeded",
    retryable: false,
    needsOperator: true,
  },
  // Neither of the next two is an operator problem: the OPERATOR cannot make a
  // prompt shorter or make a safety filter accept it. `needsOperator: false`
  // therefore, and `retryable: false` because resending the SAME request
  // reproduces the same refusal — the user has to change the request itself.
  context_length: {
    code: "context_length_exceeded",
    retryable: false,
    needsOperator: false,
    message:
      "This conversation is longer than the model can read in one go, so the answer was cut off. Sending the same request again will not help \u2014 start a new thread or shorten what you sent.",
  },
  content_filter: {
    code: "content_filter",
    retryable: false,
    needsOperator: false,
    message:
      "The AI provider's safety filter refused this request. Sending the same request again will not help \u2014 rewording it may.",
  },
  cancelled: {
    code: "cancelled",
    retryable: true,
    needsOperator: false,
    message: "The request was cancelled before the AI service finished.",
  },
  auth: { code: "provider_auth", retryable: false, needsOperator: true },
  rate_limit: {
    code: "rate_limited",
    retryable: true,
    needsOperator: false,
    message: "The AI provider is rate-limiting us right now.",
  },
  timeout: {
    code: "timeout",
    retryable: true,
    needsOperator: false,
    message:
      "The AI service did not answer before the request deadline, so the turn was cut off.",
  },
  // The breaker opened on repeated failures: the deck's `service_down`.
  circuit: { code: "circuit_open", retryable: true, needsOperator: false },
  no_service: {
    code: "no_ai_service",
    retryable: false,
    needsOperator: true,
    message:
      "No AI service is connected to this pod. Asking again will not help until one is set up.",
  },
  // The account service (Control Plane) could not be reached, so the IS could
  // not tell whether AI is included: no operator or payer acts, a retry may pass.
  entitlement_unavailable: {
    code: "entitlement_unavailable",
    retryable: true,
    needsOperator: false,
    message:
      "AI is paused for a moment: the account service could not be reached.",
  },
  upstream: {
    code: "upstream_error",
    retryable: true,
    needsOperator: false,
    message: "The AI service returned a server error.",
  },
  bad_request: {
    code: "bad_request",
    retryable: false,
    needsOperator: true,
    // Deliberately does NOT name an actor. A 4xx on the AI call can come from
    // the AI provider OR from the Intelligence Service's own request
    // validation, and at this layer we cannot tell which — the 2026-08-20
    // Companion outage was our own zod schema, reported to users as "the AI
    // service rejected" it. Naming an unverified culprit is exactly what this
    // module exists to prevent. When a reason IS available it is appended by
    // `describeAiFailure` below.
    message:
      "The request was rejected as invalid before the AI could answer. Retrying the same request will not help — this one needs a fix on our side.",
  },
  invalid_response: {
    code: "invalid_response",
    retryable: false,
    needsOperator: true,
    message:
      "The AI service answered, but the answer could not be read. Retrying the same request may produce the same result — the raw response is in the pod logs.",
  },
  // `unknown` defaults `retryable: false` DELIBERATELY. `retryable` drives the
  // browser's Retry button, and a button is an invitation: offering one we
  // cannot evidence will work is the same defect as inventing a cause. The
  // user can always send the message again themselves, so the cost of the
  // conservative default is one lost shortcut, not a lost recovery.
  unknown: {
    code: "unknown",
    retryable: false,
    needsOperator: false,
    message:
      "The call to the AI service failed, and we do not yet know why. The raw error is in the pod logs.",
  },
};

/**
 * Classes where the ACCOUNT'S payer must act (pay, renew, re-enable). Every
 * `needsOperator` class is the operator's. Everything else names no actor.
 */
const PAYER_CLASSES: ReadonlySet<AiFailureClass> = new Set([
  "credits_empty",
  "spend_limit",
  "access_suspended",
  "not_entitled",
  "account_quota",
  "account_inactive",
]);

const ACTIONS: ReadonlySet<string> = new Set<IsFailureAction>(
  IS_FAILURE_ACTIONS
);

function actorAndAction(
  failureClass: AiFailureClass,
  needsOperator: boolean,
  stated: IsFailureAction | null | undefined
): { actor?: IsFailureActor; action?: IsFailureAction } {
  // Operator states never carry a user action, whatever the wire said.
  if (needsOperator) return { actor: "operator", action: "none" };
  if (!PAYER_CLASSES.has(failureClass)) return {};
  return typeof stated === "string" && ACTIONS.has(stated)
    ? { actor: "payer", action: stated as IsFailureAction }
    : { actor: "payer" };
}

/**
 * The cause sentence: the deck's words for a class that proves an
 * availability state (closed by the action stated for this caller), else the
 * class's own request-shaped sentence.
 */
function causeOf(
  failureClass: AiFailureClass,
  action: IsFailureAction | undefined,
  ownKey: boolean
): string {
  const copy = COPY[failureClass];
  const refusal = resolveAiRefusal(copy.code, action, ownKey);
  const deck = refusal ? aiAvailabilityCopy(refusal) : null;
  // Every class has words one way or the other: the guard test derives the
  // split from the classification and fails on a class with neither.
  return deck ? deck.detail : (copy.message ?? "");
}

/**
 * Turn a failure — or an already-known class — into user-facing text.
 *
 * `reference` must be an id that ALREADY exists in the caller's scope (a
 * clientRequestId, a turn requestId). This module never mints one.
 *
 * `envelope` is the IS failure envelope when the caller kept it apart from
 * the error (a synthesis result carries its class and its envelope side by
 * side): it is read exactly as an envelope attached to `failure` would be, so
 * the payer action the IS stated for this caller reaches the words. `action`
 * is that action alone, for a caller that kept only it (a degraded capture's
 * `degradedDetail.action`); it wins over the envelope's.
 *
 * A provider refusal on the pod's OWN key (`envelope.ownKey`) is the owner's
 * to fix in their provider account: actor `payer`, action `none`, never an
 * operator's.
 */
export function describeAiFailure(
  failure: unknown,
  options: {
    reference?: string | null;
    envelope?: IsFailureEnvelope | null;
    action?: IsFailureAction | null;
    /** `false`: the cause alone, for a caller that says itself what comes next. */
    advice?: boolean;
  } = {}
): AiFailureDescription {
  const failureClass =
    typeof failure === "string" && failure in COPY
      ? (failure as AiFailureClass)
      : classifyAiFailure(failure);
  const copy = COPY[failureClass];
  const envelope = options.envelope ?? extractFailureEnvelope(failure);

  // TRUST the IS's `retryable` when it sent one — it sees things we cannot
  // (their finding: a 429 whose body says "insufficient balance" is NOT a
  // retryable rate limit). Only ever narrows or widens by evidence, never by
  // our guess. A retryable class the IS calls non-retryable becomes
  // non-retryable, and the copy drops its retry suggestion to match.
  const retryable =
    typeof envelope?.retryable === "boolean"
      ? envelope.retryable
      : copy.retryable;

  // `retryAfterSeconds` is real evidence: say WHEN instead of "shortly".
  const retryAfter =
    retryable && typeof envelope?.retryAfterSeconds === "number"
      ? ` Try again in about ${Math.max(1, Math.round(envelope.retryAfterSeconds))}s.`
      : "";
  const reference = options.reference
    ? ` Reference: ${options.reference}.`
    : "";
  // Advice is DERIVED from `retryable`, never baked into the cause sentence —
  // so when the IS overrides a normally-retryable class to non-retryable, the
  // words stop inviting a retry too. A request-shaped class that is not
  // retryable says so in its own sentence; the deck's words never do (they
  // describe a state, not a request), so a state class says it here.
  const advice =
    options.advice === false
      ? ""
      : retryable
        ? retryAfter || " Sending again may work."
        : copy.message === undefined
          ? " Retrying will not help."
          : copy.retryable
            ? " The AI service reports that retrying will not help."
            : "";

  // The concrete reason, when the caller vetted one. Placed BEFORE the advice
  // and reference so the sentence reads cause-then-consequence, and only for
  // classes where a caller-supplied reason is meaningful — a quota or auth
  // failure already states its own cause exactly.
  const detail = detailOf(failure);
  const because =
    detail && (failureClass === "bad_request" || failureClass === "unknown")
      ? ` Reason: ${detail}.`
      : "";

  const ownKey =
    envelope?.ownKey === true &&
    resolveAiFailureState(copy.code) === "provider_issue";
  const needsOperator = copy.needsOperator && !ownKey;
  const { actor, action } = ownKey
    ? { actor: "payer" as const, action: "none" as const }
    : actorAndAction(
        failureClass,
        needsOperator,
        options.action ?? envelope?.action
      );

  return {
    class: failureClass,
    code: copy.code,
    retryable,
    needsOperator,
    message: `${causeOf(failureClass, action, ownKey)}${because}${advice}${reference}`,
    ...(actor ? { actor } : {}),
    ...(action ? { action } : {}),
  };
}

/** Convenience for call sites that only need the sentence. */
export function aiFailureMessage(
  failure: unknown,
  options: { reference?: string | null } = {}
): string {
  return describeAiFailure(failure, options).message;
}

/**
 * A COMMITTED PARTIAL turn — the client-shaped verdict.
 *
 * The IS commits the text produced before a mid-stream provider death and ends
 * the stream NORMALLY (no `error` frame), so nothing on the terminal path can
 * tell a truncated answer from a finished one. This is that missing signal.
 *
 * FIELD NAMES ARE THE CLIENT'S, not this module's: the streaming codec
 * (`turn-decode.ts` → `resolveStreamingError` → `StreamError`) reads
 * `code` / `message` / `recoverable` / `needsOperator`. Emitting `retryable`
 * here instead would typecheck, ship, and render nothing — the same defect
 * `chat-turn-sse.ts` documents for the error frame.
 */
export interface PartialTurnFailure {
  readonly code: AiFailureCode;
  readonly message: string;
  /** Client spelling of `retryable`. Drives whether Retry may be offered. */
  readonly recoverable: boolean;
  readonly needsOperator: boolean;
}

/**
 * Translate the IS's `ProviderFailure` (its OWN code union) into the client's
 * `AiFailureCode` verdict for a truncated turn.
 *
 * The two unions are NOT the same: forwarding `insufficient_credit` raw would
 * miss every `AiFailureCode` branch the surface switches on and fall through
 * to printing `ProviderFailure.message` — raw provider text the IS documents
 * as NOT user-facing copy. `describeAiFailure` is the existing translator; this
 * only adds the one sentence that says the answer above is incomplete.
 */
export function describePartialTurnFailure(
  failure: unknown
): PartialTurnFailure {
  const described = describeAiFailure(failure);
  return {
    code: described.code,
    recoverable: described.retryable,
    needsOperator: described.needsOperator,
    message: `This answer stopped early — the AI provider dropped the response part-way through. ${described.message}`,
  };
}

/**
 * WHO ends an AI wait, from the refusal codes that caused it: THE payer or
 * service split, shared by the check gate whose AI judge could not run
 * (`judgeOutOf`, stage-gate.ts) and the run whose Synap AI turn was refused
 * (`holdRunOnAi`, run-turn-end.ts). Read through the one classification
 * (`resolveAiRefusal`), never a list here.
 *   - `payer`: every code is an availability state a payer ends (credits,
 *     plan, payment). The pod's pull of its AI availability sees it end, so
 *     the hold waits on `ai:available`.
 *   - `service`: every code is an availability state, at least one the AI
 *     service's own (budget, provider, service). The pull cannot see it end,
 *     so the hold resumes on a date.
 *   - `undefined`: no code, or one that is not an availability state (a
 *     transient fault, a code nobody classified).
 * The pod's own provider key (`ownKey`) is deliberately not read: the pull
 * cannot see the owner fix their provider account, so such a refusal waits
 * on a date like any provider state.
 */
export function aiWaitOf(
  codes: readonly (string | null | undefined)[]
): "payer" | "service" | undefined {
  const actors = codes.map((c) => resolveAiRefusal(c)?.actor ?? null);
  if (actors.length === 0 || actors.some((a) => a === null)) return undefined;
  return actors.every((a) => a === "payer") ? "payer" : "service";
}
