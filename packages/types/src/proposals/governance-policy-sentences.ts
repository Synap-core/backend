/**
 * The governance engine's "why a person must approve" sentences, keyed by the
 * code stored as `proposals.governance_reason`.
 *
 * WHY THIS EXISTS. Until 2026-10-12 the pod stored the sentence as the
 * proposal's `data.reasoning` whenever the proposer gave none, and the review
 * page drew it as the agent's own WHY ("An agent is creating a workspace …").
 * New rows no longer carry it (`permission-check.ts` passes it as
 * `policyReason`); rows already written still do. A reader uses
 * `isGovernancePolicySentence` to tell the policy's words from the proposer's.
 *
 * HOME: here. The governance engine (`@synap/governance-policy`) reads this
 * object as its `PROPOSE_REASON` — one declaration, so a sentence edited here
 * is the sentence the engine stamps.
 */
import type { Locale } from "../i18n/index.js";
import { proposalsT } from "./copy.js";

export const GOVERNANCE_POLICY_SENTENCES = {
  ADMIN: "This changes how your pod is run, so it waits for you.",
  WRITES_REQUIRE_PROPOSAL: "This agent asks before every change.",
  AGENT_OWNED_DESTRUCTIVE:
    "This removes something from an agent's workspace, so it waits for you.",
  CHANNEL_PROPOSE:
    "In this channel a teammate can suggest changes, but only you can apply them.",
  USER_OBSERVATION_INFERENCE:
    "The AI guessed this about you, so it is only saved if you confirm it.",
  CAPABILITY_PROPOSE: "Running this tool needs your OK first.",
  SCOPE_IDENTITY_CHANGE:
    "This changes what the record is or where it shows, so it waits for you.",
  HOME_SPACE_CHANGE:
    "This files the record in a space, so that space's members see it, and you approve it.",
  PROJECT_FILING:
    "Filing these into a project shows them to its members, so you approve it.",
  CRITERIA_CHANGE:
    "An agent wants to change the criteria its own work is checked against, so you decide.",
  POSSIBLE_DUPLICATE:
    "This looks like something you already have or that is already waiting for review, so you decide whether to keep both.",
  DESTRUCTIVE_HARD_FLOOR:
    "This deletes, archives, purges or merges something, so it always waits for you.",
  IRREVERSIBLE_ACT:
    "This sends something outside your pod, publishes or deletes for good, which cannot be taken back, so no rule lets an agent do it without you.",
  GOVERNANCE_RULE: "One of your rules says to ask you first.",
  HOST_ASKS_FIRST:
    "The computer this agent runs on asks you first, so its changes wait for you.",
  UNTRUSTED_ORIGIN:
    "This came from outside, such as an external app or a bridge, so nothing is applied until you approve it.",
  DAILY_WRITE_CEILING:
    "This agent used up today's automatic writes, so the rest wait for you.",
  HUMAN_GATE: "This is a decision only you can make, and no rule can skip it.",
  ARBITRARY_EXECUTION:
    "This runs a shell command on your pod, so it always waits for you.",
  POD_ADMIN_SCHEMA_CHANGE:
    "This adds a required field or a default to a built-in kind and changes every workspace, so a pod admin must approve it.",
  AGENT_SCHEMA_DEFINITION:
    "An agent wants to define a new kind of thing for your pod, so you approve it, and no rule can skip that.",
  HUMAN_ONLY_STATUS: "Only you can move this into that status.",
  LIFECYCLE_TERMINAL:
    "An agent wants to close this (done or lost), so it waits for you unless you have said otherwise.",
  BORN_FINAL:
    "An agent wants to add this already in a final status, such as done or accepted, so it waits for you unless you have said otherwise.",
  LIFECYCLE_REOPEN:
    "Starting this work would reopen something already done or lost, so you confirm it first.",
  REOPENS_FINISHED:
    "An agent wants to reopen this, which is already done or lost, so it waits for you unless you have said otherwise.",
  AGENT_STRUCTURE_WRITE:
    "An agent wants to create or switch on a workspace, cell, playbook or automation, which changes what your pod does, so you approve it, and no rule can skip that.",
  AGENT_SET_OFF_AUTOMATION:
    "An AI's change set off one of your automations, so what the automation does next waits for you, and no rule can skip that.",
  WITHDRAWS_PERSONS_ASK:
    "An agent wants to withdraw a step that is waiting on you, so you decide.",
  SESSION_ASKS_FIRST:
    "The session this change was made in asks for your approval before each change, so it waits for you, and no rule can skip that.",
  RELEASES_BLOCKER_NOT_ITS_OWN:
    "An agent wants to stop a session waiting on something it did not set up itself (a wait you set, one set to end on its own, or one on work it is not on), so you decide.",
  WHOLE_REWRITE:
    "An agent wants to rewrite most of this document, so you read it first, and no rule can skip that.",
  PAGE_CODE_CHANGE:
    "An agent wants to change this page's code, so you read it first, and no rule can skip that.",
  APPROVED_SKILL_EDIT:
    "An agent wants to change a skill or rule you approved, so the approved version stays in use until you approve the change, and no rule can skip that.",
} as const;

