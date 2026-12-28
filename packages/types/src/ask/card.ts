/**
 * The ASK CARD's rules — what relay and the browser both draw for an owed slot
 * that carries an ask. Pure, dependency-light, shared: a surface may arrange
 * these for its own screen, but it may not re-derive them (CLAUDE.md: surfaces
 * never fork a RULE).
 *
 * Each rule below replaced two local copies that had already drifted:
 *   · {@link askSlotStanding}   — relay showed an old receipt on a re-asked slot
 *   · {@link classifyAskRefusal} — the browser leaked a bare `ask_changed:` code
 *   · {@link askRowRegion}      — relay drew "Answer…" on a provide its host
 *                                 could not answer
 *   · {@link actView}           — relay dropped a padded url instead of trimming
 *   · {@link ASK_COPY}          — the two copy tables said different words
 */

import { isHttpUrl } from "../navigation/index.js";
import type { UnitTone } from "../units/state.js";
import {
  NEEDS_YOU_RISK_LABELS,
  needsYouRisk,
  type NeedsYouRiskMark,
} from "../needs-you/risk.js";
import {
  nounInSentence,
  resolveActionLabel,
  resolveObjectNoun,
  resolveStatusLabel,
} from "../vocabulary/index.js";
import { declinedAnswerText } from "./declined.js";
import { askAboutOf, type AskAbout, type SlotAnchor } from "./slot-anchor.js";
import { askT } from "./copy.js";
import { isLocale, type Locale } from "../i18n/locale.js";
import { ambientCatalogLocale } from "../i18n/ambient.js";
import {
  ASK_CHANGED_PREFIX,
  askAnswersInline,
  askOptionKey,
  askRefusalIsStale,
  questionDisposition,
  resolveAskResolution,
  type Ask,
  type QuestionDisposition,
  type QuestionDispositionInput,
  type AskOption,
  type AskOptionMedia,
  type AskProvideKind,
  type AskRisk,
  type AskSnapshot,
  type ProvideConnectUnavailableReason,
  ASK_CONFIRM_KEYS,
  effectiveSlotAsk,
  effectiveAskStakes,
  confirmRecommendedKey,
  askPromptOf,
  type AskCause,
  type AskCauseKind,
  type AskAnswerValue,
} from "./index.js";
import type { RoomPostMeta } from "./room-post.js";
import {
  FATE_COPY,
  FATE_TONE,
  JOB_NOUN,
  REVIEW_LATER_AFTER_MS,
} from "../proposals/fate.js";
import { ageSpan, ageSpanSpoken, shortDate } from "../lens/age.js";
import { CRITERION_SLOT_KIND } from "../focus-sessions/criterion-slot.js";
import { isSetAside } from "../needs-you/set-aside.js";
import { NEEDS_YOU_DUE_SOON_MS } from "../needs-you/priority.js";
// The zod-free leaf (the needs-you rule reaches it without zod): re-exported
// here so `./card.js` callers keep their import.
import {
  ASK_MODES_ENDING_WITH_SESSION,
  askEndsWithSession,
} from "./ends-with-session.js";
export { ASK_MODES_ENDING_WITH_SESSION, askEndsWithSession };
import { untilFactLabel } from "../lifecycle/hold.js";
import { formatAbsoluteDate } from "../value-format/dates.js";
import { parseWaitUntil } from "../waits/until.js";
import type { AskResolvesWhen } from "./slot-fields.js";

// ─── Copy ───────────────────────────────────────────────────────────────────

/**
 * The person's words for the engine's units, through the vocabulary door
 * (founder G1, 2026-10-30): a session is a "job" (`JOB_NOUN`, defined once in
 * `../proposals/fate.ts`), a stage a "step", each in the copy's locale. The
 * card face never says "session" (plan c727854c W1b).
 */
function unitNouns(locale: Locale): { job: string; step: string } {
  return {
    job: nounInSentence(resolveObjectNoun("session", locale)),
    step: nounInSentence(resolveObjectNoun("stage", locale)),
  };
}

/**
 * The card's words in `locale`, ONCE for every surface. Product copy, not
 * vocabulary: none of these names a value the pod stores. "Yes" / "No" are
 * `summarizeAnswer`'s own receipt words, so the button pressed and the
 * receipt read back agree. No em dashes in visible copy. The sentences are
 * the catalog's (`./copy.ts`); what an agent or a person wrote is a param.
 */
