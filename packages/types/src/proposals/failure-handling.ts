/**
 * WHO HANDLES A FAILED REQUEST NOW — the stamp beside the failure (founder,
 * 3 Dec 2026, decisions A1, A2 and A4 of the errors design, pod document
 * 98ace188).
 *
 * An approval that threw lands as `approval_failed` with its cause on
 * `data.failure` (`errorClass`, `missingFields`, `errorId`, …). Until this
 * stamp, every such row was the PERSON's to act on: it stayed in their
 * needs-you count even when only the AI that asked could fix it. The pod now
 * decides who handles it, ONCE per failure (keyed on the failure's
 * `errorId`), and writes the answer here:
 *
 *   data.failure.handling = { owner, why, at, errorId, errorClass, returns }
 *
 * - `owner: "ai"`     — handed back to the session that filed it, whose AI
 *                       was told why and asked to revise the request. Out of
 *                       the person's needs-you count (attention `notice`).
 * - `owner: "person"` — the person acts, as before: a class only a person can
 *                       resolve, no reachable AI, or the AI already failed on
 *                       this class {@link FAILURE_RETURNS_PER_CLASS} times.
 * - `owner: "system"` — the pod tries it again on its own: a temporary failure
 *                       (decision A5) is re-applied {@link FAILURE_RETRY_ATTEMPTS}
 *                       times with backoff, with the person's own approval.
 *                       Out of the count, like `ai`. After the last try the
 *                       stamp says `person` / `retries_done` ("Try again").
 *
 * A missing connection (decision A6) is the person's, said as
 * `awaiting_connection`: once they connect that service the pod applies the
 * request by itself, with their recorded approval, no second click.
 *
 * No new status and no migration: `data` is free JSONB, and a client that
 * ignores the stamp still shows the failed row as a decision, which is what
 * it did before.
 *
 * THE LOOP COUNTER needs no state of its own. A revision that reopens a failed
 * row already records the class it failed with (`revisionHistory[].reopened
 * .failure`, `proposals-service.ts`), and the revise strips `data.failure`
 * itself. So "how many times was this handed back for class X" is counted from
 * the history ({@link failureReturnsOf}), and survives every revise.
 *
 * Pure and dependency-free but for the failure-class leaf: Node, Electron and
 * React Native load it (the attention leaf reads it).
 */

import type { FailureErrorClass } from "../failures/index.js";
import { TERMINAL_SESSION_STATUSES } from "../focus-sessions/statuses.js";

/** Where the stamp lives: `data.failure[FAILURE_HANDLING_KEY]`. */
export const FAILURE_HANDLING_KEY = "handling" as const;

/**
 * The failure classes the AI that filed the request can fix by revising it
 * (decision A2): something it supplied was missing or invalid, named a kind
 * the space lacks, met a target that changed, or was refused by the provider
 * as sent. Every other class needs the person (a connection, a permission),
 * the pod (a temporary error), or nobody.
 */
export const AI_FIXABLE_FAILURE_CLASSES = [
  "missing_field",
  "validation",
  "kind_missing",
  "conflict",
  "provider",
] as const satisfies readonly FailureErrorClass[];
export type AiFixableFailureClass = (typeof AI_FIXABLE_FAILURE_CLASSES)[number];

export function isAiFixableFailureClass(
  value: unknown
): value is AiFixableFailureClass {
  return (
    typeof value === "string" &&
    (AI_FIXABLE_FAILURE_CLASSES as readonly string[]).includes(value)
  );
}

/**
 * The failure classes the pod clears by trying again on its own (decision
 * A5): a temporary problem (a provider timeout, a rate limit, a 5xx). Never
 * for a send whose outcome is unknown (its at-most-once claim is kept): that
 * one is never resent.
 */
export const SYSTEM_RETRYABLE_FAILURE_CLASSES = [
  "transient",
  // A 429: the provider asked to wait (a `transient` before 18 Dec 2026).
  "rate_limited",
] as const satisfies readonly FailureErrorClass[];

