/**
 * HOLDS AND OCCURRED TIME (status-flow plan W4) — what a pause waits on, and
 * when a move really happened.
 *
 * A move INTO a paused-category status carries a hold: what the thing waits on
 * (`on` + `ref`), why, and how it resumes (`until`: a date, or another thing's
 * move). There is no hold store: the hold travels in the transition that
 * entered the pause, and the CURRENT hold is read off the transition log
 * (`listHolds`, @synap/database). A move between two paused statuses (the
 * reaper's `paused → stale`) keeps the hold it had unless the mover gives a
 * new one.
 *
 * Who must say it: an AGENT's pause without a hold is refused
 * ({@link HOLD_REQUIRED_MESSAGE}); a person's or the system's is recorded
 * `unspecified` (a person's move always wins, `apply-status-move.ts`). An
 * open-ended hold (no date to resume on) always gets a `reviewBy`, so no pause
 * is open forever: 14 days, 7 for runs and pipelines (plan Q2.2). A passed
 * `reviewBy` is NOT a move; it is a signal for the watcher.
 *
 * Pure (relay and the browser read this module): its run-time imports are
 * the ONE UUID check (`isUuid`), for the wait refs' ids, and THE ONE DATE
 * RULE (`../time/zone`: a whole day, a trigger at its start).
 */
import { startsAtIn, wholeDayOf } from "../time/zone.js";
import { isUuid } from "../property-render/structured-value.js";
import type { TransitionSubjectType } from "./index.js";

/** What a paused thing waits on. */
export const HOLD_ON = [
  "person",
  "agent",
  "external",
  "thing",
  "decision",
  "date",
  "nobody",
  "unspecified",
] as const;
export type HoldOn = (typeof HOLD_ON)[number];

/**
 * How a hold resumes: on a calendar date (ISO), or when the awaited thing moves
 * (`moves` = `<subjectType>:<id>`, e.g. `entity:…`, `track:…`,
 * `focus_session:…`), optionally only when it reaches `to` (a status key, or a
 * category such as `done`). `moves` may also name a DEV FACT
 * ({@link HoldDevRef}: `pr:<owner/name>#<n>`, `main:<owner/name>`,
 * `job:<name>`, `ai:available`): the hold then resumes when a producer posts
 * that fact.
 */
export type HoldUntil = { date: string } | { moves: string; to?: string };

/** A hold as a mover gives it. */
export interface Hold {
  on: HoldOn;
  /** Who or what: `person:<id>`, `company:<id>`, `check:<stage>`, a free label. */
  ref?: string | null;
  reason?: string | null;
  until?: HoldUntil | null;
  /** ISO date by which someone looks at it again (never a move). */
  reviewBy?: string | null;
  /**
   * Wake whoever holds the thing when this hold resumes (a session's pause
   * only: the agent working that session). The pauser ASKS for it; absent or
   * false wakes nobody, as before. See {@link HOLD_WAKE_HELP}.
   */
  wake?: boolean | null;
}

/**
 * What `hold.wake` does, in the fewest words (the session tool's text; the
 * tool-definition token budget has no room for more).
 */
export const HOLD_WAKE_HELP = "wake: true = wake its agent on resume.";

/** `hold.wake` on a pause of something that is not a session: nobody holds it to wake. */
export const HOLD_WAKE_NOT_A_SESSION_MESSAGE =
  "`hold.wake` applies only to a session's pause (it wakes the agent working that session). Remove it, or pause the session instead.";

/**
 * A hold as the transition records it: the mover's hold plus what the server
 * knows. `resumeTo` is the status the thing left when the pause BEGAN (a
 * carried hold keeps it), so a resume by date or by move goes back there;
 * `since` is when the pause began (its occurred time).
 */
export interface RecordedHold extends Hold {
  resumeTo: string | null;
  since: string;
  /**
   * The Wait that carries this hold's `until` and its resume (Waits plan W2,
   * decision W1 "hybrid": the hold stays the pause's description, its
   * condition is a `waits` row). Stamped by the pause's own door in the same
   * transaction (`bindHoldWaits`, @synap/database). Absent on a hold with no
   * `until` (nothing resumes it), and on one recorded before W2 (the backfill
   * made its Waits; they are matched by `since` and `until`).
   */
  waitId?: string;
  /**
   * The Wait that raises this hold's `reviewBy` (`until date:<reviewBy>`,
   * then a review signal): a second Wait, so the review never ends the
   * resume. Absent when the hold has no `until` or no `reviewBy`.
   */
  reviewWaitId?: string;
}

/**
 * The refusal an agent's pause without a hold gets — names the field and its
 * shape, so the agent can fix the call in one try.
 */
export const HOLD_REQUIRED_MESSAGE =
  'A pause must say what it waits on: pass `hold` with the move, e.g. { "on": "person" | "agent" | "external" | "thing" | "decision" | "date" | "nobody", "ref": "<who or what>", "reason": "<why>", "until": { "date": "<ISO date>" } or { "moves": "<entity|track|focus_session|playbook_run>:<id>" | "slot:<session id>/<slot key>", "to": "<status>" } or { "moves": "pr:<owner/name>#<n>" | "main:<owner/name>" | "job:<devbox job name>" | "ai:available" } or { "moves": "answer:<session id>/<slot key or label>" | "proposal:<proposal id>" } }. An agent cannot pause without one. Retry the same move with `hold` added.';

