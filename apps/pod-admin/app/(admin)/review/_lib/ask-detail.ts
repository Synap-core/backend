/**
 * An agent's question, shaped for Review's detail column — the view-model
 * the answer controls draw, and the exact calls they send.
 *
 * PURE. Every RULE comes from `@synap-core/types/ask`, the one the pod's
 * answer door and the desktop and phone apps apply: what the card SAYS
 * (`askCardView`: heading, context, asker, age + fate, the answers with
 * their recommendation and consequence, the note; no renderer here reads
 * the label, `why` or prompt for display), whether an answer fits
 * (`validateAnswerAgainstAsk`, which also sends an act to "I did this"),
 * what an act shows (`actView`) and the fingerprint the pod checks the
 * answer against (`askFingerprint`). What is left here is the
 * console's own arrangement: which controls a form field becomes, the
 * field-level hints a web form shows before a round trip, and the call shapes.
 *
 * The slot is read off the needs-you signal Review already holds (an
 * `owed-slot` carries its label, ask, why and the agent's claim), so the
 * detail never re-reads what the row was built from — and a refetch of that
 * one read is what tells the detail the question changed or moved on.
 */

import {
  ASK_COPY,
  type AskAbout,
  type SlotAnchor,
  actView,
  askNextTimeView,
  answerProvenanceMark,
  askCardSlotOf,
  askCardView,
  askFingerprint,
  askOptionForChip,
  chooseRecommendation,
  chooseTakesOwnAnswer,
  confirmTakesOwnAnswer,
  isRefusedAskField,
  relayRecordedAnswer,
  validateAnswerAgainstAsk,
  type Ask,
  type AnswerProvenanceMark,
  type AskCardAnswer,
  type AskCardAsker,
  type AskCardView,
  type AskCause,
  type AskAnswerValue,
  type AskLookedAtKind,
  type AskNextTimeView,
  type AskProvideKind,
  type AskProvideRef,
  type DynamicFormField,
  type AskCardPendingRelay,
  type PendingRelayedAnswer,
  PendingRelayedAnswerSchema,
} from "@synap-core/types/ask";
import {
  CRITERION_SLOT_KIND,
  isCriterionGradeAsk,
} from "@synap-core/types/focus-sessions";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";

// ─── The slot ────────────────────────────────────────────────────────────────

/** What an owed slot's needs-you signal says about the question (structural). */
export interface AskSlotSignal {
  kind: string;
  title: string;
  target?: { kind: string; id: string } | null;
  sessionTitle?: string | null;
  slotKind?: string | null;
  why?: string | null;
  claimedDone?: boolean | null;
  ask?: Ask | null;
  blockedReason?: string | null;
  /** When it became the person's (`owedSince`, the row's clock). */
  occurredAt?: string | Date | null;
  /** The agent that asked it, named by the pod (`Signal.by`). */
  by?: { id?: string; label: string } | null;
  /** What raised it when no agent did (`Signal.askCause`). */
  askCause?: AskCause | null;
  /** An agent relayed the person's answer from a chat; it waits for their tap. */
  pendingRelay?: AskCardPendingRelay | null;
  /** The closing agent kept it owed past its session (`Signal.keptOwedAt`). */
  keptOwedAt?: string | null;
  /** A param slot's param (`Signal.paramName`). */
  paramName?: string | null;
  /** The slot's stored ask version (`Signal.askVersion`; an embed's slot). */
  askVersion?: number | null;
  /** Where it was asked, and that object's title: only when the reader can read it. */
  slotAnchor?: SlotAnchor | null;
  slotAnchorTitle?: string | null;
}

/** One owed slot, as the detail reads it. */
export interface AskSlot {
  sessionId: string;
  /** The DECLARED label — the key every slot door matches on. */
  label: string;
  /**
   * The slot's own key, when the reader resolved the slot by key (an embed):
   * the doors take it where they take the label (`slotRefOf`), so a label two
   * slots share cannot send the answer to the other one.
   */
  slotKey?: string;
  sessionTitle: string | null;
  /** Null = no typed ask: a free-text answer, "I did this" or "Not mine". */
  ask: Ask | null;
  why: string | null;
  /** The agent says it produced this after all (unverified). */
  claimedDone: boolean;
  blockedReason: string | null;
  /** ISO; null when the pod could not date it. */
  owedSince: string | null;
  /** The asking agent's name, as the pod resolved it; null = unknown. */
  askerName: string | null;
  /** The asking agent's user id, when the pod named it. */
  askerId?: string | null;
  askCause: AskCause | null;
  /** A relayed answer waiting for the person's Confirm (a commitment). */
  pendingRelay?: PendingRelayedAnswer | null;
  keptOwedAt?: string | null;
  paramName?: string | null;
  /** The version of the question shown; absent when the slot stores none. */
  askVersion?: number;
  /** Where it was asked (`Signal.slotAnchor`); absent when asked nowhere in particular. */
  anchor?: SlotAnchor;
  /** The anchored object's title, as the pod named it for this reader. */
  anchorTitle?: string | null;
}