/** How many times the pod tries a temporary failure again, after the first. */
export const FAILURE_RETRY_ATTEMPTS = 3;

/**
 * When each retry runs, after the failure before it: 1 minute, 10 minutes,
 * 1 hour (about an hour in all, decision A5).
 */
export const FAILURE_RETRY_DELAYS_MS = [60_000, 600_000, 3_600_000] as const;

/**
 * The failure classes a connection clears (decision A6): the account it
 * uses is not connected, or its credentials were refused. Once the person
 * connects that service the request applies by itself. (`not_connected` is
 * the RECIPIENT not being a connection on the network: connecting an account
 * does not clear it.)
 */
export const CONNECTION_FIXED_FAILURE_CLASSES = [
  "auth",
  "no_connection",
] as const satisfies readonly FailureErrorClass[];

export function isConnectionFixedFailureClass(value: unknown): boolean {
  return (
    typeof value === "string" &&
    (CONNECTION_FIXED_FAILURE_CLASSES as readonly string[]).includes(value)
  );
}

/**
 * The loop cap (decision A4): a request is handed back at most this many
 * times for one class. The next failure of that class goes to the person.
 */
export const FAILURE_RETURNS_PER_CLASS = 2;
/** …and at most this many times in all, whatever the classes. */
export const FAILURE_RETURNS_TOTAL = 3;

export const FAILURE_HANDLING_OWNERS = ["ai", "system", "person"] as const;
export type FailureHandlingOwner = (typeof FAILURE_HANDLING_OWNERS)[number];

/**
 * Why the owner is who it is:
 *   returned      — handed back to the AI that filed it
 *   not_fixable   — a class the AI cannot fix by revising
 *   no_session    — filed outside a session, or by no AI
 *   unreachable   — its session is not active, or no AI works it
 *   loop_cap      — handed back too often already
 *   retrying      — a temporary failure the pod tries again on its own
 *   retries_done  — the pod tried {@link FAILURE_RETRY_ATTEMPTS} times; the
 *                   person may try it again
 *   awaiting_connection — the account it uses is not connected; it applies by
 *                   itself once the person connects it
 */
export const FAILURE_HANDLING_WHYS = [
  "returned",
  "not_fixable",
  "no_session",
  "unreachable",
  "loop_cap",
  "retrying",
  "retries_done",
  "awaiting_connection",
] as const;
export type FailureHandlingWhy = (typeof FAILURE_HANDLING_WHYS)[number];