/**
 * The dev-fact forms of `until.moves`, in one line: what an agent reads in a
 * tool's text and in a refusal (HOLD_REQUIRED_MESSAGE spells the same forms).
 *
 * The fact is read under the hold OWNER's own events only (the hold-resume
 * worker), never the workspace-shared event floor: a hold ACTS on a fact, so
 * another member's recorded `dev.pr_merged` must not resume it.
 */
export const HOLD_DEV_MOVES_HELP =
  "'pr:<owner/name>#<n>' resumes when that pull request merges (to: 'closed' = when it is closed without merging; 'checks_failed' | 'checks_green' = when its required checks end red | green; 'settles' = the first of checks red, merged or closed); 'main:<owner/name>' when that repo's main is green again; 'job:<devbox job name>' when that devbox job finishes (to: 'passed' | 'failed' = only that verdict)";

/**
 * The AI form of `until.moves`, said only when a pause is refused (and in
 * `HOLD_REQUIRED_MESSAGE`), never in the tool descriptions: the pod's check
 * gate writes it, an agent rarely does, and every tool definition carries the
 * dev help above (the MCP token budget).
 */
const HOLD_AI_MOVES_HELP =
  "'ai:available' when this pod's AI is back (the person acts, never you)";

/**
 * The wait forms of `until.moves` (plan 07f8a997 "Agents wait on anything",
 * W1 part C), in one line: what an agent reads in a tool's text and in a
 * refusal. The slot or the proposal must be on a session the hold's owner owns.
 */
export const HOLD_WAIT_MOVES_HELP =
  "'answer:<session id>/<slot key or label>' resumes when the person answers that slot (of a session you own); 'proposal:<proposal id>' when that proposal (filed under a session you own) is no longer pending";

/** The refusal of a wait on a slot or a proposal that is not the waiter's own. */
export const HOLD_WAIT_NOT_YOURS_MESSAGE =
  "hold.until.moves names a slot or a proposal that is not on a session you own (or no such slot is declared there): an answer or a proposal can be waited on only on your own sessions. Check the session id and the slot's key or label.";

/** An agent's `on: "unspecified"`: the default a person gets, never an agent's answer. */
export const HOLD_UNSPECIFIED_BY_AGENT_MESSAGE =
  '`hold.on: "unspecified"` is not an answer an agent can give: say what the pause waits on (person, agent, external, thing, decision, date or nobody).';

/** `hold` given with a move that is not a pause. */
export const HOLD_NOT_A_PAUSE_MESSAGE =
  "`hold` only applies when the move pauses something. Remove it, or move to a paused status.";

/** `occurredAt` given with a call that moves no status. */
export const OCCURRED_AT_NOT_A_MOVE_MESSAGE =
  "`occurredAt` only applies to a status move. Remove it, or change the status.";

/** Said back when a move carried a hold or a time but the status did not change. */
export const MOVE_FACTS_IGNORED_NOTICE =
  "The status did not change, so the hold and occurredAt were ignored. Send them with a real status change.";

/** The refusal for a hold or a time sent with no move to carry it. */
export function moveFactsWithoutMoveMessage(given: {
  hold?: unknown;
  occurredAt?: unknown;
}): string {
  return given.hold ? HOLD_NOT_A_PAUSE_MESSAGE : OCCURRED_AT_NOT_A_MOVE_MESSAGE;
}

/** Default review window for an open-ended hold (plan Q2.2). */
export const HOLD_REVIEW_DAYS = { default: 14, run: 7, pipeline: 7 } as const;
export type HoldReviewBase = keyof typeof HOLD_REVIEW_DAYS;

/** How far back a move may say it happened (plan Q3.2). */
export const OCCURRED_AT_MAX_PAST_DAYS = 30;

const DAY_MS = 86_400_000;

/**
 * The subjects `until.moves` may name. A proposal is NOT one: `proposal:<id>`
 * is the WAIT form (`parseHoldWaitRef`: "no longer pending", owner-floored,
 * checked by the hold-resume worker whenever the proposal moves), so a second,
 * unfloored spelling of the same wait is not offered.
 */
const MOVES_SUBJECTS: readonly TransitionSubjectType[] = [
  "entity",
  "track",
  "focus_session",
  "playbook_run",
  "slot",
];

/**
 * A DEV FACT a hold can wait on (plan P1.4) — not a transition subject but a
 * fact a producer posts (`events/dev-loop.ts`):
 *  - `pr:<owner/name>#<n>`: the PR merged (`dev.pr_merged`), or with
 *    `to: "closed"` closed without merging (`dev.pr_closed`), or with
 *    `to: "checks_failed" | "checks_green"` its required checks ended red |
 *    green (the newest CI `ci.finished` of a ready PR after the pause began),
 *    or with `to: "settles"` the FIRST of those that ends the wait: checks
 *    red, merged or closed (a waiter that cannot know which comes first);
 *  - `main:<owner/name>`: the repo's main is green again — a
 *    `dev.repo_snapshot` observed after the pause began says `health: ok`;
 *  - `job:<name>`: the devbox job ended — its `ci.finished` (workflow
 *    `devbox <name>`) after the pause began; with `to: "passed" | "failed"`
 *    only that verdict.
 *  - `ai:available`: this pod's AI is available — the pod's latest pull of
 *    its AI availability from the Control Plane reads it available, checked
 *    after the pause began (`aiHoldMet`). The one spelling: AI has
 *    no name and no verdict. A check gate whose AI judge could not run for a
 *    payer state writes it; its resume re-grades the gate, never only
 *    un-pauses it.
 * Whether the fact is in is decided by `holdSettled` (pr / main / job,
 * over dev events) and `aiHoldMet` (ai, over the pod's availability), both
 * in `events/dev-hold.ts`.
 */