/**
 * The slot an `owed-slot` signal stands for, when Review can answer it here.
 * A criterion slot only when its ask IS the grade (Pass / Fail,
 * `isCriterionGradeAsk`): the answer door records that answer as the grade
 * (`gradeCriterionAsOwner`), so the person grades it here. Any other ask on a
 * criterion slot would mark the slot done while the verdict never moves, so it
 * opens where it is graded.
 */
export function askSlotOf(s: AskSlotSignal): AskSlot | null {
  if (s.kind !== "owed-slot" || s.target?.kind !== "session") return null;
  if (s.slotKind === CRITERION_SLOT_KIND && !isCriterionGradeAsk(s.ask)) {
    return null;
  }
  return {
    sessionId: s.target.id,
    label: s.title,
    sessionTitle: s.sessionTitle?.trim() || null,
    ask: s.ask ?? null,
    why: s.why?.trim() || null,
    claimedDone: s.claimedDone === true,
    blockedReason: s.blockedReason ?? null,
    owedSince: isoOf(s.occurredAt),
    askerName: s.by?.label?.trim() || null,
    askerId: s.by?.id ?? null,
    askCause: s.askCause ?? null,
    // The wire relay is the card's lenient read; Confirm needs the whole one.
    pendingRelay: s.pendingRelay
      ? (PendingRelayedAnswerSchema.safeParse(s.pendingRelay).data ?? null)
      : null,
    keptOwedAt: s.keptOwedAt ?? null,
    paramName: s.paramName ?? null,
    ...(typeof s.askVersion === "number" ? { askVersion: s.askVersion } : {}),
    ...(s.slotAnchor
      ? {
          anchor: s.slotAnchor,
          anchorTitle: s.slotAnchorTitle?.trim() || null,
        }
      : {}),
  };
}

