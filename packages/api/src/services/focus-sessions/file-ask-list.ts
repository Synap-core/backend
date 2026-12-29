/**
 * THE QUESTION DOOR's step for slot-list writers (plan b4e8769a §11.4, A3).
 * Pure, and imports no door: the writers (`blockExpectedOutput`,
 * `applyOutputMutations`, `createFocusSession`…) import it without a cycle.
 * The door itself, and why it has two entrances: `./file-ask.ts`.
 */

import type { ExpectedOutput } from "@synap/playbooks";
import {
  askPromptOf,
  askCauseKeyOf,
  isDeclinedAnswer,
  normalizeAskSubjectKey,
  type Ask,
} from "@synap-core/types/ask";
import {
  ASK_OPEN_PER_SESSION_CAP,
  ASK_PER_AGENT_PER_DAY_CAP,
  askEnvelopeProblems,
  FILE_ASK_REFUSAL_FIX,
  type FileAskRefusalCode,
} from "@synap-core/types/ask/envelope";
import { parseWaitUntil, type WaitTarget } from "@synap-core/types/waits";
import {
  posedBy,
  reposedIn,
  stampAskProvenance,
  type AskProvenance,
} from "./slot-asked-event.js";
import { isCommitmentSlot, type PodStakesFacts } from "./ask-stakes.js";
import { isFoldedHidden, stripMoreLine } from "@synap-core/types/needs-you";
import { CRITERION_SLOT_KIND } from "@synap-core/types/focus-sessions";

/**
 * Every producer that writes a slot list which can hand a question to the
 * person, by name. Each name is used at exactly one call site of
 * {@link fileAskList} (tripwire `ask-one-door`).
 */
export const FILE_ASK_DOORS = [
  /** `blockExpectedOutput`: the one targeted hand-over (`fileAsk`, ./file-ask.ts). */
  "block",
  /** `applyOutputMutations`: MCP / tRPC / Hub `update_session` items, `ask_person`, a document's asks, the approval executor's patch. */
  "output_mutations",
  /** `createFocusSession`: the caller's own declared slots. */
  "session_start",
  /** `createFocusSession`: the playbook's deliverables and its missing parameters. */
  "session_start_playbook",
  /** Hub `PATCH /focus-sessions/:id`: the wholesale list. */
  "hub_patch",
  /** tRPC `focusSessions.update`: the person's own wholesale list. */
  "person_update",
  /** tRPC `focusSessions.update`: the person's list beside a governed patch. */
  "person_update_governed",
  /** The approval executor: a session created by an approved proposal. */
  "proposal_start",
  /** `followPlaybook`: the playbook's deliverables, stage slots and missing parameters. */
  "follow_playbook",
  /** The playbook run funnel's missing parameters. */
  "playbook_run",
  /** An external agent's missing parameter. */
  "external_agent_param",
  /** An external agent's approval card. */
  "external_agent_approval",
  /** A proposed decision's question (the decision-ask reactor). */
  "decision_reactor",
  /** A criterion's grade, declared up front. */
  "criterion_grade",
  /** A criterion's grade, brought by the answer to a question that named it. */
  "criterion_question",
  /** Pod care's card (a disk filling up). */
  "pod_care",
  /** The agent-template self-heal's card. */
  "agent_template",
] as const;
export type FileAskDoor = (typeof FILE_ASK_DOORS)[number];

/**
 * What a writer has already READ for its write, handed to the step: the step
 * is pure and never queries. A4's checks before filing (the same subject key
 * within 30 days, an open decision on the same subject) read what they need
 * ONCE per write, the writer doing it (under its lock, or in one batched read
 * before it), and add their fields here. Absent: nothing was read, and a
 * check that needs it files the question as asked.
 */