function buildAskCopy(locale: Locale) {
  const t = askT(locale);
  const { job, step } = unitNouns(locale);
  const named = (name: string | null | undefined) => {
    const trimmed = name?.trim() ?? "";
    return { named: trimmed ? "yes" : "no", agent: trimmed };
  };
  return {
    yes: t("ask.yes"),
    no: t("ask.no"),
    didThis: t("ask.didThis"),
    notMine: t("ask.notMine"),
    /** An act's "how the pod could do it without you", one line at rest. */
    nextTime: (line: string): string => t("ask.nextTime", { line }),
    /** The door to the proposal that would automate it. */
    automateNextTime: t("ask.automateNextTime"),
    /**
     * "Not mine" said in the room as the person (`unblockOutput`), so the agent
     * that asked reads that the slot came back to it, and why.
     */
    notMineReceipt: (label: string): string =>
      t("ask.notMineReceipt", { label: label.trim() }),
    /**
     * REFUSE, on every ask (`{ type: "declined" }`, `./declined.ts`): the verb
     * through the vocabulary door, the reason prompt, what refusing does, and
     * the receipt. The receipt is the answer's own summary
     * (`declinedAnswerText`), so the button and the receipt agree.
     */
    refuse: resolveActionLabel("refuse", "imperative", locale),
    /** The optional reason field: the agent reads it. */
    refuseReason: t("ask.refuseReason"),
    /** What refusing does, shown before the person confirms it. */
    refuseConsequence: t("ask.refuseConsequence"),
    refusedReceipt: (reason?: string | null): string =>
      declinedAnswerText(reason),
    talk: t("ask.talk"),
    answerDoor: t("ask.answerDoor"),
    movedOn: t("ask.movedOn"),
    askChanged: t("ask.askChanged"),
    failedTitle: t("ask.failedTitle"),
    doneByYou: t("ask.doneByYou"),
    /** The surface appends " · {age}" itself. */
    youAnswered: (answer: string): string => t("ask.youAnswered", { answer }),
    agentHasIt: t("ask.agentHasIt"),
    /**
     * The heading over an ask's `lookedAt` — the objects the agent read before
     * asking (trust-ladder rung 1). The agent speaks, so it is first person.
     */
    lookedAt: t("ask.lookedAt"),
    /**
     * The label over an ask's `why`: act steps say "in this card's why", so the
     * card names it. The agent speaks, so no first person is needed.
     */
    whyHeading: t("ask.whyHeading"),
    /**
     * The mark on an answered choose whose ask carried an AI recommendation
     * ({@link askRecommendationOutcome}). Nothing is drawn for `none`.
     */
    followedAiPick: t("ask.followedAiPick"),
    /** The ask's risk marks ({@link needsYouRisk}, `../needs-you/risk.ts`). */
    riskHigh: NEEDS_YOU_RISK_LABELS.high,
    riskMedium: NEEDS_YOU_RISK_LABELS.medium,
    choseDifferently: t("ask.choseDifferently"),
    /** The overrode mark's detail line, when the recommended option is known. */
    aiPicked: (label: string): string => t("ask.aiPicked", { label }),
    /**
     * The ask's deadline mark (`answerBy`, {@link askCardView} `due`): a time
     * past the hour, the span within it, or how late it is.
     */
    neededBy: (when: string): string => t("ask.neededBy", { when }),
    neededIn: (span: string): string => t("ask.neededIn", { span }),
    overdueBy: (span: string): string => t("ask.overdueBy", { span }),
    /** A provide this host has not wired (`askRowRegion` → `none`). */
    provideTitle: t("ask.provideTitle"),
    provideBody: t("ask.provideBody"),
    /** Provide, connection: start a new connection to the asked service. */
    provideConnect: (service: string): string =>
      t("ask.provideConnect", { service }),
    /** Provide, connection: hand over one the person already has. */
    provideUseExisting: t("ask.provideUseExisting"),
    /** Provide, connection: several accounts, so the person picks one. */
    provideWhichAccount: t("ask.provideWhichAccount"),
    /** Provide, connection: why a new connection can't start from this pod. */
    provideConnectUnavailable: (
      reason: ProvideConnectUnavailableReason,
      service: string
    ): string => t("ask.provideConnectUnavailable", { reason, service }),
    /** Provide, connection: an account every member of the pod can use. */
    provideAccountShared: t("ask.provideAccountShared"),
    /** Provide, connection: an account that is signed out (never handed over). */
    provideAccountNeedsSignIn: t("ask.provideAccountNeedsSignIn"),
    /** Provide, connection: the connect flow is open somewhere else. */
    provideWaitingForConnection: (service: string): string =>
      t("ask.provideWaitingForConnection", { service }),
    /** Provide, file. */
    provideUpload: t("ask.provideUpload"),
    provideLandsIn: (space: string): string =>
      t("ask.provideLandsIn", { space }),
    /** Provide, secret: pick one already in the person's vault. */
    providePickSecret: t("ask.providePickSecret"),
    /** Provide, secret: type a new one (only where the host may author it). */
    provideAddSecret: t("ask.provideAddSecret"),
    /** Provide, secret, on a host that never takes a new secret (the console). */
    provideAddSecretInApp: t("ask.provideAddSecretInApp"),
    /**
     * Provide, secret: what handing it over lets the asking agent do, the
     * cap said as a cap ("up to", review S11).
     */
    provideGrantNote: (agent: string, minutes: number): string =>
      t("ask.provideGrantNote", { agent, minutes, job }),
    /** Provide, secret, asked for one read only. */
    provideGrantOnceNote: (agent: string, minutes: number): string =>
      t("ask.provideGrantOnceNote", { agent, minutes, job }),
    /**
     * Provide, secret: the agent already holds a permanent grant on the picked
     * secret, so nothing new is granted and nothing ends with the job.
     */
    provideStandingGrantNote: (agent: string): string =>
      t("ask.provideStandingGrantNote", { agent }),
    /** Provide, secret: the ask declared no purpose (never inferred). */
    provideNoPurpose: t("ask.provideNoPurpose"),
    /** Provide, secret: the pod could not tell which agent asked. */
    provideNoGrantNote: t("ask.provideNoGrantNote"),
    /**
     * Provide, secret, after the answer: the agent asking is no longer the one
     * the person was shown (`secretGrant` refused `agent_changed`), so the pod
     * gave nobody a read of it.
     */
    provideAgentChangedTitle: t("ask.provideAgentChangedTitle"),
    provideAgentChangedBody: t("ask.provideAgentChangedBody"),
    /** Provide, file: the answer was refused after the upload, which stays. */
    provideUploadKept: (space: string): string =>
      t("ask.provideUploadKept", { space }),
    /**
     * The PROPOSED row for an undecided agent draft (`draft-asks` signal): the
     * draft itself, to accept or reject. Composed ONCE, server-side, into the
     * signal's `title`; `agent` is null when the pod cannot name who started it.
     * It names no ask count: since the founder decision of 2026-10-22 a draft's
     * asks are Needs-you rows of their own, and counting them here too would
     * show one number in two places.
     */
    draftStarted: (agent: string | null, work: string): string =>
      t("ask.draftStarted", { ...named(agent), work }),
    /**
     * The answer marks ({@link answerProvenanceMark}). `agent` is the relaying
     * agent's display name; null when the pod cannot name it.
     */
    answeredByYou: t("ask.answeredByYou"),
    // Unnamed, the relay is said without inventing "an agent" (founder,
    // 2026-10-26): the mark still says it was relayed, never who.
    relayedBy: (agent: string | null): string =>
      t("ask.relayedBy", named(agent)),
    /** A relay the person then confirmed with their own tap. */
    relayConfirmed: (agent: string | null): string =>
      t("ask.relayConfirmed", named(agent)),
    /**
     * A commitment's relay, waiting for the person's tap: a MARK, not an
     * instruction. The Confirm / "Not what I said" pair beside it carries the
     * instruction, and a lock screen with no pair never says "Confirm it".
     */
    awaitingYourTap: (agent: string | null): string =>
      t("ask.awaitingYourTap", named(agent)),
    confirmRelayed: t("ask.confirmRelayed"),
    notWhatISaid: t("ask.notWhatISaid"),
    /**
     * The person's own words under the answer a relay will record
     * ({@link relayRecordedAnswer}): the answer is the headline, this the quote.
     */
    youSaid: (quote: string): string =>
      t("ask.youSaid", { quote: quote.trim() }),
    /** The receipt after Confirm: what was settled, by the card's heading. */
    relayConfirmedReceipt: (heading: string): string =>
      t("ask.relayConfirmedReceipt", { heading: heading.trim() }),
    /** The receipt after "Not what I said": nothing recorded, the ask reopens. */
    relayRejectedReceipt: t("ask.relayRejectedReceipt"),
    /** `note` is the agent's one-line reason, when it gave one. */
    withdrawn: (note: string | null | undefined): string => {
      const trimmed = note?.trim() ?? "";
      return t("ask.withdrawn", {
        noted: trimmed ? "yes" : "no",
        note: trimmed,
      });
    },
    closedSessionEnded: t("ask.closedSessionEnded", { job }),
    /**
     * A relayed answer's words on its receipt (a relay waiting for the tap, or
     * one recorded): the person's own QUOTE when the agent carried it, else the
     * recorded answer. Null when there are no words to show.
     */
    relayedWords: (answer: {
      quote?: string | null;
      text?: string | null;
    }): string | null => {
      const words = answer.quote?.trim() || answer.text?.trim();
      return words ? t("ask.quoted", { words }) : null;
    },
    // ── The card's anatomy ({@link askCardView}) ──
    /** The card's age: "Asked 8d ago", or spoken, "Asked 8 days ago". */
    askedAgo: (span: string): string => t("ask.askedAgo", { span }),
    /** The collapsed note affordance: one label, no placeholder repeating it. */
    addNote: t("ask.addNote"),
    /** The note field once opened: a noun, not the verb that opened it. */
    note: t("ask.note"),
    /** The mark on the answer the agent recommends. */
    recommended: t("ask.recommended"),
    /**
     * A choose drawn as one recommendation (`chooseRecommendation`): the
     * disclosure holding the other options, with their count.
     */
    otherOptions: (n: number): string => t("ask.otherOptions", { n }),
    /** The same choose's way out: Refuse, said as a deferral. */
    notNow: t("ask.notNow"),
    /**
     * What raised an ask no agent asked ({@link AskCause}), as the door's words.
     * `at` is already formatted ("29 Sep"); absent, the date is left out.
     */
    askCause: (kind: AskCauseKind, at: string | null): string => {
      const head = causeWords(kind);
      return at ? t("ask.cause.withDate", { cause: head, at }) : head;
    },
  };

  /** The words of each {@link AskCauseKind}. Product copy, not vocabulary. */
  function causeWords(kind: AskCauseKind): string {
    switch (kind) {
      // Only a decision an AGENT wrote asks (founder, 2026-10-26), so never
      // "your note". Its title is already the card's heading: the door names
      // the kind.
      case "decision":
        return t("ask.cause.decision");
      case "gate":
        return t("ask.cause.gate", { job, step });
      case "run":
        return t("ask.cause.run");
      case "external_approval":
        return t("ask.cause.external_approval");
      case "param":
        return t("ask.cause.param");
      case "criterion":
        return t("ask.cause.criterion", { job });
      case "playbook":
        return t("ask.cause.playbook");
      default:
        // A kind a newer pod sends: the ask still lives in a session.
        return t("ask.cause.unknown", { job });
    }
  }
}

/** The ask card's words, as {@link askCopy} gives them. */
export type AskCopy = ReturnType<typeof buildAskCopy>;

const askCopies = new Map<Locale, AskCopy>();

/**
 * The ask card's words in `locale` (else the ambient catalog locale), built
 * once per locale. A server writing for a person passes their locale; a
 * client reads {@link ASK_COPY} at render.
 */
export function askCopy(locale?: Locale): AskCopy {
  const loc = isLocale(locale) ? locale : ambientCatalogLocale();
  let copy = askCopies.get(loc);
  if (!copy) {
    copy = buildAskCopy(loc);
    askCopies.set(loc, copy);
  }
  return copy;
}

/**
 * The ask card's words in the AMBIENT catalog locale, read when a property is
 * read (each one a getter over {@link askCopy}), never frozen at module load:
 * a client host that sets the locale (`setAmbientCatalogLocale`) gets French
 * on its next render. Read it at render, never into a module-level constant.
 * The server never sets the ambient locale, so it reads English.
 */
export const ASK_COPY: AskCopy = Object.defineProperties(
  {} as AskCopy,
  Object.fromEntries(
    (Object.keys(askCopy("en")) as Array<keyof AskCopy>).map((key) => [
      key,
      { enumerable: true, get: () => askCopy()[key] },
    ])
  )
);

const STEP = nounInSentence(resolveObjectNoun("stage", "en"));

/**
 * What moves on the answer to an ask no agent asked — the line a system
 * producer's slot reads when it declared none ({@link effectiveSlotUnblocks}).
 * Product copy, like the cause words (`ask.cause.*`, `./copy.ts`). English
 * only: the pod stamps it on the slot it serves (`owed-outputs.ts`).
 */
const ASK_CAUSE_UNBLOCKS: Record<AskCauseKind, string> = {
  decision: "The decision is recorded",
  gate: `The ${JOB_NOUN}'s next ${STEP} starts`,
  run: "The run goes on",
  external_approval: "The external agent's run goes on",
  param: "The run starts with your answer",
  criterion: `The ${JOB_NOUN}'s check is graded`,
  playbook: "The playbook goes on with your answer",
};

/**
 * The line an agent's hand-over is stamped with when it said nothing about
 * what the answer unblocks (rv-be-needs F1: ADVISED for one release, never
 * refused). True of every agent ask: the agent waits on it. The door says so
 * back (`warnings`), so the agent can name the real next step next time.
 */