/** The stamp, as stored. */
export interface FailureHandling {
  owner: FailureHandlingOwner;
  why: FailureHandlingWhy;
  /** ISO time the pod decided it. */
  at: string;
  /** The failure this answers (`data.failure.errorId`); null when it had none. */
  errorId: string | null;
  /** The class it answered for. */
  errorClass: string | null;
  /** Hand-backs so far, this one included, per class. */
  returns: Record<string, number>;
  /** `retrying`: which retry comes next (1-based), of {@link maxAttempts}. */
  attempt?: number;
  maxAttempts?: number;
  /** `retrying`: when it runs (ISO). */
  nextAt?: string;
  /** `awaiting_connection`: the service to connect (`data.failure.providerRef`). */
  provider?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Read the stamp off a proposal's `data`. Anything malformed reads `null`
 * (not handled): a half-written stamp never takes a request out of the
 * person's count.
 */
export function readFailureHandling(data: unknown): FailureHandling | null {
  if (!isRecord(data)) return null;
  const failure = data.failure;
  if (!isRecord(failure)) return null;
  const raw = failure[FAILURE_HANDLING_KEY];
  if (!isRecord(raw)) return null;
  const owner = raw.owner;
  const why = raw.why;
  if (
    typeof owner !== "string" ||
    !(FAILURE_HANDLING_OWNERS as readonly string[]).includes(owner) ||
    typeof why !== "string" ||
    !(FAILURE_HANDLING_WHYS as readonly string[]).includes(why) ||
    typeof raw.at !== "string"
  ) {
    return null;
  }
  const returns: Record<string, number> = {};
  if (isRecord(raw.returns)) {
    for (const [cls, n] of Object.entries(raw.returns)) {
      if (typeof n === "number" && Number.isFinite(n) && n >= 0) {
        returns[cls] = Math.floor(n);
      }
    }
  }
  const count = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v >= 0
      ? Math.floor(v)
      : undefined;
  const attempt = count(raw.attempt);
  const maxAttempts = count(raw.maxAttempts);
  return {
    owner: owner as FailureHandlingOwner,
    why: why as FailureHandlingWhy,
    at: raw.at,
    errorId: typeof raw.errorId === "string" ? raw.errorId : null,
    errorClass: typeof raw.errorClass === "string" ? raw.errorClass : null,
    returns,
    ...(attempt !== undefined ? { attempt } : {}),
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
    ...(typeof raw.nextAt === "string" ? { nextAt: raw.nextAt } : {}),
    ...(typeof raw.provider === "string" && raw.provider
      ? { provider: raw.provider }
      : {}),
  };
}

/**
 * Is a failed request out of the person's hands right now? True only for an
 * `approval_failed` row whose stamp names the AI or the pod. Everything else,
 * an unstamped failure included, is the person's, as before.
 */
export function isFailureHeldOffPerson(
  input: {
    status: string | null | undefined;
    data?: unknown;
    /** The status of the session the request is filed in, when read. */
    sessionStatus?: string | null;
  },
  now: number = Date.now()
): boolean {
  if ((input.status ?? "").trim().toLowerCase() !== "approval_failed") {
    return false;
  }
  const handling = readFailureHandling(input.data);
  if (!handling) return false;
  const owner = effectiveFailureOwner(handling, now, input.sessionStatus);
  return owner === "ai" || owner === "system";
}

/**
 * Is there no AI left working in this session? It ended (closed, cancelled,
 * failed: `TERMINAL_SESSION_STATUSES`, the one definition). A `stale` session
 * can resume, so it is not ended: the row would flip back and forth. A status
 * never read (`null`/`undefined`) is NOT ended: a session nobody let us see
 * keeps the hand-back, as everywhere.
 */
export function sessionHoldsNoAi(status: string | null | undefined): boolean {
  return (
    status != null &&
    (TERMINAL_SESSION_STATUSES as readonly string[]).includes(status)
  );
}

/**
 * A retry that should have run this long ago and left no trace (its job was
 * lost: a queue wiped, a pod restored from a backup) no longer holds the
 * request off the person: it reads as theirs again, with Try again.
 */
export const FAILURE_RETRY_OVERDUE_MS = 6 * 3_600_000;

/**
 * Who holds it now: the stamp's owner, unless its retry is long overdue, or
 * it was handed back to an AI whose session has since ended (founder, 21 Dec
 * 2026, decision D6): then it is the person's, with no data written. Pass the
 * filing session's status (`sessionStatus`); absent, the stamp is read as is.
 */
export function effectiveFailureOwner(
  handling: Pick<FailureHandling, "owner" | "nextAt">,
  now: number = Date.now(),
  sessionStatus?: string | null
): FailureHandlingOwner {
  if (handling.owner === "ai" && sessionHoldsNoAi(sessionStatus)) {
    return "person";
  }
  if (handling.owner !== "system" || !handling.nextAt) return handling.owner;
  const due = Date.parse(handling.nextAt);
  return Number.isFinite(due) && now - due > FAILURE_RETRY_OVERDUE_MS
    ? "person"
    : "system";
}

/**
 * How many times this request was already handed back, per class: one per
 * revision that reopened it from a failure of that class
 * (`revisionHistory[].reopened.failure`, written by the revise door).
 */
export function failureReturnsOf(
  revisionHistory: unknown
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!Array.isArray(revisionHistory)) return out;
  for (const entry of revisionHistory) {
    if (!isRecord(entry) || !isRecord(entry.reopened)) continue;
    const cls = entry.reopened.failure;
    if (typeof cls !== "string" || !cls) continue;
    out[cls] = (out[cls] ?? 0) + 1;
  }
  return out;
}

