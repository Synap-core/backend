/**
 * THE QUESTION'S OWN LIFE, as slot fields (plan b4e8769a §11.4, W4 "Fewer,
 * clearer questions"; decision a93a7086): how a question is found again, how
 * it closes without the person, when it lapses and what happens then, and the
 * two receipts of a question that closed without an answer.
 *
 *   `subjectKey`   — WHAT it is about, as a key, so the same question asked in
 *                    another session is found (O6: optional for an agent,
 *                    derived when missing, required for a system producer).
 *   `resolvesWhen` — the event that answers it without the person: the hold
 *                    `until` grammar (`../lifecycle/hold.ts`), plus `date:`.
 *   `lapsesAt`     — when it stops being owed (14 days by default).
 *   `onLapse`      — its stated default on expiry (P12): take the recommended
 *                    answer, or drop the question.
 *   `resolvedBy`   — RECEIPT: the event that closed it.
 *   `mergedInto`   — RECEIPT: the open question it was folded into.
 *
 * Shape only. The wire re-parses STORED slots on every wholesale patch, so
 * nothing here reads the clock: a `date:` or a `lapsesAt` that has since passed
 * must still parse. The write-time checks (in the future, not too far, a wait
 * on your own session) belong to the door (`askEnvelopeProblems`,
 * `./envelope.ts`).
 *
 * `./index.ts` re-exports it, so nothing from there is read at LOAD time:
 * `isAskInstant` is called at parse time only.
 */
import { z } from "zod";
import {
  holdProblem,
  parseHoldDevRef,
  parseHoldMovesRef,
  parseHoldWaitRef,
  type HoldDevRef,
  type HoldWaitRef,
} from "../lifecycle/hold.js";
import type { TransitionSubjectType } from "../lifecycle/index.js";
import { isAskInstant } from "./index.js";

// ─── Subject key ────────────────────────────────────────────────────────────

/** Bound on a subject key, in characters. */
export const ASK_SUBJECT_KEY_MAX_CHARS = 200;

/**
 * `<namespace>:<what>`, no spaces: `pr:synap-core/backend#1694`,
 * `param:design-a-user-flow/persona`, `deploy-target:eu`. The namespace makes
 * two agents' keys comparable; prose is not a key. The namespace compares
 * case-insensitively, the rest as written ({@link normalizeAskSubjectKey}):
 * a branch, a path or a secret name can differ by case alone.
 */
const SUBJECT_KEY_RE = /^[a-z][a-z0-9_-]{0,39}:\S+$/i;

/** True for a well-formed subject key. */
export function isAskSubjectKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= ASK_SUBJECT_KEY_MAX_CHARS &&
    SUBJECT_KEY_RE.test(value)
  );
}

/** The ONE spelling two subject keys are compared in: the namespace lower-cased. */
export function normalizeAskSubjectKey(key: string): string {
  const k = key.trim();
  const i = k.indexOf(":");
  return i < 0 ? k : `${k.slice(0, i).toLowerCase()}${k.slice(i)}`;
}

export const AskSubjectKeySchema = z
  .string()
  .trim()
  .max(ASK_SUBJECT_KEY_MAX_CHARS)
  .refine(isAskSubjectKey, {
    message:
      "subjectKey must be '<namespace>:<what>' with no spaces, e.g. 'pr:synap-core/backend#1694' or 'deploy-target:eu'",
  });

// ─── resolvesWhen ───────────────────────────────────────────────────────────

/** The extra `moves` form a question may close on: a calendar moment. */
export const RESOLVES_WHEN_DATE_PREFIX = "date:";

/** Bound on `resolvesWhen.moves` (a slot wait names a slot of up to 500). */
export const RESOLVES_WHEN_MOVES_MAX_CHARS = 600;

/**
 * The event that answers a question without the person: EXACTLY a hold's
 * `until.moves` + `until.to` (`HoldUntil`, `../lifecycle/hold.ts`), plus one
 * form a hold spells as `until.date`: `date:<ISO>`.
 */
export interface AskResolvesWhen {
  moves: string;
  to?: string;
}

/** What a `resolvesWhen` names, parsed. */
export type ResolvesWhenTarget =
  | { kind: "date"; at: string }
  | { kind: "dev"; ref: HoldDevRef; to: string | null }
  | { kind: "wait"; ref: HoldWaitRef }
  | {
      kind: "subject";
      subjectType: TransitionSubjectType;
      subjectId: string;
      to: string | null;
    };

const DATE_ONLY_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

/**
 * Does `YYYY-MM-DD…` start with a day the calendar has? `Date.parse` rolls an
 * impossible day over (`2026-02-30` reads as 2 March), so the parts are
 * round-tripped instead.
 */
function startsWithRealDay(value: string): boolean {
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  const at = new Date(Date.UTC(y!, m! - 1, d!));
  return (
    at.getUTCFullYear() === y &&
    at.getUTCMonth() === m! - 1 &&
    at.getUTCDate() === d
  );
}