export type HoldDevRef =
  | { kind: "pr"; repo: string; number: number }
  | { kind: "main"; repo: string }
  | { kind: "job"; name: string }
  | { kind: "ai" };

/** The one `until.moves` an AI hold is written with. */
export const HOLD_AI_MOVES = "ai:available";

/** The `until.to` each dev fact accepts; absent = the first (pr) or any (job). */
export const HOLD_DEV_TO = {
  pr: ["merged", "closed", "checks_failed", "checks_green", "settles"],
  main: [],
  job: ["passed", "failed"],
  ai: [],
} as const satisfies Record<HoldDevRef["kind"], readonly string[]>;

const DEV_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DEV_JOB_RE = /^[A-Za-z0-9_.-]{1,200}$/;

/** `pr:<owner/name>#<n>` / `main:<owner/name>` / `job:<name>` / `ai:available` → its parts, else null. */
export function parseHoldDevRef(ref: string): HoldDevRef | null {
  const i = ref.indexOf(":");
  if (i <= 0) return null;
  const kind = ref.slice(0, i);
  const rest = ref.slice(i + 1).trim();
  if (kind === "pr") {
    const hash = rest.lastIndexOf("#");
    const repo = rest.slice(0, hash);
    const number = Number(rest.slice(hash + 1));
    return hash > 0 &&
      DEV_REPO_RE.test(repo) &&
      Number.isSafeInteger(number) &&
      number > 0
      ? { kind, repo, number }
      : null;
  }
  if (kind === "main")
    return DEV_REPO_RE.test(rest) ? { kind, repo: rest } : null;
  if (kind === "job")
    return DEV_JOB_RE.test(rest) ? { kind, name: rest } : null;
  if (kind === "ai") return rest === "available" ? { kind } : null;
  return null;
}

/**
 * The ONE spelling of a dev ref, as `until.moves` stores it (repo lowercased:
 * GitHub compares it case-insensitively), so the resume finds the hold by an
 * exact match on the indexed `until.moves` (0374).
 */
export function holdDevMovesRef(ref: HoldDevRef): string {
  switch (ref.kind) {
    case "pr":
      return `pr:${ref.repo.toLowerCase()}#${ref.number}`;
    case "main":
      return `main:${ref.repo.toLowerCase()}`;
    case "job":
      return `job:${ref.name}`;
    case "ai":
      return HOLD_AI_MOVES;
  }
}

/**
 * THE name of a dev fact, as a person reads it: `backend#539`, `backend main`,
 * `job kit-h` (the repo's name without its owner), `AI availability`. Every reader that names
 * what a dev hold waits on says these words: the hold line (`holdLine`,
 * `goal/marks.ts`), the waiting-on ref (`holdWaitingOnRef`, api) and the
 * watcher's dev signals.
 */
export function untilFactLabel(ref: HoldDevRef): string {
  switch (ref.kind) {
    case "pr":
      return `${repoName(ref.repo)}#${ref.number}`;
    case "main":
      return `${repoName(ref.repo)} main`;
    case "job":
      return `job ${ref.name}`;
    case "ai":
      return "AI availability";
  }
}

/** The same function under its first name (callers outside this file keep it). */
export const holdDevRefLabel = untilFactLabel;

const repoName = (repo: string) => repo.split("/").pop() ?? repo;

/**
 * A WAIT a hold can name (plan 07f8a997 W1 part C) — neither a transition
 * subject nor a dev fact, but a thing the person does:
 *  - `answer:<session id>/<slot>`: the person answered that slot (its key or
 *    its label) of that session;
 *  - `proposal:<proposal id>`: that proposal left `pending` (decided).
 * Both are the hold OWNER's own: the session (the proposal's session) must be
 * theirs, checked when the hold is set (`assertHoldWaitRefOwned`,
 * @synap/database) and again when it is evaluated (the hold-resume worker).
 */
export type HoldWaitRef =
  | { kind: "answer"; sessionId: string; slot: string }
  | { kind: "proposal"; proposalId: string };

/** Bound on a slot named by a wait (matches the slot doors' label bound). */
export const HOLD_WAIT_SLOT_MAX = 500;

/** `answer:<session id>/<slot>` / `proposal:<id>` → its parts, else null. */
export function parseHoldWaitRef(ref: string): HoldWaitRef | null {
  const i = ref.indexOf(":");
  if (i <= 0) return null;
  const kind = ref.slice(0, i);
  const rest = ref.slice(i + 1).trim();
  if (kind === "answer") {
    const slash = rest.indexOf("/");
    const sessionId = rest.slice(0, slash);
    const slot = rest.slice(slash + 1).trim();
    return slash > 0 &&
      isUuid(sessionId) &&
      slot.length > 0 &&
      slot.length <= HOLD_WAIT_SLOT_MAX
      ? { kind, sessionId: sessionId.toLowerCase(), slot }
      : null;
  }
  if (kind === "proposal") {
    return isUuid(rest) ? { kind, proposalId: rest.toLowerCase() } : null;
  }
  return null;
}