export interface FailureHandlingFacts {
  errorClass: string | null | undefined;
  /** Hand-backs before this failure ({@link failureReturnsOf}). */
  priorReturns: Record<string, number>;
  /** The request names the session and the AI that filed it. */
  filedInSession: boolean;
  /**
   * Retries the pod already made of this approval (decision A5). Absent =
   * the pod does not retry this request (a send whose outcome is unknown).
   */
  retriesDone?: number;
  /** The service the failure names (`data.failure.providerRef`). */
  providerRef?: string | null;
}

/**
 * THE rule, before anyone is reached: who should handle this failure. The
 * caller then tries to reach the AI (or schedules the retry); when it
 * cannot, the answer becomes `person`.
 */
export function decideFailureHandling(facts: FailureHandlingFacts): {
  owner: FailureHandlingOwner;
  why: FailureHandlingWhy;
} {
  if (
    (SYSTEM_RETRYABLE_FAILURE_CLASSES as readonly string[]).includes(
      facts.errorClass ?? ""
    ) &&
    facts.retriesDone !== undefined
  ) {
    return facts.retriesDone < FAILURE_RETRY_ATTEMPTS
      ? { owner: "system", why: "retrying" }
      : { owner: "person", why: "retries_done" };
  }
  if (
    isConnectionFixedFailureClass(facts.errorClass) &&
    typeof facts.providerRef === "string" &&
    facts.providerRef.trim()
  ) {
    return { owner: "person", why: "awaiting_connection" };
  }
  if (!isAiFixableFailureClass(facts.errorClass)) {
    return { owner: "person", why: "not_fixable" };
  }
  if (!facts.filedInSession) return { owner: "person", why: "no_session" };
  const ofClass = facts.priorReturns[facts.errorClass] ?? 0;
  const total = Object.values(facts.priorReturns).reduce((a, n) => a + n, 0);
  if (ofClass >= FAILURE_RETURNS_PER_CLASS || total >= FAILURE_RETURNS_TOTAL) {
    return { owner: "person", why: "loop_cap" };
  }
  return { owner: "ai", why: "returned" };
}

/**
 * The stamp to write. `returns` counts this hand-back when the AI holds it,
 * so the stored counter says how many times it went back, this one included.
 */
export function failureHandlingStamp(p: {
  owner: FailureHandlingOwner;
  why: FailureHandlingWhy;
  at: Date | string;
  errorId: string | null | undefined;
  errorClass: string | null | undefined;
  priorReturns: Record<string, number>;
  /** `retrying`: the retry that comes next (1-based) and when it runs. */
  attempt?: number;
  nextAt?: Date | string;
  /** `awaiting_connection`: the service to connect. */
  provider?: string | null;
}): FailureHandling {
  const returns = { ...p.priorReturns };
  if (p.owner === "ai" && p.errorClass) {
    returns[p.errorClass] = (returns[p.errorClass] ?? 0) + 1;
  }
  const iso = (v: Date | string) =>
    typeof v === "string" ? v : v.toISOString();
  return {
    owner: p.owner,
    why: p.why,
    at: iso(p.at),
    errorId: p.errorId ?? null,
    errorClass: p.errorClass ?? null,
    returns,
    ...(p.attempt !== undefined
      ? { attempt: p.attempt, maxAttempts: FAILURE_RETRY_ATTEMPTS }
      : {}),
    ...(p.nextAt !== undefined ? { nextAt: iso(p.nextAt) } : {}),
    ...(p.provider ? { provider: p.provider } : {}),
  };
}

/**
 * The delay before retry `attempt` (1-based) of a temporary failure.
 */
export function failureRetryDelayMs(attempt: number): number {
  const i = Math.min(
    Math.max(attempt, 1) - 1,
    FAILURE_RETRY_DELAYS_MS.length - 1
  );
  return FAILURE_RETRY_DELAYS_MS[i]!;
}