export const ASK_UNBLOCKS_DEFAULT = "The agent goes on with this work";

/**
 * Every TEMPLATE line the pod writes when an asker said nothing: the hand-over
 * default and each system cause's "what moves" line. A `why` or an `unblocks`
 * equal to one of these says nothing of this question, so the question door
 * (`fileAsk`, plan b4e8769a §11.4) refuses it (`template_why`,
 * `unblocks_required`; `askEnvelopeProblems`, `./envelope.ts`). The defaults
 * themselves stay until the door enforces (A10): this list is what it
 * compares against. Derived from the two tables above, never re-typed.
 */
export const ASK_TEMPLATE_TEXTS: readonly string[] = Object.freeze([
  ASK_UNBLOCKS_DEFAULT,
  ...Object.values(ASK_CAUSE_UNBLOCKS),
]);

/** A line folded for comparison: trimmed, one space, no final stop, any case. */
function foldTemplateLine(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/(?<![.!])[.!]+$/, "")
    .toLowerCase();
}

const TEMPLATE_LINES = new Set(ASK_TEMPLATE_TEXTS.map(foldTemplateLine));

/** Is this line one of the pod's own template lines ({@link ASK_TEMPLATE_TEXTS})? */
export function isAskTemplateText(text: string | null | undefined): boolean {
  return typeof text === "string" && TEMPLATE_LINES.has(foldTemplateLine(text));
}

/**
 * What closes a question without the person, in their words ("Closes by itself
 * when backend#1694 merges"), for the card and the agent's receipt. `null`
 * when the `resolvesWhen` does not parse: never a guessed line.
 *
 * A subject (`entity:<id>`, a goal, a session) or an awaited question has no
 * name in the grammar (a slot is stored by its key): pass `name` when the
 * caller resolved one through the reader's access floor; without it the line
 * names its kind ("the goal it waits on", "the other question").
 */
export function describeResolvesWhen(
  rw: AskResolvesWhen | null | undefined,
  opts: { locale?: Locale; name?: string | null; now?: number } = {}
): string | null {
  const target = parseWaitUntil(rw);
  // The reconciler's own condition is never a question's: no line for it.
  if (!target || target.kind === "moot") return null;
  const locale = isLocale(opts.locale) ? opts.locale : ambientCatalogLocale();
  const t = askT(locale);
  if (target.kind === "date") {
    return t("ask.resolvesWhen.date", {
      date: formatAbsoluteDate(target.at, opts.now ?? Date.now(), { locale }),
    });
  }
  const name = opts.name?.trim() ?? "";
  const named = name ? "yes" : "no";
  if (target.kind === "template") {
    return t("ask.resolvesWhen.spaceCurrent", { named, name });
  }
  if (target.kind === "wait") {
    // The stored slot is a KEY or a label: never shown, only a resolved name.
    return target.ref.kind === "answer"
      ? t("ask.resolvesWhen.answered", { named, name })
      : t("ask.resolvesWhen.proposalDecided");
  }
  if (target.kind === "fact") {
    const ref = target.ref;
    const label = untilFactLabel(ref);
    if (ref.kind === "main")
      return t("ask.resolvesWhen.mainGreen", { repo: label });
    if (ref.kind === "job")
      return t("ask.resolvesWhen.jobEnds", {
        job: label,
        verdict: target.to ?? "any",
      });
    if (ref.kind === "ai") return t("ask.resolvesWhen.aiBack");
    if (target.to === "closed")
      return t("ask.resolvesWhen.changeClosed", { pr: label });
    if (target.to === "checks_failed")
      return t("ask.resolvesWhen.changeChecksFailed", { pr: label });
    if (target.to === "checks_green")
      return t("ask.resolvesWhen.changeChecksGreen", { pr: label });
    if (target.to === "settles")
      return t("ask.resolvesWhen.changeSettles", { pr: label });
    return t("ask.resolvesWhen.changeMerged", { pr: label });
  }
  const noun = nounInSentence(
    resolveObjectNoun(
      SUBJECT_NOUN_KIND[target.subjectType] ?? target.subjectType,
      locale
    )
  );
  return target.to
    ? t("ask.resolvesWhen.movesTo", {
        named,
        name,
        noun,
        status: resolveStatusLabel(target.to, locale),
      })
    : t("ask.resolvesWhen.moves", { named, name, noun });
}

/** The vocabulary kind that names each subject a `resolvesWhen` may move on. */
const SUBJECT_NOUN_KIND: Partial<Record<string, string>> = {
  focus_session: "session",
  playbook_run: "run",
};

/** The receipt fields {@link describeAskClosed} reads (`AskResolvedBy`). */
export interface AskClosedReceipt {
  /** The `resolvesWhen` ref that fired, in its stored spelling. */
  ref: string;
  /** Where the awaited thing landed (`approved`, `merged`, `answered`…). */
  to?: string | null;
  /** ISO — when what it waited on happened (the time the line shows). */
  at: string;
}

/**
 * The clock time a question closed, in the owner's zone ("14:02"), with its
 * day in front when it is not `now`'s day there ("12 Dec 14:02").
 */
function closedAtWords(
  at: string,
  opts: { locale: Locale; timeZone?: string | null; now: number }
): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  const zone = opts.timeZone || "UTC";
  let parts: (d: Date) => Record<string, string>;
  try {
    const fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    parts = (d) =>
      Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
  } catch {
    // An unknown zone name reads as UTC, never as a thrown line.
    return closedAtWords(at, { ...opts, timeZone: "UTC" });
  }
  const p = parts(date);
  const time = `${p.hour}:${p.minute}`;
  const today = parts(new Date(opts.now));
  if (p.year === today.year && p.month === today.month && p.day === today.day) {
    return time;
  }
  // The day, read in the zone: the calendar date the person saw it close on.
  const day = formatAbsoluteDate(
    new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), 12)),
    opts.now,
    { locale: opts.locale }
  );
  return `${day} ${time}`;
}

/**
 * WHAT CLOSED A QUESTION ON ITS OWN, in plain words with the time
 * ("the request “Publish the March post” was approved at 14:02"): the
 * `{why}` of the card's line (`ask.closed.line`) and of its room's line
 * (`ask.closed.room`). Never an id: a thing the grammar names by id is named
 * by `name` (resolved by the caller through the reader's floor), else by its
 * kind. `null` when the ref does not parse.
 */
export function describeAskClosed(
  receipt: AskClosedReceipt,
  opts: {
    locale?: Locale;
    name?: string | null;
    timeZone?: string | null;
    now?: number;
  } = {}
): string | null {
  const target = parseWaitUntil({ moves: receipt.ref });
  if (!target || target.kind === "moot") return null;
  const locale = isLocale(opts.locale) ? opts.locale : ambientCatalogLocale();
  const t = askT(locale);
  const time = closedAtWords(receipt.at, {
    locale,
    timeZone: opts.timeZone,
    now: opts.now ?? Date.now(),
  });
  const to = receipt.to?.trim() || "other";
  const name = opts.name?.trim() ?? "";
  const named = name ? "yes" : "no";
  switch (target.kind) {
    case "date":
      return t("ask.closedBy.date", { time });
    case "template":
      return t("ask.closedBy.spaceCurrent", { named, name, time });
    case "wait":
      return target.ref.kind === "answer"
        ? t("ask.closedBy.answered", { named, name, to, time })
        : t("ask.closedBy.request", { named, name, to, time });
    case "fact": {
      const ref = target.ref;
      if (ref.kind === "ai") return t("ask.closedBy.aiBack", { time });
      const label = untilFactLabel(ref);
      if (ref.kind === "main")
        return t("ask.closedBy.mainGreen", { repo: label, time });
      if (ref.kind === "job")
        return t("ask.closedBy.job", { job: label, to, time });
      return t("ask.closedBy.pr", { pr: label, to, time });
    }
    case "subject": {
      const noun = nounInSentence(
        resolveObjectNoun(
          SUBJECT_NOUN_KIND[target.subjectType] ?? target.subjectType,
          locale
        )
      );
      return t("ask.closedBy.moved", {
        named,
        name,
        noun,
        status: resolveStatusLabel(receipt.to?.trim() || "done", locale),
        time,
      });
    }
  }
}

/** The card's line of a question that closed on its own ("Closed on its own: …"). */
export function askClosedLine(
  receipt: AskClosedReceipt,
  opts: Parameters<typeof describeAskClosed>[1] = {}
): string | null {
  const why = describeAskClosed(receipt, opts);
  if (!why) return null;
  return askT(isLocale(opts.locale) ? opts.locale : ambientCatalogLocale())(
    "ask.closed.line",
    { why }
  );
}

/**
 * "Ends 29 Dec if nobody decides": a waiting request's end, said where it is
 * shown (a Review row, the change line on its object), from the pod's ONE end
 * time (its fate's `endsAt`, `fateEndsAt`). Null when it does not end
 * unanswered or the time is unreadable: nothing is said rather than a guess.
 */