/** A governance reason code: a key of {@link GOVERNANCE_POLICY_SENTENCES}. */
export type GovernanceReasonCode = keyof typeof GOVERNANCE_POLICY_SENTENCES;

/**
 * The SHORT form of each reason, for the one mark a review card draws (its
 * sentence above sits behind it, on press). Two or three words that say what
 * is particular about THIS change — "Possible duplicate", "Removes something".
 *
 * `null` = the reason only restates that the change waits for a person (the
 * default "this agent asks first", a rule of yours that says ask, a human
 * gate). A pending proposal is by definition waiting on the person, so such a
 * mark tells them nothing and NO mark is drawn (founder, 2026-10-23: "Asks by
 * default" / "Always asks a person" are useless info). Deciding that here, at
 * the label's one home, is what keeps every card from drawing them.
 *
 * Typed by the sentences' own keys, so a code added to the engine (and so to
 * the sentences above) does not compile until it is classified here: a label,
 * or an explicit `null`.
 */
export const GOVERNANCE_REASON_SHORT_LABELS: Readonly<
  Record<GovernanceReasonCode, string | null>
> = {
  ADMIN: "Pod setting",
  WRITES_REQUIRE_PROPOSAL: null,
  AGENT_OWNED_DESTRUCTIVE: "Removes agent work",
  CHANNEL_PROPOSE: "Teammate suggestion",
  USER_OBSERVATION_INFERENCE: "A guess about you",
  CAPABILITY_PROPOSE: "Runs a tool",
  SCOPE_IDENTITY_CHANGE: "Changes its kind",
  HOME_SPACE_CHANGE: "Changes where it shows",
  PROJECT_FILING: "Shares with a project",
  CRITERIA_CHANGE: "Changes its own criteria",
  POSSIBLE_DUPLICATE: "Possible duplicate",
  DESTRUCTIVE_HARD_FLOOR: "Removes something",
  // An act type the pod cannot take back (`@synap-core/types/act-types`).
  IRREVERSIBLE_ACT: "Can't be taken back",
  GOVERNANCE_RULE: null,
  // Particular to THIS write: the agent's own setting would have let it act;
  // its computer's did not. The card names the computer beside the mark.
  HOST_ASKS_FIRST: "Its computer asks first",
  UNTRUSTED_ORIGIN: "From outside",
  DAILY_WRITE_CEILING: "Daily limit reached",
  HUMAN_GATE: null,
  ARBITRARY_EXECUTION: "Runs a command",
  POD_ADMIN_SCHEMA_CHANGE: "Changes a built-in kind",
  AGENT_SCHEMA_DEFINITION: "New kind",
  HUMAN_ONLY_STATUS: "Only you can move it",
  LIFECYCLE_TERMINAL: "Closes it",
  // Created (or a role attached) already done/lost/accepted: it closes
  // nothing, so "Closes it" was false (finding 6dada149). Any kind whose
  // born status is final, not only a decision, hence not "Already decided".
  BORN_FINAL: "Starts as final",
  LIFECYCLE_REOPEN: "Reopens it",
  REOPENS_FINISHED: "Reopens it",
  AGENT_STRUCTURE_WRITE: "Changes what your pod does",
  // Your automation's write, run because an AI's change fired its trigger (the
  // confused-deputy guard). It changes nothing about the record's kind, which
  // is what the fallback "Changes its kind" said (finding 1ea9774b).
  AGENT_SET_OFF_AUTOMATION: "Set off by an AI",
  // An agent withdrawing a slot that waits on the person. It changes nothing
  // about the record's kind, which the fallback said.
  WITHDRAWS_PERSONS_ASK: "Withdraws your step",
  SESSION_ASKS_FIRST: "The session asks for approval",
  // An agent letting go of a wait it did not set (a person's, a PR-armed one,
  // or on a session it is not on). Nothing about the record's kind changes.
  RELEASES_BLOCKER_NOT_ITS_OWN: "Releases someone else's wait",
  WHOLE_REWRITE: "Rewrites most of it",
  PAGE_CODE_CHANGE: "Changes the page's code",
  APPROVED_SKILL_EDIT: "Changes an approved skill",
};

