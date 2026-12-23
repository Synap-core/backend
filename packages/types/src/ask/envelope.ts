/**
 * THE QUESTION ENVELOPE (plan b4e8769a §11.4, W4 "Fewer, clearer questions";
 * decisions a93a7086 and 7ee679af): the human-owned slot plus its `ask`, as
 * the ONE input of the future question door `fileAsk` (A3), and what that
 * door answers.
 *
 * Types only. Nothing calls `fileAsk` yet, and no door reads this module: the
 * slot fields it adds ride the slot wire (`expectedOutputWireSchema`, api) so
 * a stored slot round-trips them, and every one is SERVER-STAMPED there until
 * the door writes them from a checked envelope.
 *
 * DERIVED, never a twin: the slot half is `.pick()`ed from the slot's own wire
 * fields ({@link AskSlotWireFieldsSchema}, which the api wire spreads) and
 * `.extend()`ed with the ONE ask schema (`AskSchema`). What the envelope
 * insists on (a `why`, an `unblocks`, one recommended answer, what the agent
 * looked at, no template line) is checked on top, all in one pass, and each
 * names its refusal code ({@link FILE_ASK_REFUSAL_CODES}).
 *
 * NOT re-exported from `./index.ts` on purpose: this module builds schemas
 * from `AskSchema` when it loads, so `./index.ts` importing it back would read
 * `AskSchema` before it exists. Import it from `@synap-core/types/ask/envelope`.
 */
import { z } from "zod";
import type { Hold } from "../lifecycle/hold.js";
import {
  ASK_ANSWER_BY_PAST_MESSAGE,
  ASK_LIMITS,
  AskSchema,
  isAskAnswerByPast,
  type Ask,
} from "./index.js";
import { isAskTemplateText } from "./card.js";
import {
  AskLapsesAtSchema,
  AskMergedIntoSchema,
  AskOnLapseSchema,
  AskResolvedBySchema,
  AskResolvesWhenSchema,
  AskSubjectKeySchema,
  type AskOnLapse,
} from "./slot-fields.js";
import { UNTIL_DATE_PREFIX, parseUntilDate } from "../lifecycle/hold.js";
import { parseWaitUntil, waitDayStart } from "../waits/until.js";
import { isUuid } from "../property-render/structured-value.js";

// ─── The numbers ────────────────────────────────────────────────────────────

/**
 * A question lapses this many days after it is filed (plan §11.4), and an
 * asker's own `lapsesAt` may shorten that, never lengthen it.
 */
export const ASK_LAPSE_DAYS = 14;

// ─── The slot's own wire fields ─────────────────────────────────────────────

const targetKeySchema = z.string().trim().min(1).max(80);

/**
 * `unblocksTarget` (`SlotUnblocksTarget`, `@synap/playbooks`): exactly ONE key
 * of the same session, an output or a criterion. Whether that key exists is
 * read when the answer re-checks it, never at the parse: an output can be
 * declared after the ask.
 */
export const AskUnblocksTargetSchema = z.union([
  z.object({ output: targetKeySchema }).strict(),
  z.object({ criterion: targetKeySchema }).strict(),
]);

/**
 * The QUESTION's fields of a slot, as the slot wire parses them (api
 * `expectedOutputWireSchema` spreads this shape). All optional: the wire
 * parses wholesale patches and stored slots that predate each field.
 *   `why`, `unblocks`, `unblocksTarget` — the asker's declaration (decision E);
 *   `subjectKey` … `onLapse`             — the question's life (`./slot-fields.ts`);
 *   `resolvedBy`, `mergedInto`           — receipts, never an asker's.
 */
export const AskSlotWireFieldsSchema = z.object({
  why: z.string().max(ASK_LIMITS.whyMaxChars).optional(),
  unblocks: z
    .string()
    .trim()
    .min(1)
    .max(ASK_LIMITS.unblocksMaxChars)
    .optional(),
  unblocksTarget: AskUnblocksTargetSchema.optional(),
  subjectKey: AskSubjectKeySchema.optional(),
  resolvesWhen: AskResolvesWhenSchema.optional(),
  lapsesAt: AskLapsesAtSchema.optional(),
  onLapse: AskOnLapseSchema.optional(),
  resolvedBy: AskResolvedBySchema.optional(),
  mergedInto: AskMergedIntoSchema.optional(),
  /** RECEIPT: filed parked (A4 check 3), never an asker's. */
  parkedAt: z.string().min(1).max(40).optional(),
  /** RECEIPT: folded under the asker's head question (A5), never an asker's. */
  foldedInto: z
    .object({ key: z.string().min(1).max(80), at: z.string().min(1).max(40) })
    .strict()
    .optional(),
});