export function requestEndsLine(
  endsAt: string | null | undefined,
  opts: { locale?: Locale; timeZone?: string | null } = {}
): string | null {
  if (!endsAt) return null;
  const when = new Date(endsAt);
  if (!Number.isFinite(when.getTime())) return null;
  const locale = isLocale(opts.locale) ? opts.locale : ambientCatalogLocale();
  const date = when.toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
  });
  return askT(locale)("ask.ends.line", { date });
}

/** Its room's line: which question closed, and what closed it. */
export function askClosedRoomLine(
  question: string,
  receipt: AskClosedReceipt,
  opts: Parameters<typeof describeAskClosed>[1] = {}
): string | null {
  const why = describeAskClosed(receipt, opts);
  if (!why) return null;
  return askT(isLocale(opts.locale) ? opts.locale : ambientCatalogLocale())(
    "ask.closed.room",
    { question, why }
  );
}

/** Its room's line when the permission it waited on was allowed, by anyone. */
export function askAllowedRoomLine(
  question: string,
  permission: string,
  opts: { locale?: Locale } = {}
): string {
  return askT(isLocale(opts.locale) ? opts.locale : ambientCatalogLocale())(
    "ask.allowed.room",
    { question, permission }
  );
}

/**
 * The door's reply for a question NOT asked because its `resolvesWhen` had
 * already happened when it was filed (the birth policy, plan b4e8769a A7):
 * "Not asked: the request “X” was approved at 14:02, before the question was
 * filed." Null when the receipt's ref does not parse.
 */
export function askNotAskedLine(
  receipt: AskClosedReceipt,
  opts: Parameters<typeof describeAskClosed>[1] = {}
): string | null {
  const why = describeAskClosed(receipt, opts);
  if (!why) return null;
  return askT(isLocale(opts.locale) ? opts.locale : ambientCatalogLocale())(
    "ask.notAsked",
    { why }
  );
}

/**
 * The room's line of a question NOT asked again (A4 check 1a): the person
 * answered the same question on the same subject recently. Says when and
 * what, so they can answer anew if it changed.
 */
export function askNotAskedAgainRoomLine(
  question: string,
  answer: string,
  answeredAt: string,
  opts: { locale?: Locale; timeZone?: string | null } = {}
): string {
  const locale = isLocale(opts.locale) ? opts.locale : ambientCatalogLocale();
  const when = new Date(answeredAt);
  const date = Number.isFinite(when.getTime())
    ? when.toLocaleDateString(locale, {
        day: "numeric",
        month: "short",
        ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
      })
    : answeredAt;
  return askT(locale)("ask.notAskedAgain.room", { question, date, answer });
}

/**
 * The room's line of a form NOT asked because every field is already on
 * file (A4 check 2): the values, each marked when an agent wrote it, so the
 * person can correct one.
 */
export function askNotAskedOnFileRoomLine(
  question: string,
  fields: ReadonlyArray<{ label: string; value: string; byAgent: boolean }>,
  opts: { locale?: Locale } = {}
): string {
  const t = askT(isLocale(opts.locale) ? opts.locale : ambientCatalogLocale());
  const values = fields
    .map((f) =>
      t(f.byAgent ? "ask.onFile.byAgent" : "ask.onFile.value", {
        label: f.label,
        value: f.value,
      })
    )
    .join("; ");
  return t("ask.notAskedOnFile.room", { question, values });
}

/** The room's line of a question that lapsed back to the agent. */
export function askLapsedRoomLine(
  question: string,
  days: number,
  opts: { locale?: Locale } = {}
): string {
  return askT(isLocale(opts.locale) ? opts.locale : ambientCatalogLocale())(
    "ask.lapsed.room",
    { question, days }
  );
}

/**
 * WHAT MOVES when the person answers (decision E): the slot's own declared
 * `unblocks`, else the line its cause implies (a system producer: a run, a
 * gate, a param…). `null` when neither says — never a guessed line.
 */
export function effectiveSlotUnblocks(slot: AskCardSlot): string | null {
  const own = typeof slot.unblocks === "string" ? slot.unblocks.trim() : "";
  if (own) return own;
  const cause = effectiveAskCause(slot);
  return cause ? (ASK_CAUSE_UNBLOCKS[cause.kind] ?? null) : null;
}

// ─── Where the slot stands ──────────────────────────────────────────────────

/** The slot fields the standing reads — structural, off `pendingExpected`. */
export interface AskSlotLite {
  owner?: "human" | "agent" | null;
  status?: string | null;
  retiredAt?: string | null;
  attestedAt?: string | null;
  answer?: { text?: string | null } | null;
}

/**
 *   `owed`     — the reader's to answer now.
 *   `answered` — they answered; the agent has it back (receipt).
 *   `attested` — they said "I did this" (receipt).
 *   `gone`     — no such slot, retired, or done with nothing of theirs on it.
 */
export type AskSlotStanding = "owed" | "answered" | "attested" | "gone";

/**
 * Order is the rule:
 *  1. attested before everything live: attest stamps `status: 'done'` AND
 *     keeps `owner: 'human'`, and a done slot cannot be re-blocked.
 *  2. owed BEFORE answered: the answer door hands the slot back WITH the answer
 *     on it, so a slot the agent re-asked (owner back to `human`) still carries
 *     the old answer. Reading the answer first showed that old receipt on a
 *     question the person has not answered yet.
 *  3. answered even when the agent then closed the slot (`done`): an answered
 *     slot never reads "moved on".
 */
export function askSlotStanding(
  slot: AskSlotLite | null | undefined
): AskSlotStanding {
  if (!slot || slot.retiredAt) return "gone";
  if (slot.attestedAt) return "attested";
  if (slot.owner === "human" && slot.status !== "done") return "owed";
  if (slot.answer?.text?.trim()) return "answered";
  return "gone";
}

// ─── A refusal, read ────────────────────────────────────────────────────────

/**
 *   `failed`      — an ordinary refusal: banner, draft kept, retry.
 *   `ask_changed` — the agent changed the ask: refetch, re-render, keep draft.
 *   `moved_on`    — the slot is no longer the reader's: explain + session door.
 */
export type AskRefusalKind = "failed" | "ask_changed" | "moved_on";
export interface AskRefusal {
  kind: AskRefusalKind;
  /** Words for a person — never a machine code. */
  message: string;
}

const ASK_CODE_PREFIX = /^ask_[a-z_]+:\s*/;

/** A refusal's words, read at call time (the ambient locale's). */
function refusalFallback(kind: AskRefusalKind): string {
  const copy = askCopy();
  return kind === "ask_changed"
    ? copy.askChanged
    : kind === "moved_on"
      ? copy.movedOn
      : copy.failedTitle;
}

/**
 * How many "What I looked at" refs a card shows inline before "+N" — and "+N"
 * is a DOOR to the ask page, which lists them all (relay's value, adopted by
 * both apps). The pod stores at most `ASK_LIMITS.lookedAtMax` (8).
 */
export const LOOKED_AT_ROW_CAP = 2;

/**
 * Staleness is `askRefusalIsStale`; only its two stale shapes are split here,
 * off the pod's `ask_changed:` prefix. The `ask_…:` code is stripped, and a
 * message that was ONLY the code reads as the kind's copy, never the code.
 */
export function classifyAskRefusal(
  message: string | null | undefined
): AskRefusal {
  const raw = typeof message === "string" ? message : "";
  const kind: AskRefusalKind = !askRefusalIsStale(raw)
    ? "failed"
    : raw.startsWith(ASK_CHANGED_PREFIX)
      ? "ask_changed"
      : "moved_on";
  const words = raw.replace(ASK_CODE_PREFIX, "").trim();
  return { kind, message: words || refusalFallback(kind) };
}

// ─── Which region a row draws ───────────────────────────────────────────────

/**
 *   `legacy` — no ask: today's "I did this" · "Not mine".
 *   `act`    — the same pair, through the attest door (steps/url on detail).
 *   `inline` — a confirm, or a choose small enough to answer in place.
 *   `detail` — "Answer…" opens the ask's own page (form, wide choose, or a
 *              host that wired no inline answer runner).
 *   `none`   — a `provide` this host has not wired: NO answer door; the row
 *              offers "Talk it through" · "Not mine" only.
 *
 * A `provide` always answers on its own sheet (`detail`) — a picker, a connect
 * flow or an upload never fits in a row — and only where the host DECLARES it
 * can hand that kind over (`canProvide`). A host that declares nothing keeps
 * `none`, so a client built before provide answers changes nothing.
 */
export type AskRowRegion = "legacy" | "act" | "inline" | "detail" | "none";

export interface AskRowRegionOptions {
  canAnswer: boolean;
  /** The provide kinds this host can hand over. Absent ⇒ none of them. */
  canProvide?: Partial<Record<AskProvideKind, boolean>>;
}

export function askRowRegion(
  ask: Ask | null | undefined,
  options: AskRowRegionOptions
): AskRowRegion {
  const resolution = resolveAskResolution(ask);
  if (!ask || resolution === "legacy") return "legacy";
  if (resolution === "attest") return "act";
  if (ask.mode === "provide") {
    return options.canProvide?.[ask.provide.kind] === true ? "detail" : "none";
  }
  return options.canAnswer && askAnswersInline(ask) ? "inline" : "detail";
}