/**
 * A reason's mark: its short label and its sentence, or `null` when there is
 * nothing particular to say — a code that only restates "this waits for you"
 * (a `null` label above), or a code that is not a governance reason (absent,
 * legacy, unknown). `Object.hasOwn`, not `in`: a code is stored text, and
 * "toString" is not a reason.
 */
export function governanceReasonMark(
  code: string | null | undefined,
  request: ReasonedRequest = {}
): { code: GovernanceReasonCode; label: string; sentence: string } | null {
  if (!code || !Object.hasOwn(GOVERNANCE_POLICY_SENTENCES, code)) return null;
  const key = code as GovernanceReasonCode;
  const label = GOVERNANCE_REASON_SHORT_LABELS[key];
  if (!label) return null;
  if (asksToShare(key, request)) {
    const words = proposalsT(request.locale);
    return {
      code: key,
      label: words("proposals.reason.share.label"),
      sentence: words("proposals.reason.share.sentence"),
    };
  }
  return { code: key, label, sentence: GOVERNANCE_POLICY_SENTENCES[key] };
}

/** What a reason's words depend on beside its code. */
export interface ReasonedRequest {
  /** What the request writes (`proposals.target_type`). */
  targetType?: string | null;
  locale?: Locale;
}

/**
 * The admin floor covers a share too, and "changes how your pod is run" is not
 * what a share does.
 */
const asksToShare = (code: string, { targetType }: ReasonedRequest) =>
  code === "ADMIN" && targetType === "share";

/**
 * The engine's sentences as they read until 2026-10-21. Proposals written
 * before the rewording still carry one of these as `data.reasoning`, so the
 * recognizer keeps matching them; nothing writes them any more. Frozen: never
 * edit, only drop once no pod holds such a row.
 */