function isoOf(at: string | Date | null | undefined): string | null {
  if (!at) return null;
  const t = (at instanceof Date ? at : new Date(at)).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/**
 * Has the question moved since the reader opened it? `changed` = the agent
 * re-asked (a different fingerprint or ask version — what the pod would refuse
 * as `ask_changed:`); `gone` = the slot is no longer owed by the reader.
 */
export type AskStaleness = "same" | "changed" | "gone";

export function askStaleness(
  seen: AskSlot,
  live: AskSlot | null | undefined
): AskStaleness {
  if (!live) return "gone";
  // A slot with no stored version is the pod's version 1.
  return askFingerprint(live.ask) === askFingerprint(seen.ask) &&
    (live.askVersion ?? 1) === (seen.askVersion ?? 1)
    ? "same"
    : "changed";
}

// ─── The view ────────────────────────────────────────────────────────────────

/** One thing the agent read before asking, named by the pod for the reader. */
export interface LookedAtItem {
  kind: AskLookedAtKind;
  id: string;
  label: string;
}

/** A choose option, as the card derives it (`AskCardAnswer`). */
export type ChooseOptionView = Pick<
  AskCardAnswer,
  "key" | "label" | "description" | "recommended" | "caution"
>;

/** The control a form field becomes. */
export type FormControl = "text" | "textarea" | "number" | "select" | "switch";

export interface FormFieldView {
  key: string;
  label: string;
  help: string | null;
  required: boolean;
  control: FormControl;
  /** The input's `type` for a `text` control. */
  inputType: "text" | "email" | "url" | "tel" | "date";
  /** A `select`'s choices (`constraints.enum`). */
  options: string[];
  min: number | null;
  max: number | null;
  pattern: string | null;
  /** The value it opens with (`DynamicFormField.initial`). */
  initial?: string | boolean;
}

export type AskControlView =
  /** Yes / No as the card draws them: icon, tone, recommended, consequence. */
  | { mode: "confirm"; answers: AskCardAnswer[]; allowOther: boolean }
  | {
      mode: "choose";
      options: ChooseOptionView[];
      /** The agent's recommended option, pre-selected; else nothing. */
      initialKey: string | null;
      allowOther: boolean;
      /**
       * `recommendation`: the ask opted in and it fits (`chooseRecommendation`):
       * the recommended option (`initialKey`) leads as the one primary action,
       * the others fold. `list`: the radio list.
       */
      presentation: "list" | "recommendation";
    }
  | {
      mode: "form";
      note: string | null;
      fields: FormFieldView[];
    }
  | {
      mode: "act";
      url: string | null;
      steps: string[];
      /** How it could be automated next time, when the agent said. */
      nextTime?: AskNextTimeView;
    }
  | {
      mode: "provide";
      kind: AskProvideKind;
      /** What it wants handed over, in words ("A secret: Stripe key"). */
      wants: string;
    }
  /** No typed ask: today's free text, "I did this" and "Not mine". */
  | { mode: "legacy" };

export interface AskView {
  /** The question, once (`askCardView`). */
  heading: string;
  /** The `why`, only when it adds to the heading. */
  context: string | null;
  /** Refuse, on every mode: its button, reason field and what it does. */
  refuse: AskCardView["refuse"];
  /** The asking agent (its session is the door), or the cause; null = unknown. */
  asker: AskCardAsker | null;
  /** Age + fate as one mark ("8d · Stays until you decide"). */
  ageFate: AskCardView["ageFate"];
  /** The collapsed note affordance's one label. */
  note: AskCardView["note"];
  claimedDone: boolean;
  /** The document (or thing) it was asked on; null = asked nowhere in particular. */
  about: AskAboutView | null;
  lookedAt: LookedAtItem[];
  control: AskControlView;
}

/** Where the question was asked, in words: the object's title and the passage. */
export interface AskAboutView {
  kind: "document" | "entity";
  id: string;
  /** The object's title; null = untitled (the line then names its kind). */
  title: string | null;
  /** The heading above it, else a clipped quote; null = none. */
  passage: string | null;
}

const ABOUT_QUOTE_MAX = 80;

function aboutViewOf(
  about: AskAbout | undefined,
  title: string | null | undefined
): AskAboutView | null {
  if (!about) return null;
  const quote = about.quote?.replace(/\s+/g, " ").trim() ?? "";
  const clipped =
    quote.length > ABOUT_QUOTE_MAX
      ? `${quote.slice(0, ABOUT_QUOTE_MAX).trimEnd()}…`
      : quote;
  return {
    kind: about.kind,
    id: about.id,
    title: title?.trim() || null,
    // An entity's "heading" is a field key: not a thing to read aloud.
    passage:
      about.kind === "document"
        ? about.heading?.trim() || clipped || null
        : null,
  };
}

const NUMBER_TYPES = new Set(["number", "currency", "rating", "integer"]);
const TEXTAREA_TYPES = new Set([
  "long_text",
  "textarea",
  "rich_text",
  "markdown",
]);
const INPUT_TYPES: Record<string, FormFieldView["inputType"]> = {
  email: "email",
  url: "url",
  phone: "tel",
  date: "date",
};

function fieldView(f: DynamicFormField): FormFieldView {
  const options = f.constraints?.enum ?? [];
  const control: FormControl =
    f.type === "boolean"
      ? "switch"
      : options.length > 0
        ? "select"
        : NUMBER_TYPES.has(f.type)
          ? "number"
          : TEXTAREA_TYPES.has(f.type)
            ? "textarea"
            : "text";
  return {
    key: f.key,
    label: f.label.trim() || f.key,
    help: f.help?.trim() || null,
    required: f.required === true,
    control,
    inputType: INPUT_TYPES[f.type] ?? "text",
    options,
    min: f.constraints?.min ?? null,
    max: f.constraints?.max ?? null,
    pattern: f.constraints?.pattern ?? null,
    ...(f.initial === undefined
      ? {}
      : {
          initial:
            control === "switch" ? f.initial === true : String(f.initial),
        }),
  };
}

function provideWants(ask: Extract<Ask, { mode: "provide" }>): string {
  const p = ask.provide;
  switch (p.kind) {
    case "secret":
      return `A secret: ${p.name}`;
    case "connection":
      return `A connection to ${resolveServiceName(p.service)}`;
    case "file":
      return p.accept?.length ? `A file (${p.accept.join(", ")})` : "A file";
  }
}

function controlOf(ask: Ask | null, card: AskCardView): AskControlView {
  if (!ask) return { mode: "legacy" };
  switch (ask.mode) {
    case "confirm":
      // The pod's rule, not the flag alone: open unless closed.
      return {
        mode: "confirm",
        answers: card.answers,
        allowOther: confirmTakesOwnAnswer(ask),
      };
    case "choose": {
      const options = card.answers.map(
        ({ key, label, description, recommended, caution }) => ({
          key,
          label,
          description,
          recommended,
          // A risky option keeps its caution, so the control can mark it.
          ...(caution ? { caution } : {}),
        })
      );
      return {
        mode: "choose",
        options,
        initialKey: options.find((o) => o.recommended)?.key ?? null,
        // The pod's rule, not the flag alone: open unless closed.
        allowOther: chooseTakesOwnAnswer(ask),
        presentation: chooseRecommendation(ask) ? "recommendation" : "list",
      };
    }
    case "form":
      return {
        mode: "form",
        // Its title is the card's heading (`askCardView`), said once.
        note: ask.form.note?.trim() || null,
        // The parse already dropped credential fields; a form is never where a
        // secret is typed, so the console drops any that slipped through too.
        fields: ask.form.fields
          .filter((f) => !isRefusedAskField(f))
          .map(fieldView),
      };
    case "act": {
      const act = actView(ask);
      const nextTime = askNextTimeView(ask);
      return {
        mode: "act",
        url: act?.url ?? null,
        steps: act?.steps ?? [],
        ...(nextTime ? { nextTime } : {}),
      };
    }
    case "provide":
      return {
        mode: "provide",
        kind: ask.provide.kind,
        wants: provideWants(ask),
      };
  }
}

export function askView(slot: AskSlot, now: number = Date.now()): AskView {
  const refs = (slot.ask?.lookedAt ?? []) as ReadonlyArray<{
    kind: AskLookedAtKind;
    id: string;
    title?: string;
  }>;
  const card = askCardView(
    askCardSlotOf({
      ...slot,
      askedBy: slot.askerId,
      askedByName: slot.askerName,
    }),
    { sessionId: slot.sessionId, now }
  );
  return {
    heading: card.heading,
    context: card.context,
    refuse: card.refuse,
    asker: card.asker,
    ageFate: card.ageFate,
    note: card.note,
    claimedDone: slot.claimedDone,
    about: aboutViewOf(card.about, slot.anchorTitle),
    lookedAt: refs.map((r) => ({
      kind: r.kind,
      id: r.id,
      // The pod resolved the name through the reader's own access floor; an
      // agent's title never reaches here.
      label: r.title?.trim() || resolveObjectNoun(r.kind),
    })),
    control: controlOf(slot.ask, card),
  };
}

// ─── Form values ─────────────────────────────────────────────────────────────

/** What the form holds while it is being filled. */
export type FormDraft = Record<string, string | boolean>;

/** Every field at the value it opens with, else empty (a switch starts off). */
export function initialFormDraft(fields: readonly FormFieldView[]): FormDraft {
  return Object.fromEntries(
    fields.map((f) => [
      f.key,
      f.initial ?? (f.control === "switch" ? false : ""),
    ])
  );
}

function blank(v: string | boolean | undefined): boolean {
  return v === undefined || (typeof v === "string" && v.trim() === "");
}

function safePattern(pattern: string): RegExp | null {
  try {
    return new RegExp(`^(?:${pattern})$`);
  } catch {
    return null;
  }
}

/**
 * The hints a field shows before anything is sent — required, a number's
 * bounds, a text's pattern. The pod's own rule still decides
 * (`validateAnswerAgainstAsk`); these only save a round trip. Keyed by field.
 */
export function formFieldErrors(
  fields: readonly FormFieldView[],
  draft: FormDraft
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const v = draft[f.key];
    if (blank(v)) {
      if (f.required && f.control !== "switch") errors[f.key] = "Required.";
      continue;
    }
    if (f.control === "number") {
      const n = Number(v);
      if (!Number.isFinite(n)) errors[f.key] = "Enter a number.";
      else if (f.min !== null && n < f.min)
        errors[f.key] = `At least ${f.min}.`;
      else if (f.max !== null && n > f.max) errors[f.key] = `At most ${f.max}.`;
    } else if (typeof v === "string" && f.pattern) {
      const re = safePattern(f.pattern);
      if (re && !re.test(v.trim()))
        errors[f.key] = "Not in the expected format.";
    }
  }
  return errors;
}