/**
 * `date:` takes a calendar day or an instant WITH its offset (as `answerBy`),
 * on a day the calendar has. (`isAskInstant` itself stays lenient: stored
 * `answerBy` values are re-parsed on every wholesale patch.)
 */
function isResolvesWhenDate(value: string): boolean {
  if (DATE_ONLY_RE.test(value)) return startsWithRealDay(value);
  return isAskInstant(value) && startsWithRealDay(value);
}

/**
 * What is wrong with a `resolvesWhen`'s SHAPE, or null. The non-date forms are
 * judged by the hold's own rule (`holdProblem`, shape only), so the two
 * grammars can never drift; its words name `hold.until`, and are re-said here
 * for `resolvesWhen`.
 */
export function resolvesWhenProblem(rw: AskResolvesWhen): string | null {
  const moves = rw.moves.trim();
  if (moves.startsWith(RESOLVES_WHEN_DATE_PREFIX)) {
    if (rw.to != null)
      return 'resolvesWhen.to does not apply to "date:": remove it.';
    return isResolvesWhenDate(moves.slice(RESOLVES_WHEN_DATE_PREFIX.length))
      ? null
      : "resolvesWhen 'date:' must be followed by an ISO day (2026-12-15) or an instant with its offset (2026-12-15T17:00:00Z).";
  }
  const problem = holdProblem(
    { on: "thing", until: { moves, ...(rw.to != null ? { to: rw.to } : {}) } },
    new Date(0),
    { shapeOnly: true }
  );
  return problem
    ? `${problem.replace(/hold\.until\./g, "resolvesWhen.")} Or 'date:<ISO>'.`
    : null;
}

/** A `resolvesWhen`, parsed into what it names; null when its shape is wrong. */
export function parseResolvesWhen(
  rw: AskResolvesWhen | null | undefined
): ResolvesWhenTarget | null {
  if (!rw || typeof rw.moves !== "string" || resolvesWhenProblem(rw))
    return null;
  const moves = rw.moves.trim();
  const to = rw.to ?? null;
  if (moves.startsWith(RESOLVES_WHEN_DATE_PREFIX))
    return { kind: "date", at: moves.slice(RESOLVES_WHEN_DATE_PREFIX.length) };
  const dev = parseHoldDevRef(moves);
  if (dev) return { kind: "dev", ref: dev, to };
  const wait = parseHoldWaitRef(moves);
  if (wait) return { kind: "wait", ref: wait };
  const subject = parseHoldMovesRef(moves);
  return subject ? { kind: "subject", ...subject, to } : null;
}

export const AskResolvesWhenSchema = z
  .object({
    moves: z.string().trim().min(1).max(RESOLVES_WHEN_MOVES_MAX_CHARS),
    to: z.string().trim().min(1).max(80).optional(),
  })
  .strict()
  .superRefine((rw, ctx) => {
    const problem = resolvesWhenProblem(rw);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

// ─── Lapse ──────────────────────────────────────────────────────────────────

/**
 * What a question does when it lapses — the default it STATES (P12):
 *   `recommended` — the agent takes the recommended answer;
 *   `drop`        — the question is dropped and goes back to the agent.
 */
export const ASK_ON_LAPSE = ["recommended", "drop"] as const;
export type AskOnLapse = (typeof ASK_ON_LAPSE)[number];

export const AskLapsesAtSchema = z
  .string()
  .max(40)
  // A lambda, not the bare reference: read at parse time, never at load
  // (this leaf and `./index.ts` import each other).
  .refine((v) => isAskInstant(v), {
    message:
      "lapsesAt must be an ISO-8601 instant with its offset, e.g. 2026-12-22T17:00:00Z",
  });

export const AskOnLapseSchema = z.enum(ASK_ON_LAPSE);

// ─── The two receipts ───────────────────────────────────────────────────────

/** RECEIPT: the event that closed the question (`retiredReason: 'resolved'`). */
export const AskResolvedBySchema = z
  .object({
    /** The `resolvesWhen.moves` that fired, in its stored spelling. */
    ref: z.string().min(1).max(RESOLVES_WHEN_MOVES_MAX_CHARS),
    /** The event (or transition) that carried it. */
    eventId: z.string().min(1).max(200),
    /** ISO — when it closed. */
    at: z.string().min(1).max(40),
  })
  .strict();
export type AskResolvedBy = z.infer<typeof AskResolvedBySchema>;

/** RECEIPT: the open question this one was folded into (`retiredReason: 'merged'`). */
export const AskMergedIntoSchema = z
  .object({
    // A bounded string, not `.uuid()`: a server-written receipt that zod 4's
    // strict variant check refused would make every later wholesale patch of
    // the session fail its re-parse of the stored slot.
    sessionId: z.string().min(1).max(64),
    /** The slot key of the question it joined. */
    key: z.string().min(1).max(64),
  })
  .strict();
export type AskMergedInto = z.infer<typeof AskMergedIntoSchema>;