const LEGACY_GOVERNANCE_POLICY_SENTENCES: readonly string[] = [
  "Administrative action requires human approval.",
  "Agent requires proposal for all write operations.",
  "Destructive action in agent-owned workspace requires human approval.",
  "Teammate may propose in this channel; write requires human approval.",
  "AI-inferred observation about the user requires human validation before it is stored.",
  "Capability execution requires human approval.",
  "This change alters the record's scope or identity and requires human approval.",
  "Filing these records into a project shows them to the project's members, so a person approves it.",
  "An agent is changing the acceptance criteria its own work is graded against; a person must approve them.",
  "This looks like something that already exists or is already waiting for review; a person decides whether to keep both.",
  "Destructive action (delete/archive/purge/merge) always requires human approval.",
  "Matched a governance rule requiring human approval.",
  "This write originates from an untrusted channel (external / bridge) and requires human approval before it is applied.",
  "This agent has reached its daily auto-execute write ceiling; further writes require human approval today.",
  "This is a human gate — a person must approve it, and no governance rule can widen it.",
  "This runs an arbitrary shell command inside the pod's API container and always requires human approval; no governance rule can widen it.",
  "This adds a required field or a default to a system kind, which changes every workspace at once; a pod admin must approve it.",
  "An agent is defining a new kind or role, which changes what the pod can hold; a person must approve it, and no governance rule can widen it.",
  "Only a person may move this into that status; no governance rule can widen it.",
  "An agent is closing this (moving it into a done or lost status); a person approves that by default.",
  "An agent is creating a workspace, cell, playbook or automation (or switching one on), which changes what the pod does; a person must approve it, and no governance rule can widen it.",
];

// ─── The default ask, said for the writes that need words of their own ───────
//
// The engine's plain default (rung 9: nothing above it fired) carries no
// reason code — "nothing special, an agent asks by default". For most writes
// the title says enough. A playbook run does not: the card read only "Run
// Playbook" with no reason why it waits (dogfood e3c39721 §1). Keyed by the
// stored `<target_type>.<proposal_type>`; read only when the row carries no
// reason of its own.

const DEFAULT_ASK_SENTENCES: Readonly<Record<string, string>> = {
  "playbook.run":
    "Running a playbook starts work that carries on by itself, so it waits for you.",
};

/** The default ask's sentence for this write, or undefined when none. */
export function defaultAskSentence(
  targetType: string | null | undefined,
  proposalType: string | null | undefined
): string | undefined {
  if (!targetType || !proposalType) return undefined;
  const action = proposalType.includes(".")
    ? proposalType.slice(proposalType.lastIndexOf(".") + 1)
    : proposalType;
  return DEFAULT_ASK_SENTENCES[`${targetType}.${action}`];
}

const SENTENCES: ReadonlySet<string> = new Set([
  ...Object.values(GOVERNANCE_POLICY_SENTENCES),
  ...LEGACY_GOVERNANCE_POLICY_SENTENCES,
  ...Object.values(DEFAULT_ASK_SENTENCES),
]);

/** True when `text` is one of the policy's own sentences, not a proposer's words. */
export function isGovernancePolicySentence(
  text: string | null | undefined
): boolean {
  return typeof text === "string" && SENTENCES.has(text.trim());
}

// ─── The pod's other system-written "why" sentences ──────────────────────────
//
// Besides the engine's sentence above, the gate wrote two DEFAULTS of its own
// into `data.reasoning` when the proposer gave none: the generic placeholder,
// and the RBAC "exceeds your workspace role" line. Both read on the review page
// as the proposer's own WHY. The pod now returns them to the caller and the
// notification only (`policyReason`); rows already written still carry them.
// The builders below are the ONE spelling — `permission-check.ts` composes its
// sentences with them, so the recognizer cannot drift from the writer.

/**
 * The gate's no-reason placeholder: what a caller is told when a write waits
 * and neither the proposer nor a policy said why. Plain words — it reaches
 * agents' replies and people verbatim. It used to be `"<action> <type>
 * requires your approval"` ("update entity requires your approval", machine
 * tokens; dogfood e3c39721 §3); rows written before still carry that
 * spelling, which {@link isSystemReasoning} keeps recognising.
 */
export function defaultApprovalSentence(): string {
  return "This waits for your approval.";
}

/**
 * The RBAC role-exceed sentence: a member (agent or person) whose workspace
 * role cannot run this write directly, so it was proposed instead.
 */