/** The values the pod receives: blanks left out, numbers as numbers. */
export function formAnswerValues(
  fields: readonly FormFieldView[],
  draft: FormDraft
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = draft[f.key];
    if (blank(v)) continue;
    out[f.key] =
      f.control === "number" ? Number(v) : typeof v === "string" ? v.trim() : v;
  }
  return out;
}

// ─── The calls ───────────────────────────────────────────────────────────────

/** "Something else…" in a choose — never an option key (keys are the agent's values). */
export const OTHER_KEY = "\u0000other";

/** What the reader chose, before it is checked. */
export type AskDraft =
  | { type: "confirm"; confirmed: boolean; note?: string }
  /** `note`: the person's details riding with a picked option. */
  | { type: "choose"; key: string; other?: string; note?: string }
  | { type: "form"; draft: FormDraft }
  /** A reference to what is handed over — a vault secret, a connection, a file. */
  | { type: "provide"; ref: AskProvideRef }
  /** A slot with no typed ask: the answer in words. */
  | { type: "text"; text: string }
  /**
   * REFUSE, offered on every mode (`askCardView(...).refuse`): the person's
   * no, with the reason the agent reads (`{ type: "declined" }`).
   */
  | { type: "declined"; reason?: string };

/** `focusSessions.answerOutput`'s input. */
export interface AnswerCall {
  sessionId: string;
  expectedLabel: string;
  text?: string;
  value: AskAnswerValue;
  askFingerprint: string;
  /** The version shown; omitted when unknown, so the pod leaves it unchecked. */
  askVersion?: number;
  /** A secret answer: the agent the person was told will read it. */
  expectedGranteeId?: string;
  /** A secret answer: one read or this session (the person's pick). */
  secretUses?: "once" | "session";
}

