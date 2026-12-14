/**
 * THE QUESTION DOOR's step for slot-list writers (plan b4e8769a §11.4, A3).
 * Pure, and imports no door: the writers (`blockExpectedOutput`,
 * `applyOutputMutations`, `createFocusSession`…) import it without a cycle.
 * The door itself, and why it has two entrances: `./file-ask.ts`.
 */

import type { ExpectedOutput } from "@synap/playbooks";
import { effectiveAskStakes, type Ask } from "@synap-core/types/ask";
import {
  askEnvelopeProblems,
  FILE_ASK_REFUSAL_FIX,
  type FileAskRefusalCode,
} from "@synap-core/types/ask/envelope";
import {
  posedBy,
  stampAskProvenance,
  type AskProvenance,
} from "./slot-asked-event.js";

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
  /** A criterion's grade, escalated after its own checks failed. */
  "criterion_escalation",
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
}

/**
 * Why a question was not put to the person (plan b4e8769a §11.4, A4): the
 * pod already knew. Each is the person's own earlier word or a fact on file,
 * never an answer the pod made up.
 */
export type AskAnsweredFrom = "session_params" | "decision" | "pod_state";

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
  if (refId && ask?.mode === "confirm") {
    const status = context.decisionStatuses?.get(refId);
    if (status && DECIDED_STATUSES.has(status)) {
      return answeredBy(slot, `decision:${refId}`, status, at);
    }
  }
  if (
    refId &&
    ask?.mode === "form" &&
    effectiveAskStakes({ ask }) !== "commitment"
  ) {
    const props = context.entityProperties?.get(refId);
    if (props) {
      const left = ask.form.fields.filter((f) => !isSet(props[f.key]));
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
  return slot;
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
  return after.map((slot) =>
    posedNow(slot) && !slot.retiredAt
      ? (checkOne(slot, context, at) as T)
      : slot
  );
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
  const stamped = opts.provenance
    ? (stampAskProvenance(before, after, opts.provenance) as T[])
    : [...after];
  // The checks before filing (A4), on what the writer read for this write.
  return opts.context
    ? checkBeforeFiling(before, stamped, opts.context)
    : stamped;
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