export interface FileAskContext {
  /** The clock of the write (the envelope's clock rules, A4's windows). */
  now?: Date;
  /** The session's stored run params (`metadata.params`): check 1b. */
  sessionParams?: Readonly<Record<string, unknown>>;
  /** `decisionStatus` of each decision a question's `ref` names: check 1c. */
  decisionStatuses?: ReadonlyMap<string, string>;
  /** The properties of each entity a question's `ref` names: check 2. */
  entityProperties?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /**
   * The entities of {@link entityProperties} an AGENT wrote (created by an
   * agent principal): check 2 says so when it reports their values.
   */
  entityWrittenByAgent?: ReadonlySet<string>;
  /**
   * How many questions this agent already asked today (A5): the day cap of
   * the fold. Absent: only the session cap applies.
   */
  askedTodayByAgent?: number;
  /** The session the write files on (a question never matches its own slot). */
  sessionId?: string;
  /**
   * The owner's questions under the subject keys this write poses, from any
   * of their sessions touched in the last 30 days: checks 1a and 4.
   */
  subjectQuestions?: ReadonlyArray<SubjectQuestion>;
  /**
   * The `resolvesWhen` the door vetted for a question and stamps after this
   * step (`askLife`), by normalized label: check 3 reads it when the slot
   * does not carry one yet.
   */
  resolvesWhenByLabel?: ReadonlyMap<string, { moves: string }>;
  /**
   * The pod's facts that force a commitment (`readPodStakesFacts`): a pending
   * plan/deploy gate, a pending human-only move on what a question is about
   * (review of #2014, F5). Absent: only what the slot itself shows (its ask,
   * a gate cause) raises its stakes.
   */
  podFacts?: PodStakesFacts;
  /**
   * The asking key's ONE open access request (`access_requests`, the one
   * writer `fileAccessRequest`), read when a posed slot is blocked on a
   * `permission`: check 0 folds the slot into it. Absent: no key, or no open
   * request, and the question is filed as asked.
   */
  openAccessRequestId?: string;
  /** Permission questions of this write that keep their own card. */
  keepOwnCard?: ReadonlySet<string>;
  /**
   * The same person's open asks with a cause (`askCauseKeyOf`) in their other
   * sessions, oldest first, each one a card they see: check 1d joins one.
   */
  openAsks?: ReadonlyArray<SubjectQuestion>;
}

/**
 * Is this question a COMMITMENT for the checks (F5): its EFFECTIVE stakes,
 * the asker's raised by the pod's facts, never the ask alone. A commitment
 * is never answered from the pod, parked or folded. Pure.
 */
const isCommitment = (slot: ExpectedOutput, context: FileAskContext) =>
  isCommitmentSlot(slot, context.podFacts);

/**
 * Check 3's machine facts, read through THE until grammar (`parseWaitUntil`,
 * tripwire `wait-until-one-grammar`): a PR, a thing (entity) or a proposal
 * moving. Never a date, an answer or another wait on the person.
 */
const isMachineFact = (t: WaitTarget | null): boolean =>
  (t?.kind === "fact" && t.ref.kind === "pr") ||
  // `proposal:` classifies as a wait (its decision), `entity:` as a subject.
  (t?.kind === "wait" && t.ref.kind === "proposal") ||
  (t?.kind === "subject" && t.subjectType === "entity");

/** One stored question of the owner, where it lives. */
export interface SubjectQuestion {
  sessionId: string;
  /** Its slot key in that session. */
  key: string;
  slot: ExpectedOutput;
}

/** An earlier answer is reused only this recently (1a). */
export const SAME_SUBJECT_WINDOW_DAYS = 30;

/**
 * Why a question was not put to the person (plan b4e8769a §11.4, A4): the
 * pod already knew. Each is the person's own earlier word or a fact on file,
 * never an answer the pod made up.
 */
export type AskAnsweredFrom =
  "session_params" | "decision" | "pod_state" | "same_subject";

/** The decision statuses that answer a question about the decision (1c). */
const DECIDED_STATUSES: ReadonlySet<string> = new Set(["accepted", "rejected"]);

