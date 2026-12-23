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
 *   `onLapse`      — what it states for its expiry. NOT HONOURED as an answer:
 *                    a lapsed question ALWAYS goes back to the asker,
 *                    unanswered (`effectiveOnLapse`, plan A6); `recommended`
 *                    still parses (stored slots) and is refused at filing.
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
import { untilProblem } from "../lifecycle/hold.js";
import { isAskInstant, type Ask } from "./index.js";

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
/**
 * The subject key's format, as a pattern string (no flags), so a JSON Schema
 * (the MCP tools) states exactly what the wire accepts.
 */
export const ASK_SUBJECT_KEY_PATTERN = "^[A-Za-z][A-Za-z0-9_-]{0,39}:\\S+$";
const SUBJECT_KEY_RE = new RegExp(ASK_SUBJECT_KEY_PATTERN);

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

/**
 * THE CAUSE of an ask, as `cause:<kind>:<ref>`, or null: two asks with the
 * same cause are one thing for the person to do, whichever session asked
 * (plan aad5dabc S4). Only where doing it once is a fact every asker can use:
 *   - `provide` a connection: `cause:connection:<service>`;
 *   - `act` naming its `subjectKey`: `cause:act:<subject key>`.
 * Never a confirm, choose or form (the same words can mean two things in two
 * sessions), a secret (its answer lets ONE agent read it) or a file (it has no
 * name). Pure.
 */
export function askCauseKeyOf(
  slot: { ask?: unknown; subjectKey?: unknown } | null | undefined
): string | null {
  const ask = slot?.ask as Ask | null | undefined;
  if (ask?.mode === "provide" && ask.provide.kind === "connection") {
    const service = ask.provide.service.trim().toLowerCase();
    return service ? `cause:connection:${service}` : null;
  }
  if (ask?.mode === "act" && isAskSubjectKey(slot?.subjectKey)) {
    return `cause:act:${normalizeAskSubjectKey(slot.subjectKey)}`;
  }
  return null;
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

/** Bound on `resolvesWhen.moves` (a slot wait names a slot of up to 500). */
export const RESOLVES_WHEN_MOVES_MAX_CHARS = 600;

/**
 * The event that answers a question without the person: EXACTLY a hold's
 * `until.moves` + `until.to` (`HoldUntil`, `../lifecycle/hold.ts`), plus
 * `date:<ISO>` (a hold spells it `until.date`) and `template:<workspace id>`
 * (that space is current with its template; no hold takes it).
 */
export interface AskResolvesWhen {
  moves: string;
  to?: string;
}

/**
 * What a `resolvesWhen` names is read by THE one parser, `parseWaitUntil`
 * (`@synap-core/types/waits`: a `UntilTarget`), and judged by THE one rule,
 * `untilProblem` (`../lifecycle/hold.ts`) with `dateRef: true`: no grammar of
 * its own lives here (tripwire `wait-until-one-grammar`).
 */

export const AskResolvesWhenSchema = z
  .object({
    moves: z.string().trim().min(1).max(RESOLVES_WHEN_MOVES_MAX_CHARS),
    to: z.string().trim().min(1).max(80).optional(),
  })
  .strict()
  .superRefine((rw, ctx) => {
    // Shape only: stored slots are re-parsed on every wholesale patch, so a
    // `date:` that has since passed must still parse (no `now` here).
    const problem = untilProblem(
      { ...rw, moves: rw.moves.trim() },
      { field: "resolvesWhen", dateRef: true, templateRef: true }
    );
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

// ─── Lapse ──────────────────────────────────────────────────────────────────

/**
 * What a question STATES for its lapse. Only `drop` is what happens: the
 * question goes back to the agent, unanswered. `recommended` (take the
 * recommended answer) is NOT honoured, never will be by default: it still
 * parses so a stored slot keeps parsing, and the filing check refuses it
 * (`effectiveOnLapse`, `AskEnvelopeSchema`, #1889 review i).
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
    /**
     * The event (or transition) that carried it: the fact itself (the
     * proposal's decision, the thing's move, the PR's merge), never the
     * question's own move. Null when no recorded fact names an id (a state
     * read with no transition on file, a date).
     */
    eventId: z.string().min(1).max(200).nullable(),
    /**
     * ISO — when what it waited on HAPPENED (the decision's, the move's, the
     * fact's own time), which the line says ("was approved at 14:02"). When
     * the question closed is the slot's `retiredAt`.
     */
    at: z.string().min(1).max(40),
    /**
     * The Wait that closed it (`waits.id`): its durable `wait.fired` row and
     * the cause chain (the slot's owed → retired move carries `by: "wait"`)
     * answer "why did this close?".
     */
    waitId: z.string().min(1).max(64).optional(),
    /**
     * Where the awaited thing landed, in one word (`approved`, `merged`,
     * `done`, `answered`…): what the line about it says. Absent for a date.
     */
    to: z.string().min(1).max(80).optional(),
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