// ─── Refusals ───────────────────────────────────────────────────────────────

/**
 * Why the door refuses a question (plan b4e8769a part 4). `resolves_when_not_yours`
 * needs the database (a wait on a session the asker does not own) and is
 * decided by the door, never by this module. `envelope_invalid` is the
 * fallback for any other shape fault (an ask the ask schema refuses, a
 * malformed or past `lapsesAt`, a past `answerBy`): the door always says a code.
 */
export const FILE_ASK_REFUSAL_CODES = [
  "why_required",
  "template_why",
  "unblocks_required",
  "recommended_required",
  "looked_at_required",
  "stakes_required",
  "subject_key_invalid",
  "resolves_when_invalid",
  "resolves_when_not_yours",
  "lapse_too_long",
  "no_mode",
  "envelope_invalid",
] as const;
export type FileAskRefusalCode = (typeof FILE_ASK_REFUSAL_CODES)[number];

/** What the asker does about each refusal, in one line (MCP text: English, never translated). */
export const FILE_ASK_REFUSAL_FIX: Readonly<
  Record<FileAskRefusalCode, string>
> = {
  why_required:
    "Add `why`: one line, in your own words, saying why only the person can answer this.",
  template_why:
    "Rewrite `why` in your own words: a template line says nothing about this question.",
  unblocks_required:
    "Add `unblocks`: the next step, session or PR that moves when the person answers. A template line does not count.",
  recommended_required:
    "Recommend ONE answer (confirm: `yes` or `no` with recommended: true; choose: one option with recommended: true). It is shown as your recommendation only: a question nobody answers comes back to you unanswered, it never takes that answer.",
  looked_at_required:
    "Add `ask.lookedAt`: up to 8 {kind, id} you read before asking.",
  stakes_required:
    "Add `ask.stakes`: 'routine' (input you need) or 'commitment' (deploy, spend, publish, delete, anything irreversible).",
  subject_key_invalid:
    "Give `subjectKey` as '<namespace>:<what>' with no spaces (e.g. 'pr:synap-core/backend#1694'), or leave it out.",
  resolves_when_invalid: `Give \`resolvesWhen\` as {moves, to?}: the hold \`until\` forms ('pr:<owner/name>#<n>', 'entity:<id>', 'answer:<session id>/<slot>'…), 'template:<space id>' or '${UNTIL_DATE_PREFIX}<ISO>' in the future.`,
  resolves_when_not_yours:
    "`resolvesWhen` may wait on an answer or a proposal of YOUR own sessions, or on a space the person belongs to.",
  lapse_too_long: `Give \`lapsesAt\` at most ${ASK_LAPSE_DAYS} days ahead, or leave it out (${ASK_LAPSE_DAYS} days).`,
  no_mode: "Add `ask` with a `mode`: confirm | choose | form | act | provide.",
  envelope_invalid:
    'Fix the field the message names. Shapes and examples: synap_load_skill("system/synap/asks").',
};

/** One refusal, as the door says it. */
export interface FileAskRefusal {
  code: FileAskRefusalCode;
  message: string;
  fix: string;
}

// ─── The recommended answer ─────────────────────────────────────────────────

/**
 * Must this ask recommend an answer? A confirm and a choose: yes, they have
 * ONE answer to recommend. A form, an act and a provide: no (O7: a secret or
 * a file is never "proposed"; an act's answer is doing it).
 */
export function askNeedsRecommendation(ask: Ask): boolean {
  return ask.mode === "confirm" || ask.mode === "choose";
}

/** Does this ask recommend ONE answer? */
export function askHasRecommendation(ask: Ask): boolean {
  if (ask.mode === "confirm")
    return Boolean(ask.yes?.recommended || ask.no?.recommended);
  if (ask.mode === "choose")
    return ask.options.some((o) => o.recommended === true);
  return false;
}

/**
 * What a question does when it lapses: ALWAYS `drop`, whatever it states. A
 * lapsed question goes back to the asker, unanswered (its Wait's `onLapse`,
 * `close_ask` `lapsed`, `@synap/database` `ask-waits.ts`, plan A6); it never
 * takes the recommended answer, routine or commitment. `onLapse:
 * 'recommended'` still PARSES (a stored slot keeps parsing) and is refused
 * at filing ({@link AskEnvelopeSchema}); nothing honours it (#1889 review i).
 */
export function effectiveOnLapse(
  _ask: Ask,
  _onLapse?: AskOnLapse | null
): "drop" {
  return "drop";
}

// ─── The envelope ───────────────────────────────────────────────────────────

