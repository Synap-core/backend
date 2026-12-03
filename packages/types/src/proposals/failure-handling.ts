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
 * - `owner: "system"` — reserved for the pod retrying a temporary failure on
 *                       its own (decision A5, a later slice). Never written
 *                       yet; read as out of the count, like `ai`.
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
 */
export const FAILURE_HANDLING_WHYS = [
  "returned",
  "not_fixable",
  "no_session",
  "unreachable",
  "loop_cap",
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
  return {
    owner: owner as FailureHandlingOwner,
    why: why as FailureHandlingWhy,
    at: raw.at,
    errorId: typeof raw.errorId === "string" ? raw.errorId : null,
    errorClass: typeof raw.errorClass === "string" ? raw.errorClass : null,
    returns,
  };
}

/**
 * Is a failed request out of the person's hands right now? True only for an
 * `approval_failed` row whose stamp names the AI or the pod. Everything else,
 * an unstamped failure included, is the person's, as before.
 */
export function isFailureHeldOffPerson(input: {
  status: string | null | undefined;
  data?: unknown;
}): boolean {
  if ((input.status ?? "").trim().toLowerCase() !== "approval_failed") {
    return false;
  }
  const owner = readFailureHandling(input.data)?.owner;
  return owner === "ai" || owner === "system";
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
}

/**
 * THE rule, before anyone is reached: who should handle this failure. The
 * caller then tries to reach the AI; when it cannot, the answer becomes
 * `person` / `unreachable`.
 */
export function decideFailureHandling(facts: FailureHandlingFacts): {
  owner: "ai" | "person";
  why: FailureHandlingWhy;
} {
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
}): FailureHandling {
  const returns = { ...p.priorReturns };
  if (p.owner === "ai" && p.errorClass) {
    returns[p.errorClass] = (returns[p.errorClass] ?? 0) + 1;
  }
  return {
    owner: p.owner,
    why: p.why,
    at: typeof p.at === "string" ? p.at : p.at.toISOString(),
    errorId: p.errorId ?? null,
    errorClass: p.errorClass ?? null,
    returns,
  };
}