// ─── Choose: options ↔ capture chips ────────────────────────────────────────

/**
 * An option as capture's follow-up chip (`FollowUpChipSchema`, `../capture`) —
 * so the ONE choose renderer draws both. `value` is `askOptionKey`, the
 * identity the pod matches an answer on; `action: 'confirm'` is the chip's
 * plain "this answers it" arm (capture's apply verbs never apply to an ask).
 */
export interface AskOptionChip {
  label: string;
  value: string;
  action: "confirm";
  icon?: string;
  recommended?: true;
  description?: string;
  /** One short fact to weigh before picking it — a warning chip. */
  caution?: string;
  /** What to show beside the label (a shot, a take). */
  media?: AskOptionMedia;
}

function optionChip(o: AskOption): AskOptionChip {
  return {
    label: o.label,
    value: askOptionKey(o),
    action: "confirm" as const,
    ...(o.icon ? { icon: o.icon } : {}),
    ...(o.recommended ? { recommended: true as const } : {}),
    ...(o.description ? { description: o.description } : {}),
    ...(o.caution ? { caution: o.caution } : {}),
    ...(o.media ? { media: o.media } : {}),
  };
}

export function askOptionChips(ask: Ask | null | undefined): AskOptionChip[] {
  if (!ask || ask.mode !== "choose") return [];
  return ask.options.map(optionChip);
}

/** A choose drawn as one recommendation: the lead, and the rest folded. */
export interface ChooseRecommendation {
  /** The one recommended option: the primary action. */
  lead: AskOptionChip;
  /** Every other option, in the asker's order: behind one disclosure. */
  others: AskOptionChip[];
}

/**
 * The choose's `presentation: "recommendation"` (`ASK_CHOOSE_PRESENTATIONS`),
 * or `null` when the host draws the plain list. Honoured only when it fits:
 * EXACTLY one option is recommended (the parse allows none) and that option
 * opens no follow-up (a one-tap answer cannot ask a second question). An ask
 * that does not opt in, or that the rule refuses, keeps the list unchanged.
 */
export function chooseRecommendation(
  ask: Ask | null | undefined
): ChooseRecommendation | null {
  if (!ask || ask.mode !== "choose") return null;
  if (ask.presentation !== "recommendation") return null;
  const recommended = ask.options.filter((o) => o.recommended === true);
  if (recommended.length !== 1 || recommended[0]!.followUp) return null;
  const lead = recommended[0]!;
  return {
    lead: optionChip(lead),
    others: ask.options.filter((o) => o !== lead).map(optionChip),
  };
}

/**
 * The second level of the decision tree: the chips of the follow-up a picked
 * option opens (same mapping as {@link askOptionChips}); `[]` when it opens
 * none. The answer sends the pick as `then`.
 */
export function followUpChips(option: {
  followUp?: { options: readonly AskOption[] };
}): AskOptionChip[] {
  return option.followUp?.options.map(optionChip) ?? [];
}

// ─── Risk ───────────────────────────────────────────────────────────────────

/**
 * The ask's risk mark, or `null` when it draws nothing.
 *
 * @deprecated The ONE risk rule is {@link needsYouRisk} (`../needs-you/risk.ts`),
 * for asks and requests alike; this is its ask arm, kept until the web
 * `AskDecisionTree` reads it directly. Its tone is a `UnitTone` (`error`),
 * no longer the off-scale `danger`.
 */
export function askRiskView(
  ask: { risk?: AskRisk; reversible?: boolean } | null | undefined
): NeedsYouRiskMark | null {
  return needsYouRisk({ kind: "ask", ask });
}

/**
 * The pod's stamp a swipe needs: was the answer FORCED to be a commitment
 * (a gate, a pending relay, a human-only move, a spend: `podForcesCommitment`,
 * `@synap/api` `session-answer.ts`)? Only the pod computes it, so the caller
 * passes what the pod said, and REQUIRED: `null` / `undefined` (not stamped,
 * an older pod) is never read as "not forced".
 */
export interface AskSwipeInput {
  ask: Ask | null | undefined;
  forced: boolean | null | undefined;
}

/**
 * The answer a swipe on this ask GIVES, or `null` when it may not be swiped.
 * The ask twin of `isSwipeSafe` (`../proposals/intent.ts`, requests), and like
 * it FAILS CLOSED on every absence (founder, 2026-11-04: a swipe answers only
 * routine, reversible, low-risk items):
 *
 *   - the swipe gives the agent's RECOMMENDED answer, never a guess: a
 *     `confirm` with a recommended yes or no, or a `choose` with ONE
 *     recommended option that opens no follow-up. No recommendation, no swipe,
 *     so a client can never swipe "no" by accident. `act`, `provide` and
 *     `form` never: each needs the person to do or type something;
 *   - routine: the pod stamped it not forced (`forced === false`) and the ask
 *     raises no commitment itself (`effectiveAskStakes`: declared, a secret);
 *   - reversible: the asker said `reversible: true`; unsaid is not swipeable;
 *   - no risk mark: not high, not medium, not irreversible ({@link needsYouRisk}).
 */
export function askSwipeAnswer(input: AskSwipeInput): AskAnswerValue | null {
  const { ask, forced } = input;
  if (!ask || forced !== false) return null;
  let answer: AskAnswerValue;
  if (ask.mode === "confirm") {
    const key = confirmRecommendedKey(ask);
    if (key === null) return null;
    answer = { type: "confirm", confirmed: key === ASK_CONFIRM_KEYS.yes };
  } else if (ask.mode === "choose") {
    const recommended = ask.options.filter((o) => o.recommended);
    if (recommended.length !== 1 || recommended[0]!.followUp) return null;
    answer = { type: "chip", chip: recommended[0]! };
  } else {
    return null;
  }
  if (effectiveAskStakes({ ask, forced: false }) !== "routine") return null;
  // Read structurally: `reversible` is the ticket field (L3), absent before it.
  const facts = ask as { risk?: unknown; reversible?: unknown };
  if (facts.reversible !== true) return null;
  return needsYouRisk({ kind: "ask", ask: facts }) === null ? answer : null;
}

/** Can this ask be swiped at all? {@link askSwipeAnswer} gives an answer. */
export function askIsSwipeSafe(input: AskSwipeInput): boolean {
  return askSwipeAnswer(input) !== null;
}

/** The OFFERED option a chip stands for, or `null` when it is not one. */
export function askOptionForChip(
  ask: Ask | null | undefined,
  chip: { value: string }
): AskOption | null {
  if (!ask || ask.mode !== "choose") return null;
  return ask.options.find((o) => askOptionKey(o) === chip.value) ?? null;
}

// ─── Act: where to go and what to do ────────────────────────────────────────

export interface ActView {
  /** A trimmed http(s) url, or `null`. Never any other scheme. */
  url: string | null;
  /** The url's host, for "Open <host>". */
  host: string | null;
  /** The steps, trimmed, blanks dropped. */
  steps: string[];
}

export function actView(ask: Ask | null | undefined): ActView | null {
  if (!ask || ask.mode !== "act") return null;
  const trimmed = ask.url?.trim();
  const url = trimmed && isHttpUrl(trimmed) ? trimmed : null;
  return {
    url,
    host: url ? new URL(url).host || null : null,
    steps: (ask.steps ?? []).map((s) => s.trim()).filter(Boolean),
  };
}

/** An act's "next time", as a card draws it. */
export interface AskNextTimeView {
  /** "Next time: …", text only. */
  line: string;
  /**
   * The door to the pending proposal that would automate it, or `null` when
   * the agent filed none. `action` has the door shape of a needs-you action
   * (`NeedsYouAction`), so a card can carry it as is.
   */
  door: {
    action: { kind: "door"; door: "proposal:review"; label: string };
    proposalId: string;
  } | null;
}

/** What an act says about next time; `null` when it says nothing. */
export function askNextTimeView(
  ask: Ask | null | undefined
): AskNextTimeView | null {
  const next = ask?.mode === "act" ? ask.nextTime : undefined;
  const line = next?.line.trim();
  if (!next || !line) return null;
  return {
    line: ASK_COPY.nextTime(line),
    door: next.proposalId
      ? {
          action: {
            kind: "door",
            door: "proposal:review",
            label: ASK_COPY.automateNextTime,
          },
          proposalId: next.proposalId,
        }
      : null,
  };
}

// ─── Followed or overrode the AI's pick ─────────────────────────────────────

/**
 *   `followed` — the person picked the option the agent recommended.
 *   `overrode` — the agent recommended one, the person answered otherwise
 *                (another option, or "Other…" in their own words).
 *   `none`     — nothing to judge: no recommendation, or a pick nobody can
 *                read (a room reply in words). A confirm may carry one too
 *                (founder, 2026-10-26): its `yes` / `no` `recommended`.
 */
export type AskRecommendationOutcomeKind = "followed" | "overrode" | "none";

export interface AskRecommendationOutcome {
  outcome: AskRecommendationOutcomeKind;
  /** The recommended option's label, ONLY when `overrode` and it is known. */
  recommendedLabel: string | null;
}