/**
 * The strict input of `fileAsk`. The slot half is picked from the slot wire;
 * the question line and the ask extend it. The rules on top, each a refusal
 * code, all raised in ONE pass so an asker sees every problem at once (a key
 * zod itself requires would end the parse before them):
 *   - `why` is given, says something, and is not a template line;
 *   - `unblocks` is given and is not a template line;
 *   - the ask cites what the agent looked at, and states its stakes;
 *   - a confirm or a choose recommends one answer;
 *   - `onLapse: 'recommended'` is refused: a lapsed question goes back to the
 *     asker, unanswered, never takes an answer (`effectiveOnLapse`).
 * LIMIT: zod runs the refinement only when the structure parsed. A structural
 * issue (an unknown `ask.mode`, a wrong type, an unknown key) ABORTS the parse
 * first, so the rules above (a missing `why` included) are said only once the
 * structure is fixed: one more round for that asker, by design (pinned in
 * envelope.test.ts).
 * Clock rules (a past or too-far `lapsesAt`, a past `date:`, a past
 * `answerBy`) are {@link askEnvelopeProblems}'s: a schema never reads the clock.
 */
export const AskEnvelopeSchema = AskSlotWireFieldsSchema.pick({
  why: true,
  unblocks: true,
  unblocksTarget: true,
  subjectKey: true,
  resolvesWhen: true,
  lapsesAt: true,
  onLapse: true,
})
  .extend({
    /** The question in one line: the slot's label, the card's heading. */
    question: z.string().trim().min(1).max(ASK_LIMITS.questionMaxChars),
    ask: AskSchema,
    /** The session it is filed on; absent = the asker's current one (the door decides). */
    sessionId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine((env, ctx) => {
    const refuse = (
      refusal: FileAskRefusalCode,
      path: Array<string | number>,
      message: string
    ) => ctx.addIssue({ code: "custom", path, message, params: { refusal } });
    if (!env.why?.trim())
      refuse("why_required", ["why"], "why is missing or empty.");
    else if (isAskTemplateText(env.why))
      refuse("template_why", ["why"], "why is a template line.");
    if (!env.unblocks)
      refuse("unblocks_required", ["unblocks"], "unblocks is missing.");
    else if (isAskTemplateText(env.unblocks))
      refuse("unblocks_required", ["unblocks"], "unblocks is a template line.");
    const ask = env.ask;
    if (!ask.lookedAt || ask.lookedAt.length === 0)
      refuse(
        "looked_at_required",
        ["ask", "lookedAt"],
        "ask.lookedAt is empty: say what you checked before asking."
      );
    if (!ask.stakes)
      refuse("stakes_required", ["ask", "stakes"], "ask.stakes is missing.");
    const recommends = askHasRecommendation(ask);
    if (askNeedsRecommendation(ask) && !recommends)
      refuse(
        "recommended_required",
        ["ask"],
        `a ${ask.mode} ask recommends one answer.`
      );
    // A lapsed question goes back to the asker, unanswered: it never takes
    // an answer (`effectiveOnLapse`). Refused rather than kept as a promise
    // nothing honours (#1889 review i).
    if (env.onLapse === "recommended")
      refuse(
        "envelope_invalid",
        ["onLapse"],
        "onLapse 'recommended' is not honoured: a question nobody answers comes back to you unanswered, it never takes an answer. Omit onLapse."
      );
  });

/** A parsed envelope: the refinement guarantees `why` and `unblocks`. */
export type AskEnvelope = Omit<
  z.infer<typeof AskEnvelopeSchema>,
  "why" | "unblocks"
> & { why: string; unblocks: string };

/** The refusal code a zod issue on the envelope stands for. */
export function fileAskRefusalCodeOf(issue: z.ZodIssue): FileAskRefusalCode {
  const said = issue.code === "custom" ? issue.params?.refusal : undefined;
  if (
    typeof said === "string" &&
    (FILE_ASK_REFUSAL_CODES as readonly string[]).includes(said)
  )
    return said as FileAskRefusalCode;
  const [head, next] = issue.path;
  switch (head) {
    case "why":
      return "why_required";
    case "unblocks":
      return "unblocks_required";
    case "subjectKey":
      return "subject_key_invalid";
    case "resolvesWhen":
      return "resolves_when_invalid";
    case "ask":
      // No ask, no mode, or a mode no member takes: zod 3 says
      // `invalid_union_discriminator`, zod 4 `invalid_union` at the ask (a
      // string compare: each major's code union lacks the other's).
      if (
        next === "mode" ||
        (next === undefined &&
          [
            "invalid_type",
            "invalid_union",
            "invalid_union_discriminator",
          ].includes(issue.code as string))
      )
        return "no_mode";
      return "envelope_invalid";
    default:
      return "envelope_invalid";
  }
}

const DAY_MS = 86_400_000;

function isCompleteEnvelope(
  env: z.infer<typeof AskEnvelopeSchema>
): env is AskEnvelope {
  return typeof env.why === "string" && typeof env.unblocks === "string";
}

/**
 * The clock rule of a `resolvesWhen` at the moment it is filed: a `date:`
 * already past would close the question before anyone read it. A calendar day
 * is due at its START in the owner's zone (plan W5: UTC when none is known),
 * an instant at itself: never UTC midnight by habit. Null when it holds (any
 * other ref has no clock). Pure: the door passes `now`. The ONE rule, shared
 * by {@link askEnvelopeProblems} and every door that accepts a `resolvesWhen`.
 */
export function resolvesWhenClockRefusal(
  resolvesWhen: { moves: string; to?: string } | null | undefined,
  opts: { now: number; timeZone?: string | null }
): string | null {
  const target = parseWaitUntil(resolvesWhen);
  if (target?.kind !== "date") return null;
  const date = parseUntilDate(target.at);
  const dueAt =
    date?.kind === "day"
      ? waitDayStart(date.day, opts.timeZone).getTime()
      : Date.parse(target.at);
  return dueAt <= opts.now ? "resolvesWhen's date is already past." : null;
}

// ─── A resolvesWhen the question implies ────────────────────────────────────

/** A pod link to one object: `…/open/<id>` (`openLink`); the id is checked by `isUuid`. */
const OPEN_LINK_RE = /\/open\/([^/?#\s]+)(?:[/?#].*)?$/i;

/** What a question's `ref` names that could be the ONE proposal it waits on. */
export interface ResolvesWhenCandidates {
  /** The ids its `ref` names (the door checks which are the person's proposals). */
  ids: string[];
}

/**
 * What a ROUTINE APPROVE/CONFIRM question that names no `resolvesWhen` points
 * at: the ids its `ref` names (an `{kind, id}` or a pod `…/open/<id>` link),
 * which the door then checks against the person's proposals. Null otherwise:
 *  - any other ask: only a yes/no about ONE thing is answered by that thing
 *    settling ("approve this request?" is moot once it is decided; "which
 *    plan?" is not);
 *  - stakes `commitment`: a commitment is the person's to make, never closed
 *    by a guess (#1888 review c);
 *  - `lookedAt`: what the asker READ is context, not what the question is
 *    ABOUT (#1888 review a);
 *  - a pull request: never derived. "Deploy PR #1885 to prod?" names a PR
 *    that its merge does not answer (#1888 review b): an asker who means
 *    "until it merges" says `resolvesWhen: {moves: "pr:…"}`.
 * Pure.
 */
export function resolvesWhenCandidates(slot: {
  ask?: {
    mode?: string | null;
    stakes?: string | null;
  } | null;
  ref?: { kind?: string; id?: string; url?: string } | null;
}): ResolvesWhenCandidates | null {
  if (slot.ask?.mode !== "confirm") return null;
  if (slot.ask.stakes === "commitment") return null;
  const ids = new Set<string>();
  const ref = slot.ref;
  if (ref?.url) {
    const openId = OPEN_LINK_RE.exec(ref.url.trim())?.[1];
    if (isUuid(openId)) ids.add(openId.toLowerCase());
  }
  const refId = ref?.id;
  if (isUuid(refId)) ids.add(refId.toLowerCase());
  return { ids: [...ids] };
}

/**
 * The `resolvesWhen` the question implies: `proposal:<id>` when its `ref`
 * names EXACTLY ONE thing and that thing is one of the person's proposals
 * (`proposalIds`, found by the door), else null (none, or two: a guess
 * between two things is no default). Only ever `proposal:` (#1888 review b).
 * Pure.
 */
export function derivedResolvesWhen(
  candidates: ResolvesWhenCandidates | null,
  proposalIds: ReadonlySet<string>
): { moves: string } | null {
  if (candidates?.ids.length !== 1) return null;
  const id = candidates.ids[0]!.toLowerCase();
  return proposalIds.has(id) ? { moves: `proposal:${id}` } : null;
}

/**
 * The whole check of an envelope at the moment it is filed: the schema, then
 * the clock. Every problem at once (an asker fixes them in one try), each with
 * its code and its fix. Pure: the door passes `now`. Does NOT decide
 * `resolves_when_not_yours` (the door reads who owns the session).
 */
export function askEnvelopeProblems(
  input: unknown,
  opts: {
    now?: Date | number;
    /** The owner's IANA zone: a day-only `resolvesWhen` date is due at that day's start in it (UTC when absent). */
    timeZone?: string | null;
  } = {}
):
  | { ok: true; envelope: AskEnvelope }
  | { ok: false; refusals: FileAskRefusal[] } {
  const now =
    opts.now instanceof Date ? opts.now.getTime() : (opts.now ?? Date.now());
  const parsed = AskEnvelopeSchema.safeParse(input);
  const refusals: FileAskRefusal[] = [];
  const add = (code: FileAskRefusalCode, message: string) =>
    refusals.push({ code, message, fix: FILE_ASK_REFUSAL_FIX[code] });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String).join(".");
      add(
        fileAskRefusalCodeOf(issue),
        path ? `${path}: ${issue.message}` : issue.message
      );
    }
    return { ok: false, refusals };
  }
  const env = parsed.data;
  // The refinement already refused a missing `why` or `unblocks`: this only
  // narrows the type.
  if (!isCompleteEnvelope(env)) {
    add(env.why ? "unblocks_required" : "why_required", "missing.");
    return { ok: false, refusals };
  }
  if (env.lapsesAt) {
    const at = Date.parse(env.lapsesAt);
    if (at <= now) add("envelope_invalid", "lapsesAt is already past.");
    else if (at > now + ASK_LAPSE_DAYS * DAY_MS)
      add(
        "lapse_too_long",
        `lapsesAt is more than ${ASK_LAPSE_DAYS} days ahead.`
      );
  }
  const clock = resolvesWhenClockRefusal(env.resolvesWhen, {
    now,
    timeZone: opts.timeZone,
  });
  if (clock) add("resolves_when_invalid", clock);
  if (isAskAnswerByPast(env.ask.answerBy, now))
    add("envelope_invalid", ASK_ANSWER_BY_PAST_MESSAGE);
  return refusals.length
    ? { ok: false, refusals }
    : { ok: true, envelope: env };
}

// ─── What the door answers ──────────────────────────────────────────────────

/** The soft cap of open questions per session (§11.4 Friction; a DEFAULT). */
export const ASK_OPEN_PER_SESSION_CAP = 3;
/** The soft cap of questions one agent asks a day (§11.4 Friction; a DEFAULT). */
export const ASK_PER_AGENT_PER_DAY_CAP = 8;
/**
 * The escalation stop (P11; a DEFAULT): once this many of one agent's
 * questions in a session were declined or lapsed, its next question there is
 * refused, with the guidance to post one summary in the room instead.
 */
export const ASK_ESCALATION_STOP_AFTER = 3;

/** What filing one more question costs, said back on every result (§11.4 Friction). */
export interface AskCost {
  /** Open questions in the session, this one included. */
  openInSession: number;
  /** The soft cap of open questions per session. */
  openPerSessionCap: number;
  /** Questions this agent filed today, this one included. */
  askedTodayByAgent: number;
  /** The soft cap of questions per agent per day. */
  perAgentPerDayCap: number;
}

/**
 * Where an `answered` result's answer came from (the checks before filing,
 * §11.4): a twin in the same session, the same subject key in another one, a
 * decided decision, the session's own parameters, a property already set in
 * the pod.
 */
export const FILE_ASK_ANSWERED_FROM = [
  "same_session",
  "same_subject",
  "decision",
  "session_params",
  "pod_state",
] as const;
export type FileAskAnsweredFrom = (typeof FILE_ASK_ANSWERED_FROM)[number];

/**
 * What `fileAsk` answers — exactly one of:
 *   `filed`    — on the card. `qid` is the question's id (its spelling is the
 *                door's, A3); `bundled` = folded into one row over a soft cap;
 *                `deduped` = the same open question, updated;
 *   `answered` — the pod already knew: the answer, where from, the question
 *                it came from when there was one;
 *   `parked`   — a routine question waiting on a machine fact: a hold, no card;
 *   `merged`   — folded under an open decision on the same subject;
 *   `refused`  — nothing filed: the code, why, and what to do.
 */
export type FileAskResult =
  | {
      status: "filed";
      qid: string;
      sessionId: string;
      key: string;
      bundled: boolean;
      deduped: boolean;
      cost: AskCost;
      warnings: string[];
    }
  | {
      status: "answered";
      answer: string;
      from: FileAskAnsweredFrom;
      sourceQid?: string;
    }
  | { status: "parked"; hold: Hold }
  | { status: "merged"; intoQid: string }
  | ({ status: "refused" } & FileAskRefusal);

export type FileAskStatus = FileAskResult["status"];