/** `attestOutput` / `askAboutSlot` input: the slot, and the ask the reader saw. */
export interface SlotCall {
  sessionId: string;
  expectedLabel: string;
  askFingerprint: string;
  askVersion: number;
}

export type AnswerCallResult =
  | { ok: true; call: AnswerCall }
  | { ok: false; message: string; fieldErrors?: Record<string, string> };

function valueOf(
  slot: AskSlot,
  draft: AskDraft
):
  | { ok: true; value: AskAnswerValue; text?: string }
  | { ok: false; message: string; fieldErrors?: Record<string, string> } {
  const ask = slot.ask;
  switch (draft.type) {
    case "confirm":
      return {
        ok: true,
        value: { type: "confirm", confirmed: draft.confirmed },
        text: draft.note?.trim() || undefined,
      };
    case "choose": {
      if (draft.key === OTHER_KEY) {
        return {
          ok: true,
          value: { type: "text" },
          text: draft.other?.trim() || undefined,
        };
      }
      const option = askOptionForChip(ask, { value: draft.key });
      return option
        ? {
            ok: true,
            value: { type: "chip", chip: option },
            text: draft.note?.trim() || undefined,
          }
        : { ok: false, message: "Pick one of the offered options." };
    }
    case "form": {
      if (ask?.mode !== "form") {
        return { ok: false, message: "This ask takes the form's values." };
      }
      const fields = ask.form.fields
        .filter((f) => !isRefusedAskField(f))
        .map(fieldView);
      const fieldErrors = formFieldErrors(fields, draft.draft);
      if (Object.keys(fieldErrors).length > 0) {
        return {
          ok: false,
          message: "Check the highlighted fields.",
          fieldErrors,
        };
      }
      return {
        ok: true,
        value: { type: "form", values: formAnswerValues(fields, draft.draft) },
      };
    }
    case "text":
      return {
        ok: true,
        value: { type: "text" },
        text: draft.text.trim() || undefined,
      };
    case "provide":
      return { ok: true, value: { type: "provide", ref: draft.ref } };
    case "declined": {
      const reason = draft.reason?.trim();
      return {
        ok: true,
        value: reason ? { type: "declined", reason } : { type: "declined" },
      };
    }
  }
}

/**
 * The `answerOutput` call for a draft — checked first with the pod's own rule,
 * so the console never sends what the pod would refuse, and carrying the
 * fingerprint of the ask the reader SAW, so an ask the agent changed
 * underneath is refused as stale instead of answered blind.
 */
/** What every slot door is sent to name the slot: its key when held, else its label. */
export function slotRefOf(slot: Pick<AskSlot, "label" | "slotKey">): string {
  return slot.slotKey ?? slot.label;
}