/**
 * The ONE reading of `askSnapshot.followedRecommendation` for both surfaces.
 * Takes the snapshot itself, or an answer carrying it (`SlotAnswer`). The
 * pod's `null` stays `none` — never "overrode" advice nobody gave.
 */
export function askRecommendationOutcome(
  input: AskSnapshot | { askSnapshot?: AskSnapshot | null } | null | undefined
): AskRecommendationOutcome {
  const none: AskRecommendationOutcome = {
    outcome: "none",
    recommendedLabel: null,
  };
  if (!input) return none;
  const snap: AskSnapshot | null | undefined =
    "followedRecommendation" in input
      ? (input as AskSnapshot)
      : (input as { askSnapshot?: AskSnapshot | null }).askSnapshot;
  if (!snap || !snap.recommendedKey) return none;
  if (snap.mode !== "choose" && snap.mode !== "confirm") return none;
  if (snap.followedRecommendation === true)
    return { outcome: "followed", recommendedLabel: null };
  if (snap.followedRecommendation !== false) return none;
  if (snap.mode === "confirm") {
    // The receipt's own words (`summarizeAnswer`), so "AI picked: Yes"
    // matches what the button and the receipt said.
    return {
      outcome: "overrode",
      recommendedLabel:
        snap.recommendedKey === ASK_CONFIRM_KEYS.yes
          ? ASK_COPY.yes
          : ASK_COPY.no,
    };
  }
  const rec = snap.options?.find(
    (o) => askOptionKey(o) === snap.recommendedKey
  );
  return { outcome: "overrode", recommendedLabel: rec?.label ?? null };
}

// ─── Where an answer came from ──────────────────────────────────────────────

/** The mark a question row or receipt draws: ONE tone + ONE label. */
export interface AnswerProvenanceMark {
  tone: UnitTone;
  label: string;
  /** The question's state the mark stands for — what a glyph keys on. */
  disposition: Exclude<QuestionDisposition, "open">;
}

/**
 * The mark for a question's state ({@link questionDisposition}), for every
 * surface (relay, browser, pod-admin). `null` while the question is open:
 * an open question draws its ask, not a mark.
 *
 * A relayed answer always SAYS it was relayed, even once confirmed: the
 * founder's trust rule for relays is that the mark is always visible.
 */
export function answerProvenanceMark(
  input: QuestionDispositionInput,
  opts: { agent?: string | null } = {}
): AnswerProvenanceMark | null {
  const agent = opts.agent ?? null;
  const disposition = questionDisposition(input);
  switch (disposition) {
    case "open":
      return null;
    case "answered":
      return input.answer?.confirmedAt && input.answer.relayedBy
        ? {
            tone: "success",
            label: ASK_COPY.relayConfirmed(agent),
            disposition,
          }
        : { tone: "success", label: ASK_COPY.answeredByYou, disposition };
    case "relayed":
      return { tone: "ai", label: ASK_COPY.relayedBy(agent), disposition };
    case "awaiting_your_tap":
      return {
        tone: "warning",
        label: ASK_COPY.awaitingYourTap(agent),
        disposition,
      };
    case "withdrawn":
      return {
        tone: "textMuted",
        label: ASK_COPY.withdrawn(input.closed?.note),
        disposition,
      };
    case "closed_session_ended":
      return {
        tone: "textMuted",
        label: ASK_COPY.closedSessionEnded,
        disposition,
      };
  }
}

// ─── The card: one anatomy, one derivation ──────────────────────────────────

/**
 * An owed ask's FATE ON SILENCE (founder, 2026-10-26) — the sibling of
 * `proposalFate` (`../proposals/fate.ts`), on the same clock:
 *   `review_later`      — owed for more than `REVIEW_LATER_AFTER_DAYS`: out
 *                         of the headline count, kept in Review later. Never
 *                         expires.
 *   `ends_with_session` — a confirm / choose: the agent's own question,
 *                         retired `session_ended` when its session ends
 *                         (`completeFocusSession`).
 *   `until_decided`     — everything else (act / form / provide / free text):
 *                         the person's deliverable, owed until done.
 * An unreadable `owedSince` fails toward KEEPING, like `proposalFate`.
 */
export type AskFate =
  | { kind: "review_later"; since: string }
  | { kind: "ends_with_session" }
  | { kind: "until_decided" };

/** The slot fields the fate and the card read — structural, off `ExpectedOutput`. */
export interface AskCardSlot {
  label: string;
  kind?: string | null;
  owner?: string | null;
  blockedReason?: string | null;
  why?: string | null;
  ask?: Ask | null;
  owedSince?: string | null;
  askCause?: AskCause | null;
  criterionKey?: string | null;
  paramName?: string | null;
  /** What moves on the answer (`ExpectedOutput.unblocks`). */
  unblocks?: string | null;
  /** A relayed answer waiting for the person's tap — its own clock. */
  pendingRelay?: AskCardPendingRelay | null;
  /** The closing agent kept it owed past its session: it no longer ends with it. */
  keptOwedAt?: string | null;
  /** The person set it aside until then ("Later", `../needs-you/set-aside.ts`). */
  laterUntil?: string | null;
  /** The asking agent's user id (`ExpectedOutput.askedBy`). */
  askedBy?: string | null;
  /**
   * Its display name, resolved by the pod (`askedByName`). `askCardView`
   * names the asker from it when the caller passes no `askerName`.
   */
  askedByName?: string | null;
  /** Where it was asked (`ExpectedOutput.anchor`). */
  anchor?: SlotAnchor | null;
}

/**
 * A slot's `pendingRelay` as the card reads it: `PendingRelayedAnswer`,
 * every field optional, so a wire row that parsed only part of it still
 * draws what it has.
 */
export interface AskCardPendingRelay {
  text?: string | null;
  value?: AskAnswerValue | null;
  relayedBy?: string | null;
  quote?: string | null;
  relayedAt?: string | null;
}

/**
 * Since when the ask has waited on the person: the later of when it was owed
 * and when a relay last asked for their tap — a commitment relayed today is
 * fresh news, whatever the slot's age. Pure; `NaN` when neither is stamped.
 */
function askWaitingSince(
  slot: Pick<AskCardSlot, "owedSince" | "pendingRelay">
): number {
  const owed = slot.owedSince ? Date.parse(slot.owedSince) : NaN;
  const relayed = slot.pendingRelay?.relayedAt
    ? Date.parse(slot.pendingRelay.relayedAt)
    : NaN;
  if (Number.isFinite(owed) && Number.isFinite(relayed)) {
    return Math.max(owed, relayed);
  }
  return Number.isFinite(relayed) ? relayed : owed;
}

export function askFate(
  slot: AskCardSlot,
  now: Date | number = Date.now()
): AskFate {
  const owed = askWaitingSince(slot);
  const at = now instanceof Date ? now.getTime() : now;
  if (Number.isFinite(owed) && at > owed + REVIEW_LATER_AFTER_MS) {
    return {
      kind: "review_later",
      since: new Date(owed + REVIEW_LATER_AFTER_MS).toISOString(),
    };
  }
  return askEndsWithSession(slot)
    ? { kind: "ends_with_session" }
    : { kind: "until_decided" };
}

/**
 * Is this owed ask in Review later? The ONE predicate the needs-you count
 * and its list fold read (api `needs-you-union.ts`), so they cannot disagree.
 */
export function isAskReviewLater(
  slot: Pick<AskCardSlot, "owedSince" | "pendingRelay" | "laterUntil">,
  now: Date | number = Date.now()
): boolean {
  if (isSetAside(slot.laterUntil, now)) return true;
  return askFate({ label: "", ...slot }, now).kind === "review_later";
}

/**
 * What raised the ask when no agent did: the stamped cause, else the one the
 * slot's own server stamps prove (a criterion slot, a param slot). `null`
 * when nothing can be named — never a guessed cause.
 */
export function effectiveAskCause(slot: AskCardSlot): AskCause | null {
  if (slot.askCause) return slot.askCause;
  // A criterion cause IS "this was a criterion slot": its kind is that one declaration.
  if (slot.criterionKey) return { kind: CRITERION_SLOT_KIND };
  if (slot.paramName) return { kind: "param" };
  return null;
}

/** The machine verbs producers prefixed onto labels and prompts. */
const ASK_VERB_PREFIX = /^\s*(?:decide|answer|accept)\s*:\s*/i;

/** The text with any machine verb prefix ("Decide:", "Answer:", "Accept:") stripped. */
export function stripAskVerbPrefix(text: string): string {
  return text.replace(ASK_VERB_PREFIX, "").trim();
}