export function roleExceedSentence(opts: {
  action: string;
  subjectType: string;
  role: string;
  proposer: "agent" | "person";
}): string {
  return opts.proposer === "agent"
    ? `${opts.action} ${opts.subjectType} exceeds the agent's workspace role (${opts.role}) — proposed for your approval`
    : `${opts.action} ${opts.subjectType} exceeds your workspace role (${opts.role}) — proposed for a reviewer's approval`;
}

// ─── Automation defaults ─────────────────────────────────────────────────────
//
// The jobs-side gate (`automation-governance.ts`, `steps/output.ts`,
// `lifecycle-move.ts`) wrote its own placeholders as `reasoning` too: a rule
// "asks before starting this playbook", "Automation proposed updating an
// entity." They describe the MECHANISM, never the cause — the review page now
// names the rule as the proposal's origin, so drawing them as the WHY repeats
// it in worse words. Same contract as above: the writers compose them with
// these builders, the recognizer below reads the same spellings.

/** A propose-mode rule matched one subject and asks before running its playbook. */
export function ruleRunSentence(): string {
  return "A rule set to propose matched — it asks before starting this playbook.";
}

/** A propose-mode rule's batch: several subjects arrived together. */
export function ruleBatchRunSentence(opts: {
  /** Who arrived: the first names ("Ada, Grace + 2 more") or a count. */
  who: string;
  /** What approving starts: the quoted playbook name, or "this playbook". */
  what: string;
}): string {
  return `${opts.who} arrived together and matched this rule — approving starts ${opts.what} on each; rejecting starts none.`;
}

/** The automation gate's no-reason placeholder. */
export function automationWriteSentence(): string {
  return "This automation write matched no auto-approve rule, so it was routed here for your review.";
}

/** An automation output step's write that was proposed: "creating an entity". */
export function automationProposedSentence(doing: string): string {
  return `Automation proposed ${doing}.`;
}

/** An automation's lifecycle move with no reason of its own. */
export function automationMovesSentence(property: string, to: string): string {
  return `Automation moves ${property} to "${to}".`;
}

const RULE_BATCH_RUN_RE =
  /^.+ arrived together and matched this rule — approving starts .+ on each; rejecting starts none\.$/;
const AUTOMATION_PROPOSED_RE = /^Automation proposed [a-z]+ an? [a-z_ ]+\.$/;
const AUTOMATION_MOVES_RE = /^Automation moves \S+ to ".*"\.$/;
const AUTOMATION_FIXED: ReadonlySet<string> = new Set([
  ruleRunSentence(),
  automationWriteSentence(),
]);

// The placeholder's spelling before 2026-10-23. Tokens are single words
// (`create`, `focus_session`, `renderer.set`) — no space.
const DEFAULT_APPROVAL_RE = /^\S+ \S+ requires your approval\.?$/;
const ROLE_EXCEED_RE =
  /^\S+ \S+ exceeds (?:the agent's|your) workspace role \([^)]*\) — proposed for (?:your|a reviewer's) approval$/;

/**
 * True when `text` was written by the pod, not by the proposer: the engine's
 * policy sentence, the no-reason placeholder, the role-exceed line, or one of
 * the automation gate's defaults (a rule's run ask, a batch, an output step's
 * write, a lifecycle move). A
 * reader drops it rather than drawing it as the proposer's WHY.
 */
export function isSystemReasoning(text: string | null | undefined): boolean {
  if (typeof text !== "string") return false;
  const t = text.trim();
  return (
    isGovernancePolicySentence(t) ||
    t === defaultApprovalSentence() ||
    DEFAULT_APPROVAL_RE.test(t) ||
    ROLE_EXCEED_RE.test(t) ||
    AUTOMATION_FIXED.has(t) ||
    RULE_BATCH_RUN_RE.test(t) ||
    AUTOMATION_PROPOSED_RE.test(t) ||
    AUTOMATION_MOVES_RE.test(t)
  );
}