/** The ONE spelling of a wait ref, as `until.moves` stores it (ids lowercased). */
export function holdWaitMovesRef(ref: HoldWaitRef): string {
  return ref.kind === "answer"
    ? `answer:${ref.sessionId}/${ref.slot}`
    : `proposal:${ref.proposalId}`;
}

/** Does a declared slot answer to the name a wait gave (its key or its label, any case)? */
export function holdWaitSlotMatches(
  slot: { key?: unknown; label?: unknown } | null | undefined,
  name: string
): boolean {
  const want = name.trim().toLowerCase();
  const said = (v: unknown) =>
    typeof v === "string" && v.trim().toLowerCase() === want;
  return Boolean(slot) && (said(slot!.key) || said(slot!.label));
}

/** `entity:<id>` → its parts, or null when it names no transition subject. */
export function parseHoldMovesRef(
  ref: string
): { subjectType: TransitionSubjectType; subjectId: string } | null {
  const i = ref.indexOf(":");
  if (i <= 0) return null;
  const subjectType = ref.slice(0, i) as TransitionSubjectType;
  const subjectId = ref.slice(i + 1);
  return MOVES_SUBJECTS.includes(subjectType) && subjectId
    ? { subjectType, subjectId }
    : null;
}

/**
 * What an `until` NAMES, parsed (Waits plan W1, the one grammar): a calendar
 * moment (`date`: the text after `date:`, or a hold's `until.date`), a fact a
 * producer posts (`fact`: `pr:` / `main:` / `job:` / `ai:`), a wait on the
 * person (`wait`: `answer:` / `proposal:`), a space current with its template
 * (`template`, a question's and a Wait's only), or another thing's move
 * (`subject`). A question's `resolvesWhen` and a Wait's `until` read the same
 * shape (`parseWaitUntil`, `@synap-core/types/waits`).
 */
export type UntilTarget =
  | { kind: "date"; at: string }
  | { kind: "moot"; proposalId: string }
  | { kind: "template"; workspaceId: string }
  | { kind: "fact"; ref: HoldDevRef; to: string | null }
  | { kind: "wait"; ref: HoldWaitRef }
  | {
      kind: "subject";
      subjectType: TransitionSubjectType;
      subjectId: string;
      to: string | null;
    };

/**
 * THE classifier of a `moves` ref that is not a date: a fact first, then a
 * wait, then a subject; null when it names none of them. Every reader of the
 * grammar (the one rule, the one spelling, `parseWaitUntil`) goes through it.
 */
export function classifyUntilMoves(
  moves: string,
  to?: string | null
): Exclude<UntilTarget, { kind: "date" }> | null {
  const moot = parseMootRef(moves);
  if (moot) return moot;
  const template = parseTemplateRef(moves);
  if (template) return template;
  const fact = parseHoldDevRef(moves);
  if (fact) return { kind: "fact", ref: fact, to: to ?? null };
  const wait = parseHoldWaitRef(moves);
  if (wait) return { kind: "wait", ref: wait };
  const subject = parseHoldMovesRef(moves);
  return subject ? { kind: "subject", ...subject, to: to ?? null } : null;
}

/** The prefix of the reconciler's condition: nothing is left to decide in a proposal. */
export const UNTIL_MOOT_PREFIX = "moot:";

/**
 * `moot:<proposal id>`: the proposal has nothing left to decide (its target is
 * gone, or already holds what it proposes). The reconciler's own condition:
 * only a Wait's door takes it (`UntilProblemOptions.mootRef`), never a hold or
 * a question's `resolvesWhen`.
 */
export function parseMootRef(
  ref: string
): { kind: "moot"; proposalId: string } | null {
  if (!ref.startsWith(UNTIL_MOOT_PREFIX)) return null;
  const id = ref.slice(UNTIL_MOOT_PREFIX.length).trim();
  return isUuid(id) ? { kind: "moot", proposalId: id.toLowerCase() } : null;
}

/** The prefix of a space's own condition: it is current with its template. */
export const UNTIL_TEMPLATE_PREFIX = "template:";

/**
 * `template:<workspace id>`: that space is up to date with its template and
 * the packs on it (template health). A STATE the pod reads now, like
 * `ai:available`, not a fact a producer posts. A Wait's door and a question's
 * `resolvesWhen` take it (`UntilProblemOptions.templateRef`), never a hold.
 */
export function parseTemplateRef(
  ref: string
): { kind: "template"; workspaceId: string } | null {
  if (!ref.startsWith(UNTIL_TEMPLATE_PREFIX)) return null;
  const id = ref.slice(UNTIL_TEMPLATE_PREFIX.length).trim();
  return isUuid(id)
    ? { kind: "template", workspaceId: id.toLowerCase() }
    : null;
}