/**
 * A door's refusal quotes the slot by what it was sent (`"ship-it"`). When the
 * slot was addressed by its key, say its label, which is what the reader knows.
 */
export function withSlotLabel(
  message: string,
  slot: Pick<AskSlot, "label" | "slotKey">
): string {
  return slot.slotKey && slot.slotKey !== slot.label
    ? message.split(`"${slot.slotKey}"`).join(`"${slot.label}"`)
    : message;
}

/**
 * The version of the question the reader saw. A slot never revised stores no
 * version and the pod reads it as 1 (answer-slot / session-answer:
 * `stored.askVersion ?? 1`), so an unstamped slot sends 1: a revision after
 * the read is then refused instead of answering the new question unseen. Pod
 * admin ships with the pod, so the projection always carries a stored version.
 */
function seenVersion(slot: Pick<AskSlot, "askVersion">): {
  askVersion: number;
} {
  return { askVersion: slot.askVersion ?? 1 };
}

export function answerCall(slot: AskSlot, draft: AskDraft): AnswerCallResult {
  const built = valueOf(slot, draft);
  if (!built.ok) return built;
  const checked = validateAnswerAgainstAsk(slot.ask, built.value, built.text);
  if (!checked.ok) return { ok: false, message: checked.message };
  return {
    ok: true,
    call: {
      sessionId: slot.sessionId,
      expectedLabel: slotRefOf(slot),
      value: checked.value,
      ...(built.text ? { text: built.text } : {}),
      askFingerprint: askFingerprint(slot.ask),
      ...seenVersion(slot),
    },
  };
}

export function slotCall(slot: AskSlot): SlotCall {
  return {
    sessionId: slot.sessionId,
    expectedLabel: slotRefOf(slot),
    askFingerprint: askFingerprint(slot.ask),
    ...seenVersion(slot),
  };
}

/** `unblockOutput` input ("Not mine"): the slot, at the version the reader saw. */
export function handBackCall(
  slot: AskSlot
): Pick<SlotCall, "sessionId" | "expectedLabel" | "askVersion"> {
  return {
    sessionId: slot.sessionId,
    expectedLabel: slotRefOf(slot),
    ...seenVersion(slot),
  };
}

// ─── A relayed answer, waiting for the person's tap ─────────────────────────

/**
 * The waiting relay as the detail draws it: the shared mark, the answer
 * Confirm records (`relayRecordedAnswer`) as the headline, and the person's
 * own words under it.
 */
export interface RelayWaitingView {
  mark: AnswerProvenanceMark;
  /** What Confirm records, as the answer's button reads; null when unreadable. */
  recorded: string | null;
  /** `ASK_COPY.youSaid`: their quote, when the agent carried it. */
  said: string | null;
}

/**
 * The relay waiting on this slot, or null. The relaying agent is named only
 * when it is the agent that asked (the one name the signal carries); another
 * relayer reads unnamed, never as the asker.
 */
export function relayWaitingView(slot: AskSlot): RelayWaitingView | null {
  const relay = slot.pendingRelay;
  if (!relay) return null;
  const agent =
    slot.askerId && relay.relayedBy === slot.askerId ? slot.askerName : null;
  const mark = answerProvenanceMark({ pendingRelay: relay }, { agent });
  if (!mark) return null;
  const recorded = relayRecordedAnswer(slot.ask, relay);
  return {
    mark,
    recorded: recorded?.label ?? null,
    said: recorded?.quote ? ASK_COPY.youSaid(recorded.quote) : null,
  };
}

/** `answerOutput` input for Confirm (the relay becomes the person's answer) or "Not what I said". */
export type RelayCall = {
  sessionId: string;
  expectedLabel: string;
  askVersion?: number;
} & ({ confirmRelayed: true } | { rejectRelayed: true });

export function relayCall(slot: AskSlot, act: "confirm" | "reject"): RelayCall {
  const at = {
    sessionId: slot.sessionId,
    expectedLabel: slotRefOf(slot),
    ...seenVersion(slot),
  };
  return act === "confirm"
    ? { ...at, confirmRelayed: true }
    : { ...at, rejectRelayed: true };
}

// ─── After an answer ─────────────────────────────────────────────────────────

/** The row focus moves to once one is answered: the next, else the previous. */
export function nextRowKey(
  keys: readonly string[],
  answered: string
): string | null {
  const i = keys.indexOf(answered);
  if (i < 0) return keys[0] ?? null;
  return keys[i + 1] ?? keys[i - 1] ?? null;
}