/** Case, punctuation, whitespace and verb prefix folded away — for dedupe only. */
function askCore(text: string | null | undefined): string {
  return stripAskVerbPrefix(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Does `text` say nothing `than` does not already say? Equal, or starting
 * with it, once case, punctuation, whitespace and verb prefix are folded.
 */
export function askTextRestates(text: string, than: string): boolean {
  const t = askCore(text);
  const h = askCore(than);
  return !!h && (t === h || t.startsWith(`${h} `));
}

/**
 * `text` minus the `than` it opens with, folded exactly as
 * {@link askTextRestates} folds (so "Pricing model: three tiers" loses
 * "pricing model"); "" when that is all it says; `text` itself when it does
 * not open with `than`.
 */
export function stripLeadingRestatement(text: string, than: string): string {
  if (!askTextRestates(text, than)) return text.trim();
  const body = stripAskVerbPrefix(text);
  const lead = askCore(than).split(" ").length;
  const words = [...body.matchAll(/[\p{L}\p{N}]+/gu)];
  const last = words[lead - 1];
  if (!last || last.index === undefined) return "";
  return body
    .slice(last.index + last[0].length)
    .replace(/^[\s.:;,—–-]+/, "")
    .trim();
}

/** One answer button: icon + tone + optional recommended mark + consequence. */
export interface AskCardAnswer {
  /** `yes` / `no` for a confirm, `askOptionKey` for a choose option. */
  key: string;
  label: string;
  /** One-line consequence of this answer, when the agent gave one. */
  description: string | null;
  recommended: boolean;
  /** `positive` = the affirmative answer, `neutral` = every other one. */
  tone: "positive" | "neutral";
  /** `check` / `x` for a confirm; a choose option's own icon, else null. */
  icon: string | null;
  /** A choose option's one fact to weigh before picking it (a warning mark). */
  caution?: string;
}

/**
 *   `agent` — a named agent asked; `sessionId` is the door (its session).
 *   `cause` — no agent asked: what did, as words + the cause's door.
 */
export type AskCardAsker =
  | { kind: "agent"; name: string; sessionId: string | null }
  | { kind: "cause"; cause: AskCause; label: string };

export interface AskCardView {
  /** The question, one line: a confirm's or a choice's prompt, a form's title, else the label, prefix stripped. */
  heading: string;
  /** The `why`, ONLY when it adds to the heading. Shown in full, never hover-only. */
  context: string | null;
  /** Who asked, as a named mark; `null` when nobody can be named. */
  asker: AskCardAsker | null;
  /** The passage it was asked on, a link back; absent when asked nowhere in particular. */
  about?: AskAbout;
  /**
   * Age + fate as ONE mark ("Asked 8d ago · Stays until you decide");
   * `spoken` is the same in full words, for a screen reader.
   */
  ageFate: {
    label: string;
    spoken: string;
    tone: UnitTone;
    fate: AskFate;
    /** The fate's words alone ("Stays until you decide"), for a host that shows the age apart. */
    fateLabel: string;
  };
  /**
   * When the answer is needed (`ask.answerBy`), as ONE mark: "Needed by
   * 17:00", "Needed in 40m" within the hour (the window that makes it P0 and
   * lets its push break through Focus, `NEEDS_YOU_DUE_SOON_MS`), "Overdue by
   * 12m" past it. `soon` is true inside that window or past it. `null` when the
   * ask names no readable time.
   */
  due: AskCardDue | null;
  /** What the answer will DO (`ask.consequence`), one line; `null` when the agent said nothing. */
  consequence: string | null;
  /** The answer buttons (confirm, choose); empty for every other mode. */
  answers: AskCardAnswer[];
  /** The collapsed note affordance. */
  note: { label: string };
  /**
   * REFUSE, offered on EVERY card whatever its mode (confirm, choose, form,
   * act, provide, or no ask): the answer door takes `{ type: "declined",
   * reason? }` for all of them (`./declined.ts`).
   */
  refuse: AskCardRefuse;
}

/** The Refuse door's words ({@link askCardView}). */
export interface AskCardRefuse {
  /** The button: "Refuse". */
  label: string;
  /** The optional reason field's label. */
  reasonLabel: string;
  /** What refusing does, one line. */
  consequence: string;
}

export interface AskCardDue {
  label: string;
  /** The same in full words, for a screen reader. */
  spoken: string;
  tone: UnitTone;
  /** Within the hour or past it: the ask is the person's top priority. */
  soon: boolean;
  /** `answerBy`, as given. */
  at: string;
}

/**
 * The deadline mark of an ask (`answerBy`), or null when it names no readable
 * instant. Past the hour, the time of day (with the date when it is not
 * today, in the device's zone); within it, the span; past it, how late.
 */
export function askCardDue(
  answerBy: unknown,
  now: Date | number = Date.now()
): AskCardDue | null {
  if (typeof answerBy !== "string") return null;
  const at = Date.parse(answerBy);
  if (!Number.isFinite(at)) return null;
  const nowMs = now instanceof Date ? now.getTime() : now;
  const left = at - nowMs;
  if (left <= 0) {
    return {
      label: ASK_COPY.overdueBy(ageSpan(-left)),
      spoken: ASK_COPY.overdueBy(ageSpanSpoken(-left)),
      tone: "error",
      soon: true,
      at: answerBy,
    };
  }
  if (left <= NEEDS_YOU_DUE_SOON_MS) {
    return {
      label: ASK_COPY.neededIn(ageSpan(left)),
      spoken: ASK_COPY.neededIn(ageSpanSpoken(left)),
      tone: "warning",
      soon: true,
      at: answerBy,
    };
  }
  const when = new Date(at);
  const time = when.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const today = when.toDateString() === new Date(nowMs).toDateString();
  const words = ASK_COPY.neededBy(
    today ? time : `${shortDate(answerBy)}, ${time}`
  );
  return {
    label: words,
    spoken: words,
    tone: "textSecondary",
    soon: false,
    at: answerBy,
  };
}

export interface AskCardViewOptions {
  /** The asker's display name, resolved by the pod (`askedByName`). */
  askerName?: string | null;
  /** The session the ask lives in — the asker mark's door. */
  sessionId?: string | null;
  now?: Date | number;
}

/**
 * THE ask card, derived ONCE for every surface (pod-admin, browser, relay,
 * push): heading, context, asker, age + fate, answers, note. A surface
 * arranges these; it never reads `slot.label` / `why` / `ask.prompt` for
 * display itself (pod-admin tripwire `ask-card-one-derivation`).
 *
 * The founder's complaint this answers (2026-10-26): the same question three
 * times, a fixed "It is waiting on your answer", an invented "An agent", and
 * Yes / No with no recommendation, icon or tone.
 */
export function askCardView(
  slot: AskCardSlot,
  opts: AskCardViewOptions = {}
): AskCardView {
  const ask = (effectiveSlotAsk(slot) as Ask | null) ?? null;
  const label = stripAskVerbPrefix(slot.label) || slot.label.trim();
  // The heading is the QUESTION the ask carries when it has one (a confirm's
  // or a choice's prompt, a form's title), the label otherwise (plan 25a50ba4 L2: the row
  // says what is asked, never only the slot's key).
  const prompt =
    ask?.mode === "form" ? ask.form.title?.trim() || "" : askPromptOf(ask);
  const heading = (prompt && stripAskVerbPrefix(prompt)) || label;

  const why = slot.why?.trim() || "";
  const context =
    why &&
    !askTextRestates(why, heading) &&
    !(prompt && askTextRestates(why, prompt))
      ? why
      : null;

  const name = opts.askerName?.trim() || slot.askedByName?.trim();
  const cause = name ? null : effectiveAskCause(slot);
  const asker: AskCardAsker | null = name
    ? { kind: "agent", name, sessionId: opts.sessionId ?? null }
    : cause
      ? {
          kind: "cause",
          cause,
          label: ASK_COPY.askCause(cause.kind, shortDate(cause.at)),
        }
      : null;

  const now = opts.now ?? Date.now();
  const nowMs = now instanceof Date ? now.getTime() : now;
  const fate = askFate(slot, now);
  // A proposal's fate words and tone (`FATE_COPY`, `FATE_TONE`): an ask
  // ending with its session is a session-bound draft's fate, said alike.
  const about = askAboutOf(slot.anchor);
  const fateWords =
    fate.kind === "review_later"
      ? FATE_COPY.reviewLater
      : fate.kind === "ends_with_session"
        ? FATE_COPY.endsWithSession
        : FATE_COPY.untilDecided;
  const owed = slot.owedSince ? Date.parse(slot.owedSince) : NaN;
  const asked = Number.isFinite(owed);
  const ageFate = {
    label: asked
      ? `${ASK_COPY.askedAgo(ageSpan(nowMs - owed))} · ${fateWords}`
      : fateWords,
    spoken: asked
      ? `${ASK_COPY.askedAgo(ageSpanSpoken(nowMs - owed))} · ${fateWords}`
      : fateWords,
    tone: FATE_TONE[
      fate.kind === "ends_with_session" ? "dies_with_session" : fate.kind
    ],
    fate,
    fateLabel: fateWords,
  };

  return {
    heading,
    context,
    asker,
    ...(about ? { about } : {}),
    ageFate,
    due: askCardDue(ask?.answerBy, now),
    consequence: ask?.consequence?.trim() || null,
    answers: askCardAnswers(ask),
    note: { label: ASK_COPY.addNote },
    refuse: {
      label: ASK_COPY.refuse,
      reasonLabel: ASK_COPY.refuseReason,
      consequence: ASK_COPY.refuseConsequence,
    },
  };
}

function askCardAnswers(ask: Ask | null): AskCardAnswer[] {
  if (ask?.mode === "confirm") {
    return [
      {
        key: ASK_CONFIRM_KEYS.yes,
        label: ask.yes?.label?.trim() || ASK_COPY.yes,
        description: ask.yes?.description?.trim() || null,
        recommended: ask.yes?.recommended === true,
        tone: "positive",
        icon: "check",
      },
      {
        key: ASK_CONFIRM_KEYS.no,
        label: ask.no?.label?.trim() || ASK_COPY.no,
        description: ask.no?.description?.trim() || null,
        recommended: ask.no?.recommended === true,
        tone: "neutral",
        icon: "x",
      },
    ];
  }
  if (ask?.mode === "choose") {
    return ask.options.map((o) => ({
      key: askOptionKey(o),
      label: o.label,
      description: o.description?.trim() || null,
      recommended: o.recommended === true,
      tone: "neutral" as const,
      icon: o.icon ?? null,
      ...(o.caution?.trim() ? { caution: o.caution.trim() } : {}),
    }));
  }
  return [];
}

// ─── One row → the card's slot ──────────────────────────────────────────────

/** The needs-you union's discriminator for an owed slot (`Signal.kind`). */
const OWED_SLOT_SIGNAL_KIND = "owed-slot";

/**
 * Any owed-slot-shaped row, by the names each one carries its fields under:
 * the stored slot (`ExpectedOutput`: `label`, `kind`, `owedSince`), the
 * needs-you signal (`kind: 'owed-slot'`, `title`, `slotKind`, `occurredAt`,
 * `by`), and the surfaces' projections of either (`expectedLabel`).
 */
export interface AskCardSlotSource {
  expectedLabel?: string | null;
  label?: string | null;
  title?: string | null;
  /** The slot's kind, or the signal's discriminator (`owed-slot`). */
  kind?: string | null;
  /** The slot's kind on a needs-you signal. */
  slotKind?: string | null;
  owner?: string | null;
  blockedReason?: string | null;
  why?: string | null;
  ask?: Ask | null;
  owedSince?: string | null;
  /** A needs-you signal's `occurredAt`: its slot's `owedSince`. */
  occurredAt?: string | Date | null;
  askCause?: AskCause | null;
  criterionKey?: string | null;
  paramName?: string | null;
  pendingRelay?: AskCardPendingRelay | null;
  keptOwedAt?: string | null;
  askedBy?: string | null;
  askedByName?: string | null;
  /** A needs-you signal's named asker (`Signal.by`). */
  by?: { id?: string | null; label?: string | null } | null;
  anchor?: SlotAnchor | null;
}

/**
 * THE adapter from any owed-slot row to {@link askCardView}'s slot. Every
 * field the card or its fate reads is carried, so no surface drops one by
 * hand-picking: a kept-owed confirm that read "Ends with the session", a slot
 * relayed today that read "In Review later", a param slot whose cause nobody
 * named were each a field one surface left out.
 *
 * On a needs-you signal (`kind: 'owed-slot'`) the slot's kind is `slotKind`,
 * its `owedSince` is the signal's `occurredAt`, and its asker is `by`.
 */
export function askCardSlotOf(row: AskCardSlotSource): AskCardSlot {
  const signal = row.kind === OWED_SLOT_SIGNAL_KIND;
  const occurred = signal ? row.occurredAt : null;
  const owedSince =
    row.owedSince ??
    (occurred instanceof Date ? occurred.toISOString() : (occurred ?? null));
  return {
    label: row.expectedLabel || row.label || row.title || "",
    kind: row.slotKind ?? (signal ? null : (row.kind ?? null)),
    owner: row.owner ?? null,
    blockedReason: row.blockedReason ?? null,
    why: row.why ?? null,
    ask: row.ask ?? null,
    owedSince,
    askCause: row.askCause ?? null,
    criterionKey: row.criterionKey ?? null,
    paramName: row.paramName ?? null,
    pendingRelay: row.pendingRelay ?? null,
    keptOwedAt: row.keptOwedAt ?? null,
    askedBy: row.askedBy ?? (signal ? (row.by?.id ?? null) : null),
    askedByName: row.askedByName ?? (signal ? (row.by?.label ?? null) : null),
    ...(row.anchor ? { anchor: row.anchor } : {}),
  };
}

// ─── A relay waiting for the person's tap ───────────────────────────────────

/** The slot fields {@link slotAwaitsTap} reads — structural. */
export interface AskTapSlot {
  owner?: string | null;
  status?: string | null;
  /** A projection's boolean for `status: 'done'`. */
  done?: boolean | null;
  retiredAt?: string | null;
  attestedAt?: string | null;
  pendingRelay?: AskCardPendingRelay | null;
}

/**
 * Does this slot wait for the person's tap on a relayed answer? The ONE
 * predicate for every surface: a pending relay on a slot that is still owed
 * ({@link askSlotStanding}). Owed, not "unanswered": a slot the agent re-asked
 * still carries its old answer, and the relay is for the new ask.
 *
 * An absent `owner` reads as the person's: the rows that omit it (a needs-you
 * signal, the owed read) list only slots owed to them. A slot handed back
 * (`owner: 'agent'`), done, attested or retired never waits for a tap.
 */
export function slotAwaitsTap(slot: AskTapSlot | null | undefined): boolean {
  if (!slot?.pendingRelay) return false;
  return (
    askSlotStanding({
      owner: slot.owner === "agent" ? "agent" : "human",
      status: slot.done ? "done" : (slot.status ?? null),
      retiredAt: slot.retiredAt ?? null,
      attestedAt: slot.attestedAt ?? null,
    }) === "owed"
  );
}

/** What Confirm records for a relay, drawn as the card's answer. */
export interface RelayRecordedAnswer {
  /** The answer as its button reads ("Yes", the option's label), else the recorded text. */
  label: string;
  /** The card's answer it is, when the ask offers it (its icon and tone). */
  answer: AskCardAnswer | null;
  /** The person's own words, verbatim (`ASK_COPY.youSaid`); null when none. */
  quote: string | null;
}

/**
 * The answer a relay's Confirm will record, to headline with the person's
 * quote under it. Read off `pendingRelay.value` against the card's own
 * answers (`askCardView(...).answers`), so a confirm reads its button's label
 * ("Ship it", not the stored "Yes"). Pass the slot's EFFECTIVE ask
 * (`effectiveSlotAsk`). Without a typed value it is the recorded text. `null`
 * when there is no relay, or nothing readable to say.
 */
export function relayRecordedAnswer(
  ask: Ask | null | undefined,
  pendingRelay: AskCardPendingRelay | null | undefined
): RelayRecordedAnswer | null {
  if (!pendingRelay) return null;
  const value = pendingRelay.value ?? null;
  const key =
    value?.type === "confirm"
      ? value.confirmed
        ? ASK_CONFIRM_KEYS.yes
        : ASK_CONFIRM_KEYS.no
      : value?.type === "chip"
        ? askOptionKey(value.chip)
        : null;
  const answer =
    key === null
      ? null
      : (askCardAnswers(ask ?? null).find((a) => a.key === key) ?? null);
  const label =
    answer?.label ||
    (value?.type === "confirm"
      ? value.confirmed
        ? ASK_COPY.yes
        : ASK_COPY.no
      : value?.type === "chip"
        ? value.chip.label.trim()
        : "") ||
    pendingRelay.text?.trim() ||
    "";
  if (!label) return null;
  return { label, answer, quote: pendingRelay.quote?.trim() || null };
}

// ─── A room question's Confirm ──────────────────────────────────────────────

/**
 * Which door a room question's Confirm uses, or `null` when it waits for no
 * tap. The rule every room draws (relay chat, browser room, pod-admin):
 *   `slot`     — a relayed answer waits on the question's slot: Confirm and
 *                "Not what I said" settle it through the slot answer door,
 *                by `expectedLabel` (`confirmRelayed` / `rejectRelayed`).
 *   `approval` — an open approval card (`confirmationId`): its Confirm is the
 *                card itself, a DOOR to it, never a Confirm pair drawn here.
 * Only a slot-backed question can hold a relay that waits (the relay door
 * records a slotless question's answer as routine), so a slotless question
 * that is not an approval card never draws a Confirm. An answered or closed
 * question waits for nothing.
 */
export type RoomQuestionConfirmDoor =
  | { kind: "slot"; expectedLabel: string }
  | { kind: "approval"; confirmationId: string };

export function roomQuestionConfirmDoor(
  meta: RoomPostMeta | null | undefined
): RoomQuestionConfirmDoor | null {
  if (meta?.kind !== "question") return null;
  const disposition = questionDisposition(meta);
  const slotLabel =
    typeof meta.slotLabel === "string" ? meta.slotLabel.trim() : "";
  if (disposition === "awaiting_your_tap") {
    return slotLabel ? { kind: "slot", expectedLabel: slotLabel } : null;
  }
  const confirmationId =
    typeof meta.confirmationId === "string" ? meta.confirmationId.trim() : "";
  if (disposition === "open" && confirmationId) {
    return { kind: "approval", confirmationId };
  }
  return null;
}