/** THE ONE SPELLING of a `moves` ref (ids and repos lowercased where the ref says so). */
export function untilMovesRef(
  target: Exclude<UntilTarget, { kind: "date" }>
): string {
  switch (target.kind) {
    case "moot":
      return `${UNTIL_MOOT_PREFIX}${target.proposalId}`;
    case "template":
      return `${UNTIL_TEMPLATE_PREFIX}${target.workspaceId}`;
    case "fact":
      return holdDevMovesRef(target.ref);
    case "wait":
      return holdWaitMovesRef(target.ref);
    case "subject":
      return `${target.subjectType}:${target.subjectId}`;
  }
}

function isoTime(v: string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? NaN : t;
}

/**
 * THE `date:` FORM of `until.moves` (Waits plan W1, one grammar): a calendar
 * moment named the way every other ref is, by a prefix. A Wait and a
 * question's `resolvesWhen` spell a date this way; a HOLD keeps its older
 * `until: { date }` input, read as `date:<ISO instant>` once recorded
 * (`waitUntilOf`, `@synap-core/types/waits`). A hold's `moves` never takes it
 * (the hold sweep resumes on `until.date` only).
 */
export const UNTIL_DATE_PREFIX = "date:";

const DATE_ONLY_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
/**
 * An ISO-8601 instant WITH its offset: a moment with no zone is a different
 * moment on every device. THE one shape: an ask's `answerBy`
 * (`isAskInstant`, `../ask`) calls {@link isIsoInstant}, and a question's
 * `resolvesWhen` reads the grammar here. This leaf module (relay and the
 * browser read it) does not pull in `../ask` and its zod schemas.
 */
const DATE_INSTANT_RE =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$/;