/** A value that says something (not null, not blank, not an empty list). */
function isSet(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/** The question retired as answered, with the receipt of what answered it. */
function answeredBy(
  slot: ExpectedOutput,
  ref: string,
  to: string,
  at: string
): ExpectedOutput {
  return {
    ...slot,
    retiredAt: at,
    retiredReason: "answered_elsewhere",
    resolvedBy: { ref, eventId: null, at, to },
  };
}

/** Normalized words, for comparing two option sets. */
const norm = (t: unknown) =>
  typeof t === "string" ? t.trim().toLowerCase() : "";

/**
 * "The same question asked the same way" (1a): the same mode and the same
 * choices (a choose's option labels, a form's field keys; a confirm has
 * none). An act or a provide is never reused: doing it, or a secret, is not
 * an answer that carries over. Pure.
 */
function sameAskShape(a: Ask, b: Ask): boolean {
  if (a.mode !== b.mode) return false;
  const set = (xs: string[]) => [...new Set(xs)].sort().join("\u0000");
  if (a.mode === "confirm") return true;
  if (a.mode === "choose" && b.mode === "choose")
    return (
      set(a.options.map((o) => norm(o.label))) ===
      set(b.options.map((o) => norm(o.label)))
    );
  if (a.mode === "form" && b.mode === "form")
    return (
      set(a.form.fields.map((f) => f.key)) ===
      set(b.form.fields.map((f) => f.key))
    );
  return false;
}

/** The object a slot's `ref` names, or null. */
const refIdOf = (o: ExpectedOutput): string | null =>
  o.ref && "id" in o.ref && typeof o.ref.id === "string" ? o.ref.id : null;

/**
 * "The same question" (1a): the same words (normalized label), or the same
 * object named by both `ref`s. Pure.
 */
function sameQuestion(a: ExpectedOutput, b: ExpectedOutput): boolean {
  if (norm(a.label) && norm(a.label) === norm(b.label)) return true;
  const ra = refIdOf(a);
  return ra !== null && ra === refIdOf(b);
}

/**
 * 1a, on a ROUTINE question that names a `subjectKey` (lead decisions, 14
 * Dec): the person answered THE SAME question within 30 days: the same
 * subject key, asked the same way (mode and option set), and the same
 * question (the same words, or the same object named by `ref`): "Deploy to
 * EU staging?" never answers "Deploy to EU prod?". Answered there; the
 * earlier answer is never written as this one's (the receipt points at it).
 */
function checkSameSubject(
  slot: ExpectedOutput,
  ask: Ask,
  context: FileAskContext,
  at: string
): ExpectedOutput {
  const key = slot.subjectKey;
  if (!key || !context.subjectQuestions?.length) return slot;
  if (isCommitment(slot, context)) return slot;
  const nowMs = Date.parse(at);
  const since = nowMs - SAME_SUBJECT_WINDOW_DAYS * 86_400_000;
  const same = context.subjectQuestions.filter(
    (q) =>
      typeof q.slot.subjectKey === "string" &&
      normalizeAskSubjectKey(q.slot.subjectKey) ===
        normalizeAskSubjectKey(key) &&
      // Never its own slot (an agent re-posing its question means it).
      !(
        q.sessionId === context.sessionId &&
        (q.key === slot.key || norm(q.slot.label) === norm(slot.label))
      )
  );
  const answered = same
    .filter((q) => {
      const a = q.slot.answer;
      if (!a || isDeclinedAnswer(a)) return false;
      const when = Date.parse(String(a.answeredAt ?? ""));
      const was = q.slot.ask as Ask | undefined;
      return (
        Number.isFinite(when) &&
        when >= since &&
        when <= nowMs &&
        !!was &&
        sameAskShape(ask, was) &&
        sameQuestion(slot, q.slot)
      );
    })
    .sort(
      (x, y) =>
        Date.parse(String(y.slot.answer!.answeredAt)) -
        Date.parse(String(x.slot.answer!.answeredAt))
    );
  const reuse = answered[0];
  if (reuse) {
    return answeredBy(
      slot,
      `answer:${reuse.sessionId}/${reuse.key}`,
      "answered",
      at
    );
  }
  return slot;
}

/**
 * THE CHECKS BEFORE FILING, on one newly posed question (A4). Deterministic
 * and conservative: a check that is not sure files the question as asked
 * (a wrong check costs at most one extra question).
 *   1b. a playbook-param question whose value the session already holds;
 *   1c. a confirm whose `ref` is a decision already accepted or rejected;
 *   2.  a ROUTINE form whose fields name properties already set on the
 *       entity its `ref` names: those fields are dropped, and the question is
 *       answered when none is left.
 * Pure: everything it reads is in `context`.
 */
function checkOne(
  slot: ExpectedOutput,
  context: FileAskContext,
  at: string
): ExpectedOutput {
  const folded = foldIntoAccessRequest(slot, context, at);
  if (folded !== slot) return folded;
  const param = (slot as { paramName?: unknown }).paramName;
  if (
    typeof param === "string" &&
    context.sessionParams &&
    isSet(context.sessionParams[param])
  ) {
    return answeredBy(slot, `param:${param}`, "given", at);
  }
  const refId =
    slot.ref && "id" in slot.ref && typeof slot.ref.id === "string"
      ? slot.ref.id
      : null;
  const ask = slot.ask as Ask | undefined;
  // A commitment is never answered from the pod (review of #1941, item 3):
  // accepting a decision is not approving a deploy.
  if (refId && ask?.mode === "confirm" && !isCommitment(slot, context)) {
    const status = context.decisionStatuses?.get(refId);
    if (status && DECIDED_STATUSES.has(status)) {
      return answeredBy(slot, `decision:${refId}`, status, at);
    }
  }
  if (refId && ask?.mode === "form" && !isCommitment(slot, context)) {
    const props = context.entityProperties?.get(refId);
    if (props) {
      const onFile = new Set(formFieldsOnFile(slot, context).map((f) => f.key));
      const left = ask.form.fields.filter((f) => !onFile.has(f.key));
      if (left.length === 0) {
        return answeredBy(slot, `entity:${refId}`, "set", at);
      }
      if (left.length < ask.form.fields.length) {
        return {
          ...slot,
          ask: { ...ask, form: { ...ask.form, fields: left } },
        } as ExpectedOutput;
      }
    }
  }
  if (!ask) return slot;
  const reused = checkSameSubject(slot, ask, context, at);
  if (reused !== slot) return reused;
  const joined = joinOpenAsk(slot, context, at);
  if (joined !== slot) return joined;
  return parkOnMachineFact(slot, context, at);
}

/**
 * CHECK 1d, ONE CARD PER CAUSE (plan aad5dabc S4): another session of the same
 * person already asks for the same thing. This ask is stored retired `merged`,
 * naming that first ask; what the person does there settles both, and it comes
 * back as a card if the first ends undone (`./merged-asks.ts`). Never a
 * commitment. Pure.
 */
function joinOpenAsk(
  slot: ExpectedOutput,
  context: FileAskContext,
  at: string
): ExpectedOutput {
  const cause = askCauseKeyOf(slot);
  if (!cause || isCommitment(slot, context)) return slot;
  const first = context.openAsks?.find(
    (q) => q.sessionId !== context.sessionId && askCauseKeyOf(q.slot) === cause
  );
  return first
    ? {
        ...slot,
        retiredAt: at,
        retiredReason: "merged",
        mergedInto: { sessionId: first.sessionId, key: first.key },
      }
    : slot;
}

/** The asks this write merged into another session's (check 1d). Pure. */
export function mergedIntoOpenAskBeforeFiling(
  before: readonly ExpectedOutput[],
  after: readonly ExpectedOutput[]
): Array<{ label: string; into: { sessionId: string; key: string } }> {
  const mergedInto = (o: ExpectedOutput) =>
    o?.retiredReason === "merged" ? o.mergedInto : undefined;
  const was = new Set(before.filter(mergedInto).map((o) => o.label));
  return after.flatMap((o) => {
    const into = mergedInto(o);
    return into && !was.has(o.label) ? [{ label: o.label, into }] : [];
  });
}

/** What the door says for {@link mergedIntoOpenAskBeforeFiling}. */
export function mergedIntoOpenAskMessage(q: {
  label: string;
  into: { sessionId: string; key: string };
}): string {
  return `"${q.label}" was not handed to the person a second time: another of their sessions already asks for the same thing (session ${q.into.sessionId}, "${q.into.key}"), and that is their one card for it. When they do it, this question is settled too and this session's agent is woken; if that one ends undone, this one becomes the card. Do not ask again. A pause must wait on that one (hold.until moves "answer:${q.into.sessionId}/${q.into.key}"), never on this question.`;
}

/** The receipt ref of a question folded into an access request. */
export const ACCESS_REQUEST_REF_PREFIX = "access_request:";

/**
 * CHECK 0, ONE CARD PER MISSING PERMISSION (plan aad5dabc S1): a slot handed
 * to the person because the asking key lacks a permission (`blockedReason:
 * 'permission'`), while that key already has an open access request, is
 * folded into the request: retired `merged`, its receipt naming the request
 * (`resolvedBy.ref` `access_request:<id>`). The request is the person's one
 * card for it, and its Allow widens the key. Pure.
 */
function foldIntoAccessRequest(
  slot: ExpectedOutput,
  context: FileAskContext,
  at: string
): ExpectedOutput {
  const id = context.openAccessRequestId;
  if (!id || slot.blockedReason !== "permission" || slot.owner !== "human")
    return slot;
  if (context.keepOwnCard?.has(slot.label)) return slot;
  return {
    ...slot,
    retiredAt: at,
    retiredReason: "merged",
    resolvedBy: {
      ref: `${ACCESS_REQUEST_REF_PREFIX}${id}`,
      eventId: null,
      at,
      to: "merged",
    },
  };
}

/** The access request a slot was folded into (check 0), or null. Pure. */
export function accessRequestFoldedInto(
  slot: ExpectedOutput | null | undefined
): string | null {
  const ref = slot?.resolvedBy?.ref;
  return slot?.retiredReason === "merged" &&
    typeof ref === "string" &&
    ref.startsWith(ACCESS_REQUEST_REF_PREFIX)
    ? ref.slice(ACCESS_REQUEST_REF_PREFIX.length)
    : null;
}

/** The questions this write folded into an access request (check 0). Pure. */
export function mergedIntoAccessRequestBeforeFiling(
  before: readonly ExpectedOutput[],
  after: readonly ExpectedOutput[]
): Array<{ label: string; requestId: string }> {
  const was = new Set(
    before.filter((o) => accessRequestFoldedInto(o)).map((o) => o.label)
  );
  return after.flatMap((o) => {
    const requestId = accessRequestFoldedInto(o);
    return requestId && !was.has(o.label)
      ? [{ label: o.label, requestId }]
      : [];
  });
}

/**
 * What the door says for {@link mergedIntoAccessRequestBeforeFiling}: true
 * whether a refusal or the question itself filed the request, for an
 * unattended run (Allow runs the automation's latest REFUSED run again) and
 * for an interactive session (nothing wakes it on Allow: it is told to go on).
 */
export function mergedIntoAccessRequestMessage(q: {
  label: string;
  requestId: string;
}): string {
  return `"${q.label}" was not handed to the person: your key's open access request (${q.requestId}) asks for what it needs, and that request is their one card for it. Allowing it widens this same key. Only an automation whose run was refused one of its permissions runs again on Allow; nothing else is woken, so do not wait on it: go on with other work, and try the call again later. Do not ask again.`;
}

/** One form field the pod already holds (check 2), as the door reports it. */
export interface FieldOnFile {
  key: string;
  label: string;
  value: unknown;
  /** Who wrote the entity holding it: an agent, or the person. */
  writtenBy: "agent" | "person";
}

/**
 * The fields of a ROUTINE form question whose values are already set on the
 * entity its `ref` names (check 2), with who wrote that entity, for the door
 * to report (review of #1941, item 4). Empty for anything else. Pure.
 */
export function formFieldsOnFile(
  slot: ExpectedOutput,
  context: FileAskContext
): FieldOnFile[] {
  const ask = slot.ask as Ask | undefined;
  const refId = refIdOf(slot);
  if (!refId || ask?.mode !== "form") return [];
  if (isCommitment(slot, context)) return [];
  const props = context.entityProperties?.get(refId);
  if (!props) return [];
  const writtenBy = context.entityWrittenByAgent?.has(refId)
    ? "agent"
    : "person";
  return ask.form.fields
    .filter((f) => isSet(props[f.key]))
    .map((f) => ({
      key: f.key,
      label: f.label ?? f.key,
      value: props[f.key],
      writtenBy,
    }));
}

/** What the door says for the fields check 2 dropped from one question. */
export function fieldsOnFileMessage(
  label: string,
  fields: readonly FieldOnFile[],
  skipped: boolean
): string {
  const said = fields
    .map(
      (f) =>
        `${f.label} = ${JSON.stringify(f.value)}${f.writtenBy === "agent" ? " (written by an agent, not the person)" : ""}`
    )
    .join("; ");
  return skipped
    ? `"${label}" was not asked: every field is already on file (${said}). Check them before relying on a value an agent wrote.`
    : `"${label}" was asked without the fields already on file (${said}). Check them before relying on a value an agent wrote.`;
}

/**
 * Check 3 (lead decision 14 Dec): a ROUTINE question that waits on a machine
 * fact is filed PARKED: owed, no card, no push (`parkedAt`). Its Wait closes
 * it when the fact arrives; at its lapse it goes back to the asker. Pure.
 */
function parkOnMachineFact(
  slot: ExpectedOutput,
  context: FileAskContext,
  at: string
): ExpectedOutput {
  if (isCommitment(slot, context)) return slot;
  const until =
    slot.resolvesWhen?.moves != null
      ? slot.resolvesWhen
      : context.resolvesWhenByLabel?.get(norm(slot.label));
  if (!until || typeof until.moves !== "string") return slot;
  if (!isMachineFact(parseWaitUntil(until))) return slot;
  return { ...slot, parkedAt: at };
}

/** The questions this write filed parked (check 3): their labels. Pure. */
export function parkedBeforeFiling(
  before: readonly ExpectedOutput[],
  after: readonly ExpectedOutput[]
): string[] {
  const was = new Set(before.filter((o) => o?.parkedAt).map((o) => o.label));
  return after
    .filter((o) => !!o?.parkedAt && !o.retiredAt && !was.has(o.label))
    .map((o) => o.label);
}

/** What the door says for {@link parkedBeforeFiling}. */
export function parkedMessage(label: string): string {
  return `"${label}" was filed parked: it waits on a machine fact (its resolvesWhen), so the person gets no card and no push. It closes by itself when the fact arrives, or comes back to you at its lapse.`;
}

/**
 * The questions this write newly poses, each run through {@link checkOne}.
 * Every other slot is returned as is. Pure.
 */
export function checkBeforeFiling<T extends ExpectedOutput>(
  before: readonly ExpectedOutput[],
  after: readonly T[],
  context: FileAskContext
): T[] {
  const posedNow = posedBy(before, after);
  const at = (context.now ?? new Date()).toISOString();
  const checked = after.map((slot) =>
    posedNow(slot) && !slot.retiredAt
      ? (checkOne(slot, context, at) as T)
      : slot
  );
  return foldOverCaps(before, checked, context, at);
}

/**
 * A question the person sees now: still asked, not parked, and not HIDDEN
 * behind a fold (`isFoldedHidden`, the read rule): a folded question promoted
 * to head when its head closed is on the card again, so it counts toward the
 * cap and can be a head itself (review of #2014, F4). Pure.
 */
const visibleOpen = (o: ExpectedOutput, slots: readonly ExpectedOutput[]) =>
  o.owner === "human" &&
  o.answer === undefined &&
  !o.retiredAt &&
  o.status !== "done" &&
  !o.parkedAt &&
  !isFoldedHidden(o, slots as never);

export { withMoreLine } from "@synap-core/types/needs-you";

/**
 * THE FOLD (A5 friction, lead decision 14 Dec): a ROUTINE question an agent
 * poses past a soft cap (more than {@link ASK_OPEN_PER_SESSION_CAP} open in
 * the session, or more than {@link ASK_PER_AGENT_PER_DAY_CAP} asked today,
 * when the door read it) is filed FOLDED under that agent's oldest open
 * question of the session: owed, its own lapse and Wait, no card while the
 * head is asked (`isFoldedHidden`). A commitment is never folded; with no
 * head it is filed as asked. The current head's card says "+N more" (the
 * owed projection derives it, `foldedBehind`). Pure.
 */
function foldOverCaps<T extends ExpectedOutput>(
  before: readonly ExpectedOutput[],
  after: T[],
  context: FileAskContext,
  at: string
): T[] {
  const posedNow = posedBy(before, after);
  // A re-pose (new words on a question already open) is not a new question:
  // it costs no unit of the day cap (live 17 Dec 2026, 50 → 51 on a fold).
  const reposed = reposedIn(before);
  const out = [...after];
  let open = out.filter((o) => visibleOpen(o, out) && !posedNow(o)).length;
  let today = context.askedTodayByAgent;
  let folded = false;
  for (let i = 0; i < out.length; i++) {
    const q = out[i]!;
    if (!posedNow(q) || !visibleOpen(q, out)) continue;
    open += 1;
    if (today !== undefined && !reposed(q)) today += 1;
    const over =
      open > ASK_OPEN_PER_SESSION_CAP ||
      (today !== undefined && today > ASK_PER_AGENT_PER_DAY_CAP);
    const asker = q.askedBy;
    if (!over || !asker) continue;
    if (isCommitment(q, context)) continue;
    const head = out
      .filter(
        (o, j) =>
          j !== i &&
          visibleOpen(o, out) &&
          o.askedBy === asker &&
          typeof o.key === "string" &&
          o.key.length > 0 &&
          (!posedNow(o) || j < i)
      )
      .sort((a, b) => {
        const pa = posedNow(a) ? 1 : 0;
        const pb = posedNow(b) ? 1 : 0;
        if (pa !== pb) return pa - pb;
        const sa = typeof a.owedSince === "string" ? a.owedSince : "";
        const sb = typeof b.owedSince === "string" ? b.owedSince : "";
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      })[0];
    if (!head) continue;
    out[i] = { ...q, foldedInto: { key: head.key!, at } } as T;
    open -= 1;
    folded = true;
  }
  // The "+N more" line is DERIVED on read (`foldedBehind`, the owed
  // projection), never stored: whichever question is the head now says it.
  void folded;
  return out;
}

/** A label's words for "the same question" (L6b): the grade's "Check: " and a closing "?" set aside. */
function questionWords(text: unknown): string {
  return norm(text)
    .replace(/^check:\s*/, "")
    .replace(/\s+/g, " ")
    .replace(/(?<![\s?!.])[\s?!.]+$/, "");
}

/** What a slot asks, in words: its label and the ask's own prompt. */
function wordsOf(o: ExpectedOutput): string[] {
  return [
    questionWords(o.label),
    questionWords(askPromptOf(o.ask as Ask)),
  ].filter(Boolean);
}

/**
 * Does `grade` repeat the open question `q` (L6b)? The same subject key, the
 * question IS the output the grade checks (`outputKey`), or the same words
 * (the grade's statement equals the question's label or prompt). Pure.
 */
function gradeRepeats(grade: ExpectedOutput, q: ExpectedOutput): boolean {
  if (
    typeof grade.subjectKey === "string" &&
    typeof q.subjectKey === "string" &&
    normalizeAskSubjectKey(grade.subjectKey) ===
      normalizeAskSubjectKey(q.subjectKey)
  )
    return true;
  if (typeof grade.outputKey === "string" && grade.outputKey === q.key)
    return true;
  const said = new Set(wordsOf(q));
  return wordsOf(grade).some((w) => said.has(w));
}

/**
 * ONE QUESTION, ONE CARD (plan 25a50ba4 L6b, finding 49e4efca): a criterion's
 * grade newly handed to the person that REPEATS a question they already have
 * open in this session ({@link gradeRepeats}) is filed FOLDED under that
 * question, A5's fold: no card of its own while the question is asked, then
 * its own card once it is answered (never auto-graded: A5, lead decision 14
 * Dec). Several matches: the oldest open question. A question that is itself
 * a grade, hidden, parked or keyless is never a head. Pure; runs for every
 * door, so every producer of a grade gets it.
 */
export function foldGradeUnderQuestion<T extends ExpectedOutput>(
  before: readonly ExpectedOutput[],
  after: readonly T[],
  at: string
): T[] {
  const posedNow = posedBy(before, after);
  const out = [...after];
  for (let i = 0; i < out.length; i++) {
    const grade = out[i]!;
    if (
      grade.kind !== CRITERION_SLOT_KIND ||
      grade.foldedInto ||
      !posedNow(grade) ||
      !visibleOpen(grade, out)
    )
      continue;
    const head = out
      .filter(
        (o, j) =>
          j !== i &&
          o.kind !== CRITERION_SLOT_KIND &&
          typeof o.key === "string" &&
          o.key.length > 0 &&
          visibleOpen(o, out) &&
          gradeRepeats(grade, o)
      )
      .sort((a, b) => {
        const sa = typeof a.owedSince === "string" ? a.owedSince : "";
        const sb = typeof b.owedSince === "string" ? b.owedSince : "";
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      })[0];
    if (!head) continue;
    out[i] = { ...grade, foldedInto: { key: head.key!, at } } as T;
  }
  return out;
}

/** The questions this write folded, each with the head it went under. Pure. */
export function foldedBeforeFiling(
  before: readonly ExpectedOutput[],
  after: readonly ExpectedOutput[]
): Array<{ label: string; head: string }> {
  const was = new Set(before.filter((o) => o?.foldedInto).map((o) => o.label));
  return after
    .filter((o) => !!o?.foldedInto && !was.has(o.label))
    .map((o) => {
      const head = after.find((h) => h?.key === o.foldedInto!.key);
      return { label: o.label, head: head?.label ?? o.foldedInto!.key };
    });
}

/** What the door says for {@link foldedBeforeFiling}. */
export function foldedMessage(q: { label: string; head: string }): string {
  return `"${q.label}" was folded under "${q.head}": you are past a soft cap of questions, so the person sees it once that one is answered or closed (it keeps its own lapse). Ask fewer, or fold them into one.`;
}

/** One question the pod did not ask, and why: what the door says back. */
export interface NotAskedQuestion {
  label: string;
  from: AskAnsweredFrom;
  /** What answered it, as stored on the receipt (`param:…`, `decision:…`, `entity:…`). */
  ref: string;
}

/**
 * The questions this write retired as answered before filing (diff of the
 * locked list and the written one). Pure.
 */
export function notAskedBeforeFiling(
  before: readonly ExpectedOutput[],
  after: readonly ExpectedOutput[]
): NotAskedQuestion[] {
  const was = new Set(
    before
      .filter((o) => o?.retiredReason === "answered_elsewhere")
      .map((o) => o.label)
  );
  const fromOf = (ref: string): AskAnsweredFrom =>
    ref.startsWith("param:")
      ? "session_params"
      : ref.startsWith("decision:")
        ? "decision"
        : ref.startsWith("answer:")
          ? "same_subject"
          : "pod_state";
  return after
    .filter(
      (o) =>
        o?.retiredReason === "answered_elsewhere" &&
        !was.has(o.label) &&
        typeof o.resolvedBy?.ref === "string"
    )
    .map((o) => ({
      label: o.label,
      from: fromOf(o.resolvedBy!.ref),
      ref: o.resolvedBy!.ref,
    }));
}

/** What the door says for {@link notAskedBeforeFiling}, one line each. */
export function notAskedMessage(q: NotAskedQuestion): string {
  const why =
    q.from === "session_params"
      ? "the session already has this value"
      : q.from === "decision"
        ? "that decision is already decided"
        : q.from === "same_subject"
          ? "the person answered the same question on this subject within 30 days"
          : "the entity already has these values";
  return `"${q.label}" was not asked: ${why} (${q.ref}). Read it there.`;
}

/**
 * THE STEP every slot-list writer runs on the list it is about to write
 * (`after`), against the list it locked (`before`): returns the list to
 * write. Pure: what it needs beyond the two lists comes in `context`.
 *
 * With `provenance` it stamps who asked each slot this write newly hands the
 * person (`stampAskProvenance`); without it, a producer that names its cause
 * on the slot itself keeps the list as built.
 */
export function fileAskList<T extends ExpectedOutput>(
  before: readonly ExpectedOutput[],
  after: readonly T[],
  opts: {
    door: FileAskDoor;
    provenance?: AskProvenance;
    context?: FileAskContext;
  }
): T[] {
  // The "+N more" line is derived on read, never stored (F6): a `why` an
  // agent copied back from a card is written without it.
  const clean = after.map((o) => {
    const why = stripMoreLine(o?.why);
    return why === o?.why ? o : ({ ...o, why } as T);
  });
  const stamped = opts.provenance
    ? (stampAskProvenance(before, clean, opts.provenance) as T[])
    : clean;
  // One question, one card (L6b): a grade that repeats an open question
  // waits behind it. Needs nothing read: every door runs it.
  const folded = foldGradeUnderQuestion(
    before,
    stamped,
    (opts.context?.now ?? new Date()).toISOString()
  );
  // The checks before filing (A4), on what the writer read for this write.
  return opts.context
    ? checkBeforeFiling(before, folded, opts.context)
    : folded;
}

/** One question short of the envelope: its label and what it lacks. */
export interface EnvelopeShortfall {
  label: string;
  codes: FileAskRefusalCode[];
}

/**
 * The codes the doors already advise on their own (decision E: a missing
 * `unblocks` lands with its default and is said by `unblocksAdvisedMessage`).
 */
const ADVISED_ELSEWHERE: ReadonlySet<FileAskRefusalCode> = new Set([
  "unblocks_required",
]);

/** The envelope a stored slot files, read off the slot. Pure. */
function envelopeOf(slot: ExpectedOutput): Record<string, unknown> {
  const env: Record<string, unknown> = { question: slot.label };
  if (slot.ask) env.ask = slot.ask;
  const s = slot as ExpectedOutput & Record<string, unknown>;
  for (const field of [
    "why",
    "unblocks",
    "unblocksTarget",
    "subjectKey",
    "resolvesWhen",
    "lapsesAt",
    "onLapse",
  ] as const) {
    if (s[field] !== undefined && s[field] !== null) env[field] = s[field];
  }
  return env;
}

/**
 * The questions this write newly poses (newly handed to the person, or
 * re-posed with a changed ask: the provenance stamp's own rule) that fall
 * short of the question envelope, each with its codes. A slot whose only
 * shortfall is advised elsewhere is not listed. Pure: `now` for the clock
 * rules.
 */
export function envelopeShortfalls(
  before: readonly ExpectedOutput[],
  after: readonly ExpectedOutput[],
  now: Date = new Date()
): EnvelopeShortfall[] {
  const posedNow = posedBy(before, after);
  const out: EnvelopeShortfall[] = [];
  for (const slot of after) {
    if (!posedNow(slot) || slot.retiredAt) continue;
    const checked = askEnvelopeProblems(envelopeOf(slot), { now });
    if (checked.ok) continue;
    const codes = [
      ...new Set(
        checked.refusals
          .map((r) => r.code)
          .filter((c) => !ADVISED_ELSEWHERE.has(c))
      ),
    ];
    if (codes.length > 0) out.push({ label: slot.label, codes });
  }
  return out;
}

/**
 * The advice for {@link envelopeShortfalls}, one line per question: what it
 * lacks and how to add it. It landed; these are refused in a coming release.
 */
export function envelopeAdvisedMessage(
  shortfalls: readonly EnvelopeShortfall[]
): string[] {
  return shortfalls.map(({ label, codes }) => {
    const fixes = codes.map((c) => FILE_ASK_REFUSAL_FIX[c]).join(" ");
    return `"${label}" was filed, but it is short of a full question (${codes.join(", ")}); a coming release refuses it. ${fixes}`;
  });
}