/** True for an ISO-8601 instant with an offset that names a real moment. */
export function isIsoInstant(value: unknown): value is string {
  return (
    typeof value === "string" &&
    DATE_INSTANT_RE.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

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
 * What a `date:` ref names: a calendar `day` (`2026-12-15`, read in the
 * owner's time zone, plan decision W5) or an `instant` with its offset; null
 * when the text after `date:` is neither, or names a day the calendar lacks.
 */
export function parseUntilDate(
  value: string
): { kind: "day"; day: string } | { kind: "instant"; at: string } | null {
  // A whole day is THE one date rule's (`wholeDayOf`, `../time/zone`): the
  // day itself, or that day at midnight with no or a zero offset (a hold's
  // `{ date }` is recorded that way). Never an instant at midnight UTC.
  const day = wholeDayOf(value);
  if (day) return { kind: "day", day };
  if (DATE_ONLY_RE.test(value)) return null;
  return isIsoInstant(value) && startsWithRealDay(value)
    ? { kind: "instant", at: value }
    : null;
}

/**
 * The first instant of calendar `day` in `timeZone` (UTC when none or
 * unknown): when a day-only `date:` is due (plan decision W5). Lives here so
 * the one `until` rule ({@link untilProblem}) can judge "already past" by it;
 * `@synap-core/types/waits` re-exports it.
 */
export function waitDayStart(day: string, timeZone?: string | null): Date {
  // THE TRIGGER rule (`startsAtIn`): a date fires at its day's START in the
  // owner's zone. An unknown zone is the owner's setting gone stale, not a
  // reason to refuse the Wait: the day is read in UTC.
  return new Date(startsAtIn(day, timeZone || undefined)!);
}

/** How one `until` is judged: whose words, and which forms it takes. */
export interface UntilProblemOptions {
  /** The field the words name (`hold.until`, `resolvesWhen`, `wait.until`). Default `hold.until`. */
  field?: string;
  /**
   * The `date:` form of `moves` is accepted (a Wait's and a question's
   * grammar). Off for a hold: its date is `until.date`.
   */
  dateRef?: boolean;
  /**
   * The reconciler's `moot:<proposal id>` form is accepted (a Wait's grammar
   * only). Off for a hold and a question: they cannot name it.
   */
  mootRef?: boolean;
  /**
   * The `template:<workspace id>` form is accepted (a Wait's and a question's
   * grammar). Off for a hold: hold-resume does not read it.
   */
  templateRef?: boolean;
  /** What a date must lie ahead of; absent = the shape alone is judged. */
  now?: Date;
  /** Shape only (an approved replay): a date that passed meanwhile is no fault. */
  shapeOnly?: boolean;
  /**
   * The owner's IANA zone: a day-only `date:` is due at the start of that day
   * in it (UTC when absent or unknown), and is "already past" by it.
   */
  timeZone?: string | null;
}

/**
 * THE ONE `until` RULE (Waits plan W1): what is wrong with an `until`, or
 * null — for a hold's `until`, a question's `resolvesWhen` and a Wait's
 * `until`, in each one's own words (`field`). `until.date` (and a `date:`
 * ref, when a `now` is given) must lie ahead; `moves` must name a transition
 * subject, a dev fact (with a `to` that fact accepts), a wait, or (`dateRef`)
 * a `date:`.
 */
export function untilProblem(
  until: HoldUntil | null | undefined,
  opts: UntilProblemOptions = {}
): string | null {
  const field = opts.field ?? "hold.until";
  const ahead = (t: number) =>
    !opts.shapeOnly && opts.now != null && t <= opts.now.getTime();
  if (until && "date" in until) {
    // A hold's date is a TRIGGER: a whole day resumes at its START in the
    // owner's zone (`startsAtIn`); a time with no offset is read there too.
    const t =
      until.date == null || until.date === ""
        ? null
        : (startsAtIn(until.date, opts.timeZone || undefined) ?? NaN);
    if (t === null || Number.isNaN(t)) {
      return `${field}.date must be an ISO date.`;
    }
    if (ahead(t)) {
      return `${field}.date must be in the future.`;
    }
  } else if (until && "moves" in until) {
    const moves = until.moves.trim();
    if (opts.dateRef && moves.startsWith(UNTIL_DATE_PREFIX)) {
      if (until.to != null) {
        return `${field}.to does not apply to "${UNTIL_DATE_PREFIX}": remove it.`;
      }
      const date = parseUntilDate(moves.slice(UNTIL_DATE_PREFIX.length));
      if (!date) {
        return `${field} '${UNTIL_DATE_PREFIX}' must be followed by an ISO day (2026-12-15) or an instant with its offset (2026-12-15T17:00:00Z).`;
      }
      const dueAt =
        date.kind === "instant"
          ? Date.parse(date.at)
          : waitDayStart(date.day, opts.timeZone).getTime();
      if (ahead(dueAt)) {
        return `${field} '${UNTIL_DATE_PREFIX}' must be in the future.`;
      }
      return null;
    }
    const target = classifyUntilMoves(until.moves);
    if (target?.kind === "moot") {
      if (!opts.mootRef) {
        return `${field}.moves "${UNTIL_MOOT_PREFIX}" is the reconciler's own condition: it is not offered here.`;
      }
      if (until.to != null) {
        return `${field}.to does not apply to "${UNTIL_MOOT_PREFIX}": remove it.`;
      }
    } else if (target?.kind === "template") {
      if (!opts.templateRef) {
        return `${field}.moves "${UNTIL_TEMPLATE_PREFIX}" closes a question (its resolvesWhen): it is not offered here.`;
      }
      if (until.to != null) {
        return `${field}.to does not apply to "${UNTIL_TEMPLATE_PREFIX}": remove it.`;
      }
    } else if (target?.kind === "wait") {
      if (until.to != null) {
        return `${field}.to does not apply to "${target.ref.kind}:": remove it.`;
      }
    } else if (target?.kind === "fact") {
      const accepted: readonly string[] = HOLD_DEV_TO[target.ref.kind];
      if (until.to != null && !accepted.includes(until.to)) {
        return accepted.length
          ? `${field}.to for "${target.ref.kind}:" must be ${accepted.join(" or ")}.`
          : `${field}.to does not apply to "${target.ref.kind}:": remove it.`;
      }
    } else if (!target) {
      const forms = `${field}.moves must be "<${MOVES_SUBJECTS.join("|")}>:<id>", a dev fact: ${HOLD_DEV_MOVES_HELP}; ${HOLD_AI_MOVES_HELP}, or a wait: ${HOLD_WAIT_MOVES_HELP}.`;
      const more = [
        ...(opts.templateRef
          ? [`'${UNTIL_TEMPLATE_PREFIX}<space id>' (that space is up to date)`]
          : []),
        ...(opts.dateRef ? [`'${UNTIL_DATE_PREFIX}<ISO>'`] : []),
      ];
      return more.length ? `${forms} Or ${more.join(", or ")}.` : forms;
    }
  }
  return null;
}

/**
 * A STORED `until` THE RULE REFUSES, re-spelled so it passes (W-off-c), or
 * null when no safe re-spelling exists. For a hold recorded before a rule
 * tightened, or by a path that skipped it: its Waits are made from the
 * repaired `until` (`holdWaitInputs`, @synap/database), the transition log
 * itself is never rewritten. Each repair keeps what the hold waits for:
 *  - `moves` and `to` trimmed; an empty `to` dropped;
 *  - a `to` where none applies (a wait on the person or a proposal, a
 *    `date:` ref, a fact that takes none: `main:`, `ai:`) dropped;
 *  - a fact's `to` in another case lowercased, when the lowercase is one the
 *    fact accepts.
 * A `moves` that names nothing, or a fact's `to` it does not accept, has no
 * repair. An `until` the rule already accepts is returned as it is. Pure.
 */
export function repairHoldUntil(
  until: HoldUntil | null | undefined,
  opts: Pick<UntilProblemOptions, "dateRef"> = {}
): HoldUntil | null {
  if (!until) return null;
  const valid = (u: HoldUntil) =>
    untilProblem(u, { dateRef: opts.dateRef, shapeOnly: true }) === null;
  if (valid(until)) return until;
  if (!("moves" in until)) return null;
  const moves = until.moves.trim();
  const rawTo = typeof until.to === "string" ? until.to.trim() : undefined;
  let to: string | undefined = rawTo ? rawTo : undefined;
  if (opts.dateRef && moves.startsWith(UNTIL_DATE_PREFIX)) {
    to = undefined;
  } else {
    const target = classifyUntilMoves(moves);
    if (!target) return null;
    if (target.kind === "wait") to = undefined;
    if (target.kind === "fact" && to !== undefined) {
      const accepted: readonly string[] = HOLD_DEV_TO[target.ref.kind];
      if (accepted.length === 0) to = undefined;
      else if (!accepted.includes(to) && accepted.includes(to.toLowerCase())) {
        to = to.toLowerCase();
      }
    }
  }
  const repaired: HoldUntil = to === undefined ? { moves } : { moves, to };
  return valid(repaired) ? repaired : null;
}

/**
 * What is wrong with a hold a mover gave, or null. `until.date` and
 * `reviewBy` must lie ahead (a passed date would resume or nag at once);
 * `until` is judged by THE one rule ({@link untilProblem}).
 */
export function holdProblem(
  hold: Hold,
  now: Date,
  /**
   * Shape only (an approved replay): a date that passed while the proposal
   * waited is not a fault — the hourly sweep resumes a passed `until.date`.
   */
  opts: { shapeOnly?: boolean } = {}
): string | null {
  if (!(HOLD_ON as readonly string[]).includes(hold.on)) {
    return `hold.on must be one of ${HOLD_ON.join(" | ")}.`;
  }
  const until = untilProblem(hold.until, {
    now,
    shapeOnly: opts.shapeOnly,
  });
  if (until) return until;
  const review = isoTime(hold.reviewBy);
  if (
    review !== null &&
    (Number.isNaN(review) || (!opts.shapeOnly && review <= now.getTime()))
  ) {
    return "hold.reviewBy must be an ISO date in the future.";
  }
  return null;
}

/**
 * The hold as it is recorded: `reviewBy` defaulted when nothing would resume
 * it on a date (plan: no pause is open-ended), plus the server's fields.
 */
export function recordHold(
  hold: Hold,
  at: { resumeTo: string | null; since: Date; base?: HoldReviewBase | null }
): RecordedHold {
  const datedResume = hold.until != null && "date" in hold.until;
  // Stored in ONE stamp shape (`toISOString`), so the watcher compares it as
  // text and never casts a value written another way.
  const given = hold.reviewBy ? Date.parse(hold.reviewBy) : NaN;
  const reviewBy = Number.isFinite(given)
    ? new Date(given).toISOString()
    : datedResume
      ? null
      : new Date(
          at.since.getTime() + HOLD_REVIEW_DAYS[at.base ?? "default"] * DAY_MS
        ).toISOString();
  return {
    on: hold.on,
    ref: hold.ref ?? null,
    reason: hold.reason ?? null,
    // A WHOLE DAY stays the day (`2026-12-18`, THE ONE DATE RULE): it
    // resumes at the start of the owner's day, so an instant at midnight UTC
    // would say a time it never fires at (round 2, 18 Dec 2026). A time is
    // stored as its ISO instant. A dev ref in its one spelling, so its fact
    // finds it by exact match.
    until:
      hold.until && "date" in hold.until
        ? { date: recordedHoldDate(hold.until.date) }
        : (canonicalMoves(hold.until) ?? null),
    reviewBy,
    // Recorded only when asked: every hold without it keeps its shape.
    ...(hold.wake === true ? { wake: true } : {}),
    resumeTo: at.resumeTo,
    since: at.since.toISOString(),
  };
}

/** A hold's `until.date` as stored: the day of a whole day, else the ISO instant. */
function recordedHoldDate(date: string): string {
  return wholeDayOf(date) ?? new Date(date).toISOString();
}

/**
 * When a dated hold resumes, as an instant (ISO): THE TRIGGER rule
 * (`startsAtIn`), the start of a whole day in the owner's zone `tz`; a time
 * at its instant. Reads old stored values too (a day recorded at midnight
 * UTC is that day). Null when the hold has no date or it does not parse.
 */
export function holdResumesAt(
  hold: Pick<Hold, "until">,
  tz?: string | null
): string | null {
  const until = hold.until;
  if (!until || !("date" in until)) return null;
  const at = startsAtIn(String(until.date), tz || undefined);
  return at === null ? null : new Date(at).toISOString();
}

function canonicalMoves(
  until: Exclude<HoldUntil, { date: string }> | null | undefined
): HoldUntil | null | undefined {
  if (!until) return until;
  const target = classifyUntilMoves(until.moves);
  // A subject ref is kept as the mover spelled it (its id is the thing's own).
  return target && target.kind !== "subject"
    ? { ...until, moves: untilMovesRef(target) }
    : until;
}

/** The hold a person's or the system's pause gets when it gives none. */
export const UNSPECIFIED_HOLD: Hold = { on: "unspecified" };

/**
 * When a move happened. `occurredAt` defaults to now; it may lie up to
 * {@link OCCURRED_AT_MAX_PAST_DAYS} days back, never ahead. A move that says
 * it happened earlier than it is recorded is `backdated` (a correction is a
 * new record, never an edit of an old one).
 */
export function resolveOccurredAt(
  occurredAt: string | Date | null | undefined,
  now: Date = new Date()
):
  | { ok: true; occurredAt: Date; recordedAt: Date; backdated: boolean }
  | { ok: false; message: string } {
  if (occurredAt == null || occurredAt === "") {
    return { ok: true, occurredAt: now, recordedAt: now, backdated: false };
  }
  const at = occurredAt instanceof Date ? occurredAt : new Date(occurredAt);
  if (Number.isNaN(at.getTime())) {
    return { ok: false, message: "occurredAt must be an ISO date-time." };
  }
  if (at.getTime() > now.getTime()) {
    return { ok: false, message: "occurredAt cannot be in the future." };
  }
  if (now.getTime() - at.getTime() > OCCURRED_AT_MAX_PAST_DAYS * DAY_MS) {
    return {
      ok: false,
      message: `occurredAt may be at most ${OCCURRED_AT_MAX_PAST_DAYS} days in the past.`,
    };
  }
  return {
    ok: true,
    occurredAt: at,
    recordedAt: now,
    backdated: at.getTime() < now.getTime(),
  };
}

/**
 * A `to` that names no status but the END of the awaited thing: any move
 * into a terminal category (done or lost). A Wait on a run's child closing,
 * cancelled or failed alike, waits `{ moves: "focus_session:<id>", to:
 * "ended" }` (Waits plan W5a); without it a wait on a move with no `to`
 * wakes on ANY move. Read by the Wait's rule (`subjectWaitMet`).
 */
export const UNTIL_TO_ENDED = "ended";

/**
 * Whether the awaited thing's move wakes a hold: any move of it, or only one
 * that lands on `until.to` (a status key, or a category).
 */
export function holdWokenBy(
  until: HoldUntil | null | undefined,
  moved: {
    subjectType: string;
    subjectId: string;
    to: string;
    category: string;
  }
): boolean {
  if (!until || !("moves" in until)) return false;
  if (until.moves !== `${moved.subjectType}:${moved.subjectId}`) return false;
  return (
    until.to == null || until.to === moved.to || until.to === moved.category
  );
}

export type MoveHoldDecision =
  | { ok: true; hold: RecordedHold | null }
  | {
      ok: false;
      code: "HOLD_REQUIRED" | "HOLD_INVALID" | "HOLD_NOT_A_PAUSE";
      message: string;
    };

/**
 * THE HOLD RULE, one place for every door (an entity's `moveStatus`, a goal's
 * status door, `setSessionStatus`):
 *  - not a pause: no hold (one given is refused, never dropped);
 *  - between two paused statuses with no new hold: the hold it had carries on
 *    (`current`, read off the log), so the reaper's `paused → stale` does not
 *    erase a person's "until 10 Nov";
 *  - into a pause: the mover's hold, checked; none from an AGENT is refused;
 *    none from a person or the system is `fallback` (default `unspecified`).
 * `resumeTo` is the status the pause began from, kept across carried moves.
 */
export function decideMoveHold(input: {
  from: string | null;
  fromCategory: string | null;
  toCategory: string;
  actorKind: "human" | "agent" | "system";
  /**
   * A person approved this move (a proposal replay): an agent's pause filed
   * without a hold (before holds existed) is then recorded `unspecified`,
   * never refused after the person said yes.
   */
  approved?: boolean;
  given?: Hold | null;
  /** The hold in force when the thing is already paused. */
  current?: RecordedHold | null;
  /** What a person's or the system's pause records when it gives none. */
  fallback?: Hold;
  /** When the pause began (the move's `occurredAt`). */
  since: Date;
  /** When the move is recorded: what a hold's dates must lie ahead of. */
  now?: Date;
  base?: HoldReviewBase | null;
  /**
   * The subject has a holder a resume can wake (a session): only then may a
   * hold carry `wake`. Every other door refuses it.
   */
  wakeable?: boolean;
}): MoveHoldDecision {
  const given = input.given ?? null;
  if (given?.wake === true && !input.wakeable) {
    return {
      ok: false,
      code: "HOLD_INVALID",
      message: HOLD_WAKE_NOT_A_SESSION_MESSAGE,
    };
  }
  if (input.toCategory !== "paused") {
    return given
      ? {
          ok: false,
          code: "HOLD_NOT_A_PAUSE",
          message: HOLD_NOT_A_PAUSE_MESSAGE,
        }
      : { ok: true, hold: null };
  }
  const alreadyPaused = input.fromCategory === "paused";
  if (alreadyPaused && !given && input.current) {
    return { ok: true, hold: input.current };
  }
  const resumeTo = alreadyPaused
    ? (input.current?.resumeTo ?? null)
    : input.from;
  if (given) {
    if (
      given.on === "unspecified" &&
      input.actorKind === "agent" &&
      !input.approved
    ) {
      return {
        ok: false,
        code: "HOLD_INVALID",
        message: HOLD_UNSPECIFIED_BY_AGENT_MESSAGE,
      };
    }
    const problem = holdProblem(given, input.now ?? new Date(), {
      shapeOnly: input.approved,
    });
    if (problem) return { ok: false, code: "HOLD_INVALID", message: problem };
    return {
      ok: true,
      hold: recordHold(given, {
        resumeTo,
        since: input.since,
        base: input.base,
      }),
    };
  }
  // Already paused with no hold on record (paused or reaped before holds
  // existed): it is not a NEW pause, so nothing is asked of the mover — the
  // fallback is recorded, as the pre-governance checks assume.
  if (input.actorKind === "agent" && !input.approved && !alreadyPaused) {
    return { ok: false, code: "HOLD_REQUIRED", message: HOLD_REQUIRED_MESSAGE };
  }
  return {
    ok: true,
    hold: recordHold(input.fallback ?? UNSPECIFIED_HOLD, {
      resumeTo,
      since: input.since,
      base: input.base,
    }),
  };
}
