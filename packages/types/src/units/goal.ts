/**
 * WHAT A GOAL HOLDS — the pure half (work model W2, 2026-10-23).
 *
 * A goal (a track, `project_tracks`) holds an end state, 0 or 2–5 criteria,
 * drop conditions, a kind of work and an uncertainty level; per criterion, an
 * acceptance. Everything here that is not stored is DERIVED, never a second
 * store: a goal criterion's mark comes from the session criteria of the same
 * key in the sessions filed into the goal (their `session_evaluations` rows,
 * read by the same `latestEvaluationPerCriterion` a session's verdict uses);
 * "in review" and "waiting on" are marks, never statuses.
 *
 * PURE and dependency-free: the pod, Relay, the browser and the CLI import the
 * same answer. Words: `@synap-core/types/vocabulary` (`resolveGoal*Label`).
 */

import {
  latestEvaluationPerCriterion,
  type EvaluationRowLike,
  type EvaluatorKind,
} from "../focus-sessions/verdict.js";
import type {
  CRITERION_CHECK_MEANING_LABELS,
  GOAL_ACCEPTANCE_LABELS,
  GOAL_CRITERION_MARK_LABELS,
  OPERATION_PERIOD_MARK_LABELS,
  TRACK_UNCERTAINTY_LABELS,
  TRACK_WORK_KIND_LABELS,
  WAITING_ON_REASON_LABELS,
} from "../vocabulary/index.js";
import type {
  PullRequestChecks,
  PullRequestState,
} from "../events/pr-state.js";
import type { AiAvailabilityKind } from "../ai-availability/index.js";
import type { HoldDevRef, HoldOn } from "../lifecycle/hold.js";
import type {
  ThingBlockerBlocks,
  ThingBlockerClearedBy,
} from "./thing-blocker.js";
import {
  WAIT_BALLS,
  WAIT_KIND_BALL,
  WAIT_KIND_FROM,
  isWaitKind,
  type WaitKind,
} from "./wait-kind.js";

// ── kind of work and uncertainty (decision 4) ──────────────────────────────

/**
 * The KIND of work a goal is (decision 4). Proposed by the AI, confirmed by a
 * person (`kindConfirmedBy/At` on the track). Stored as `project_tracks.work_kind`
 * (the CHECK constraint spells the same set — migration 0345).
 *
 * `pathway` (P6, pathways plan 368179d7): a person's growth, or a one-off
 * long plan lived once (fund to seed, move the office): the goal is the lens
 * over a root session, its child steps (`blocked_by`, born planned) and the
 * decisions on the way. Taught in skill `from-intent` §2d.
 */
export const TRACK_WORK_KINDS = [
  "project",
  "flow",
  "operation",
  "investigation",
  "incident",
  "commission",
  "pathway",
] as const;
export type TrackWorkKind = (typeof TRACK_WORK_KINDS)[number];

/** How well the way to the end is known (decision 4) — `project_tracks.uncertainty`. */
export const TRACK_UNCERTAINTY_LEVELS = [
  "clear",
  "complicated",
  "complex",
  "chaotic",
  "unknown",
] as const;
export type TrackUncertainty = (typeof TRACK_UNCERTAINTY_LEVELS)[number];

export function isTrackWorkKind(v: unknown): v is TrackWorkKind {
  return (
    typeof v === "string" && (TRACK_WORK_KINDS as readonly string[]).includes(v)
  );
}

export function isTrackUncertainty(v: unknown): v is TrackUncertainty {
  return (
    typeof v === "string" &&
    (TRACK_UNCERTAINTY_LEVELS as readonly string[]).includes(v)
  );
}

// ── criteria on a goal (decision 1) ────────────────────────────────────────

/**
 * A goal with NO criteria is a lasting goal. A goal WITH criteria has 2 to 5
 * (decision 1): one is a task, six is a plan. The goal write door refuses
 * any other count.
 */
export const GOAL_CRITERIA_MIN = 2;
export const GOAL_CRITERIA_MAX = 5;
/** The longest a goal's end state may be, in characters. */
export const GOAL_END_STATE_MAX = 2000;

/** `null` = allowed; otherwise the refusal in words an agent can act on. */
export function checkGoalCriteriaCount(count: number): string | null {
  if (count === 0) return null;
  if (count >= GOAL_CRITERIA_MIN && count <= GOAL_CRITERIA_MAX) return null;
  return `A goal has no criteria (it stays open as long as it matters) or ${GOAL_CRITERIA_MIN} to ${GOAL_CRITERIA_MAX} of them — not ${count}.`;
}

// ── R5: what kind of check a criterion is ──────────────────────────────────

/**
 * R5 — WHAT KIND of check a criterion is, in people's words. A MEANING
 * layer, never a stored evaluator: each word maps onto the four stored
 * evaluator kinds ({@link CHECK_MEANING_EVALUATORS}).
 *
 *   measured         — a number or a fact a machine checks (evidence, capability)
 *   judged           — a person's call (an AI judge may advise; it never accepts)
 *   handed_over      — a deliverable handed over (its evidence, or a person's grade)
 *   learning         — about the METHOD, not the answer (R7: `about: "method"`)
 *   decided_outside  — an outside party decides; recorded as a person's grade
 *                      with the source attached (rationale / evidence)
 *   certified        — a third party certifies; the same, with the certificate
 *
 * Mirrored by `CRITERION_CHECK_MEANINGS` in `@synap/playbooks` (the criterion
 * reader), pinned equal by `api/__tripwires__/criterion-meaning-parity.test.ts`.
 */
export const CRITERION_CHECK_MEANINGS = [
  "measured",
  "judged",
  "handed_over",
  "learning",
  "decided_outside",
  "certified",
] as const;
export type CriterionCheckMeaning = (typeof CRITERION_CHECK_MEANINGS)[number];

/** R7 — what a criterion is about: the result (default) or the method. */
export const CRITERION_ABOUT = ["result", "method"] as const;
export type CriterionAbout = (typeof CRITERION_ABOUT)[number];

/**
 * THE mapping, defined once: the stored evaluator kinds (`check.kind`) a
 * criterion of each meaning may be checked by. `learning` is about WHAT is
 * checked (the method), so any evaluator fits.
 */
export const CHECK_MEANING_EVALUATORS = {
  measured: ["evidence", "capability"],
  judged: ["human", "judge"],
  handed_over: ["evidence", "human"],
  learning: ["evidence", "capability", "judge", "human"],
  decided_outside: ["human"],
  certified: ["human"],
} as const satisfies Record<CriterionCheckMeaning, readonly EvaluatorKind[]>;

/** The fields of a criterion the goal rules read — structural, any copy fits. */
export interface GoalCriterionLike {
  key: string;
  statement?: string;
  /** Absent = true. */
  required?: boolean;
  check: { kind: EvaluatorKind };
  checkKind?: string | null;
  about?: string | null;
}

/**
 * The meaning of a criterion: its declared `checkKind`; else `learning` when
 * it is about the method; else the evaluator's own (evidence / capability →
 * measured, a person or an AI judge → judged).
 */
export function criterionMeaning(c: GoalCriterionLike): CriterionCheckMeaning {
  if (
    c.checkKind &&
    (CRITERION_CHECK_MEANINGS as readonly string[]).includes(c.checkKind)
  ) {
    return c.checkKind as CriterionCheckMeaning;
  }
  if (c.about === "method") return "learning";
  return c.check.kind === "evidence" || c.check.kind === "capability"
    ? "measured"
    : "judged";
}

/**
 * Refuse a criterion whose declared meaning its check cannot carry — a
 * `measured` criterion graded by a person is not measured. `null` = coherent.
 */
export function checkCriterionMeaning(c: GoalCriterionLike): string | null {
  if (!c.checkKind) return null;
  if (!(CRITERION_CHECK_MEANINGS as readonly string[]).includes(c.checkKind)) {
    return `Criterion "${c.key}": checkKind must be one of ${CRITERION_CHECK_MEANINGS.join(", ")}.`;
  }
  const meaning = c.checkKind as CriterionCheckMeaning;
  const allowed: readonly EvaluatorKind[] = CHECK_MEANING_EVALUATORS[meaning];
  if (!allowed.includes(c.check.kind)) {
    return `Criterion "${c.key}": a ${meaning} criterion is checked by ${allowed.join(" or ")}, not ${c.check.kind}.`;
  }
  if (meaning === "learning" && c.about === "result") {
    return `Criterion "${c.key}": a learning criterion is about the method — set about to "method" or omit it.`;
  }
  return null;
}

// ── the check a grade was made against ─────────────────────────────────────

/** What a criterion asks and how it is checked: what a grade is ABOUT. */
export interface CriterionCheckContract {
  statement: string;
  check: {
    kind: string;
    capability?: string | null;
    evidenceKey?: string | null;
    params?: Record<string, unknown> | null;
  };
}

/** JSON with every object's keys sorted: `{a, b}` equals `{b, a}`. */
function canonicalJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        )
      : x
  );
}

/**
 * Do two criteria under the same `key` ask the SAME thing, checked the same
 * way? The statement (where an evidence check's bar is written) and the check
 * with its params (where a measure's bar is). An evidence check that names no
 * evidence key reads as its own key, as the write schema stores it.
 */
export function sameCriterionCheck(
  key: string,
  a: CriterionCheckContract,
  b: CriterionCheckContract
): boolean {
  const evidenceKey = (c: CriterionCheckContract) =>
    c.check.kind === "evidence" ? c.check.evidenceKey || key : null;
  return (
    a.statement.trim() === b.statement.trim() &&
    a.check.kind === b.check.kind &&
    (a.check.capability ?? null) === (b.check.capability ?? null) &&
    evidenceKey(a) === evidenceKey(b) &&
    canonicalJson(a.check.params ?? null) ===
      canonicalJson(b.check.params ?? null)
  );
}

/** `minCount` / `min_count` → "min count": a check's own names, in words. */
const fieldWords = (name: string): string =>
  name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase();

/** Who or what makes each kind of check, in words. */
const CHECKED_BY: Record<string, string> = {
  human: "a person",
  judge: "an AI judge",
  capability: "a measure",
};

/** A check's settings as `path → value`, params flattened. */
function checkSettings(
  key: string,
  check: CriterionCheckContract["check"]
): Map<string, string> {
  const out = new Map<string, string>([
    ["checked by", CHECKED_BY[check.kind] ?? check.kind],
  ]);
  if (check.capability) out.set("capability", check.capability);
  if (check.kind === "evidence") out.set("evidence", check.evidenceKey || key);
  const walk = (value: unknown, path: string[]) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [k, v] of Object.entries(value)) walk(v, [...path, k]);
    } else if (value !== undefined) {
      out.set(
        path.map(fieldWords).join(" "),
        typeof value === "string" ? value : JSON.stringify(value)
      );
    }
  };
  for (const [k, v] of Object.entries(check.params ?? {})) walk(v, [k]);
  return out;
}

/**
 * WHAT DIFFERS between the check a criterion asks and the one a run made, each
 * in its own words: the statements when they are not the same, and only the
 * settings that are not ("threshold 90" against "threshold 50"). Both empty
 * exactly when `sameCriterionCheck`.
 */
export function criterionCheckDifference(
  key: string,
  asked: CriterionCheckContract,
  checked: CriterionCheckContract
): { asked: string; checked: string } {
  const a: string[] = [];
  const b: string[] = [];
  if (asked.statement.trim() !== checked.statement.trim()) {
    a.push(asked.statement.trim());
    b.push(checked.statement.trim());
  }
  const from = checkSettings(key, asked.check);
  const to = checkSettings(key, checked.check);
  for (const name of new Set([...from.keys(), ...to.keys()])) {
    if (from.get(name) === to.get(name)) continue;
    a.push(from.has(name) ? `${name} ${from.get(name)}` : `no ${name}`);
    b.push(to.has(name) ? `${name} ${to.get(name)}` : `no ${name}`);
  }
  return { asked: a.join(", "), checked: b.join(", ") };
}

// ── R2: acceptance ─────────────────────────────────────────────────────────

/**
 * What the goal's judge decided about a claimed criterion (R2) — stored on the
 * goal criterion entry (`acceptance`), written ONLY by the acceptance door.
 * "Waiting" is not stored: it is a claim with no decision yet.
 */
export const GOAL_ACCEPTANCE_DECISIONS = [
  "accepted",
  "changes_asked",
  "rejected",
] as const;
export type GoalAcceptanceDecision = (typeof GOAL_ACCEPTANCE_DECISIONS)[number];

/** Acceptance as a reader sees it — the decisions plus the derived `waiting`. */
export const GOAL_ACCEPTANCE_STATES = [
  "waiting",
  ...GOAL_ACCEPTANCE_DECISIONS,
] as const;
export type GoalAcceptanceState = (typeof GOAL_ACCEPTANCE_STATES)[number];

/** The stored record of a judge's decision on one goal criterion. */
export interface GoalCriterionAcceptance {
  decision: GoalAcceptanceDecision;
  /** The person who decided. */
  by: string;
  /** ISO-8601. */
  at: string;
  /** Why, in words — what to change, or why it was rejected. */
  note?: string;
}

/** Read a stored acceptance — tolerant: anything malformed reads as none. */
export function readGoalCriterionAcceptance(
  raw: unknown
): GoalCriterionAcceptance | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (
    !(GOAL_ACCEPTANCE_DECISIONS as readonly unknown[]).includes(r.decision) ||
    typeof r.by !== "string" ||
    !r.by ||
    typeof r.at !== "string" ||
    Number.isNaN(new Date(r.at).getTime())
  ) {
    return null;
  }
  return {
    decision: r.decision as GoalAcceptanceDecision,
    by: r.by,
    at: r.at,
    ...(typeof r.note === "string" && r.note.trim()
      ? { note: r.note.trim() }
      : {}),
  };
}

/** Who is trying to accept a criterion. */
export type GoalAcceptor =
  | {
      kind: "person";
      /** The goal's judge (until participants exist: its owner). */
      isJudge: boolean;
    }
  | { kind: "agent" }
  | {
      kind: "automatic";
      /** The check's evaluator worked the run it checks (R9). */
      isAuthor: boolean;
    };

/**
 * WHO MAY ACCEPT a goal criterion (R2, R9) — one answer for the door and the
 * derivation. An agent never; a person only as the goal's judge; an
 * automatic check only a MEASURED criterion, and never the author's own work.
 * `null` = allowed; otherwise why not.
 */
export function mayAcceptGoalCriterion(
  criterion: GoalCriterionLike,
  by: GoalAcceptor
): string | null {
  if (by.kind === "agent") {
    return "An agent cannot accept a goal's criterion — the goal's judge does.";
  }
  if (by.kind === "person") {
    return by.isJudge
      ? null
      : "Only the goal's judge can accept, send back or reject its criteria.";
  }
  if (criterionMeaning(criterion) !== "measured") {
    return `"${criterion.key}" is not a measured criterion — a person accepts it.`;
  }
  return by.isAuthor
    ? `"${criterion.key}" was checked by the one who did the work — a person accepts it.`
    : null;
}

/**
 * The check kinds an OUTSIDE party decides (R5): the judge records their
 * decision with its source, with or without a claim on a run (plan §3:
 * "recorded through the Declare done review, as a person's grade with the
 * source attached").
 */
export const OUTSIDE_DECIDED_MEANINGS = [
  "decided_outside",
  "certified",
] as const satisfies readonly CriterionCheckMeaning[];

/**
 * Is this check a PERSON's own to answer, with no run at all ("The client
 * confirmed in writing")? Then the judge's word on the goal is the check: there
 * is no work of anyone else to claim. A check something else decides (a count, a
 * proof, an AI judge) never is. Nor is one of an OPERATION: it is asked again
 * every week, and an answer on the goal would read as met for good.
 */
export function isPersonsOwnCheck(
  c: Pick<GoalCriterionLike, "check">,
  workKind: string | null
): boolean {
  return c.check.kind === "human" && workKind !== "operation";
}

/**
 * May the judge record `decision` on a criterion that stands at `mark`
 * (code-core F14)? Accepting needs a CLAIM — a run passed it and waits on the
 * judge — except a criterion an outside party decides or a third party
 * certifies, which the judge records with a note naming the source, and except
 * a person's own check ({@link isPersonsOwnCheck}), which their word answers, a
 * note or none, when they are there to give it: signed in, not by a key of
 * theirs, which an assistant can hold. Sending back and rejecting stay open (a send-back needs its note). `null` =
 * allowed; otherwise why not, in words a person or an agent can act on.
 */
export function goalAcceptanceRefusal(input: {
  decision: GoalAcceptanceDecision;
  mark: GoalCriterionMark | null;
  meaning: CriterionCheckMeaning;
  note: string | null | undefined;
  /** {@link isPersonsOwnCheck}. */
  ownCheck: boolean;
  /** The judge themselves, in their own session: no key. */
  signedIn: boolean;
}): string | null {
  const note = input.note?.trim() || null;
  if (input.decision === "changes_asked") {
    return note
      ? null
      : "Sending a criterion back needs a note — say what to change.";
  }
  if (input.decision !== "accepted" || input.mark === "claimed") return null;
  if (input.mark === "met") {
    return "This criterion is already met — nothing waits on you there.";
  }
  if ((OUTSIDE_DECIDED_MEANINGS as readonly string[]).includes(input.meaning)) {
    return note
      ? null
      : "Recording an outside decision needs its source — say who decided or certified it, and where it is written.";
  }
  if (input.ownCheck) {
    return input.signedIn
      ? null
      : "Nothing claims this criterion yet — accept it once a run passes it, or answer it signed in, on the goal's page.";
  }
  return "Nothing claims this criterion yet — accept it once a run passes it.";
}

// ── derived marks per criterion ────────────────────────────────────────────

/**
 * Where one goal criterion stands — DERIVED, never stored:
 *   met         — passed and accepted (by the judge — their decision or their
 *                 own grade on a run — or a measured check that is not the
 *                 author's own work), against the check the goal asks NOW;
 *   claimed     — passed, waiting on the judge (any other person's grade is a
 *                 claim: the one who did the work never accepts it — R2, R9;
 *                 so is a pass of ANOTHER check under the same key: an easier
 *                 one, or the goal's own before its bar was raised);
 *   under_way   — not passing yet, and an open run is working on it;
 *   not_met     — worked on, not passing, nothing open on it (or sent back);
 *   not_started — no run has ever carried it.
 */
export const GOAL_CRITERION_MARKS = [
  "met",
  "claimed",
  "under_way",
  "not_met",
  "not_started",
] as const;
export type GoalCriterionMark = (typeof GOAL_CRITERION_MARKS)[number];

/** One evaluation row as the goal derivation reads it. */
export interface GoalEvaluationRowLike extends EvaluationRowLike {
  /** The row's id — what a claim names, so its evidence can be read. */
  id?: string;
  evaluatorId?: string | null;
  rationale?: string | null;
  /**
   * What this grade was made against (the run's criterion when it was graded).
   * `"unrecorded"` = graded before grades kept it: it counts as it always did,
   * so a goal already met stays met, until the criterion is changed
   * (`askedSince`). Absent or `null` = not known, never the goal's own check.
   */
  checkedAs?: CriterionCheckContract | "unrecorded" | null;
}

/** One run (session) filed into the goal, as the derivation reads it. */
export interface GoalRunFacts {
  sessionId: string;
  /** The person who owns the run — who claims what it passed. */
  ownerId?: string | null;
  /** Not closed, cancelled or failed. */
  open: boolean;
  /** The keys of the criteria this run carries. */
  criterionKeys: readonly string[];
  /**
   * Everyone who WORKED it — the owner, its roster, the model it ran on. An
   * evidence row they posted is the author's own claim (R9).
   */
  authors: readonly string[];
  evaluations: readonly GoalEvaluationRowLike[];
}

/**
 * WHAT CLAIMS a criterion, as the derivation finds it: the passing row that
 * is the criterion's current one. `by` — who claims it: the person who graded
 * it, or the agent that posted the evidence; for a check run by a model or a
 * capability, the run's owner (their run claims it). `null` when no
 * principal is known.
 */
export interface GoalCriterionClaimFacts {
  by: string | null;
  sessionId: string;
  /** The evaluation row — its evidence is read by the pod for the view. */
  evaluationId: string | null;
  evaluatorKind: EvaluatorKind;
  /** The pass is of the check the goal asks now. `false` = the judge decides. */
  sameCheck: boolean;
  /**
   * What the run checked where it differs from what is asked, and what is asked
   * there (`criterionCheckDifference`). `null` = the same check, or not known.
   */
  checkedAs: string | null;
  askedAs: string | null;
  /** The check's own words (its rationale). */
  note: string | null;
  /** ISO-8601. */
  at: string;
}

/**
 * A claim as every goal read returns it (`GoalCriterionView.claim`): who
 * claimed, in which run, and what backs it — names resolved by the pod,
 * never looked up by a page (`null` = not known, never an id).
 */
export interface GoalCriterionClaim {
  by: string | null;
  byName: string | null;
  sessionId: string;
  sessionTitle: string | null;
  /** The evaluation's evidence (links, files, numbers) — `null` when none. */
  evidence: Record<string, unknown> | null;
  note: string | null;
  /**
   * `false` = the run passed another check than the one this criterion asks
   * now, so the pass waits on the judge. Absent from an older pod.
   */
  sameCheck?: boolean;
  /**
   * Where the two differ: what the run checked ("threshold 50"), and what this
   * criterion asks there ("threshold 90"). `null` = same check, not known, or
   * withheld.
   */
  checkedAs?: string | null;
  askedAs?: string | null;
  /** ISO-8601. */
  at: string;
}

/** What the derivation adds to each goal criterion. */
export interface GoalCriterionState {
  key: string;
  mark: GoalCriterionMark;
  /** `null` = nothing claimed and no decision on it. */
  acceptanceState: GoalAcceptanceState | null;
  meaning: CriterionCheckMeaning;
  /**
   * A measured criterion's latest measured value, in the words the check
   * gave (`"9 of 12 pages migrated"`); `null` when none was recorded.
   */
  currentValue: string | null;
  /**
   * The run `currentValue` was read from — `null` with it. A read shows the
   * value only to a reader who may see that run (D-6, 2026-10-26).
   */
  currentValueSessionId: string | null;
  /** The pass that claims it — `null` when no pass is current. */
  claim: GoalCriterionClaimFacts | null;
  /**
   * It stands on a person's yes, and the last count after it could not be
   * made: when, why (the check's words) and in which run. Else `null`.
   */
  uncounted: { at: string; note: string | null; sessionId: string } | null;
}

/**
 * One goal criterion as every track read returns it (`TrackView.criteria`):
 * the stored criterion (the session criterion shape), the judge's stored
 * decision, and the derived state. `mark` is `null` only on a view that could
 * not read the goal's runs (a write's fallback) — never a guessed
 * `not_started`.
 */
export interface GoalCriterionView {
  key: string;
  statement: string;
  required?: boolean;
  check: {
    kind: EvaluatorKind;
    capability?: string;
    evidenceKey?: string;
    hint?: string;
    /** kind=capability: the verb's arguments (a measure: op, params, threshold, comparator). */
    params?: Record<string, unknown>;
  };
  stageKey?: string;
  checkKind?: CriterionCheckMeaning;
  about?: CriterionAbout;
  /** The key of the session output this criterion checks (absent = none named). */
  outputKey?: string;
  /** The judge's stored decision — `null` until one is made. */
  acceptance: GoalCriterionAcceptance | null;
  mark: GoalCriterionMark | null;
  acceptanceState: GoalAcceptanceState | null;
  meaning: CriterionCheckMeaning;
  currentValue: string | null;
  /**
   * Accepted by a person, and the last count after that could not be made:
   * said beside the mark, so the yes hides nothing. `reason: null` = none
   * given, or withheld as the run's content (`evidenceWithheld`). `null` or
   * absent: nothing to say.
   */
  uncounted?: { at: string; reason: string | null } | null;
  /**
   * Who claimed it, in which run, what backs it — the current passing
   * evaluation (`null` when none: never claimed, or accepted from an outside
   * decision with no run). `undefined` never: a write's fallback reads `null`.
   */
  claim: GoalCriterionClaim | null;
  /**
   * D-6 (founder, 2026-10-26): what backs a criterion — its claim's run title,
   * evidence and note, and its `currentValue` — is shown only to the goal's
   * OWNER, its JUDGE and whoever may read that run. `true` = there is such
   * content and this reader is none of them: those fields read `null`
   * ("Evidence visible to the owner and judge"), never an empty claim.
   * `false` = nothing withheld. The pod sets it on every derived read; it is
   * absent only on a write's fallback view, which read no goal facts
   * (`mark: null`).
   */
  evidenceWithheld?: boolean;
  /**
   * WHO WORKS IT: the open sessions filed in the goal that carry this
   * criterion's key in their own criteria, only those the reader may read,
   * oldest first. Empty = nobody on it. Absent on a write's
   * fallback view, which read no goal facts.
   */
  servedBy?: GoalCriterionServer[];
}

/** One session serving a criterion, as the goal page names it. */
export interface GoalCriterionServer {
  sessionId: string;
  title: string;
  status: string;
}

function ms(at: Date | string): number {
  const t = new Date(at).getTime();
  return Number.isNaN(t) ? 0 : t;
}

/** A goal criterion, as its grades are read against it. */
type AskedCriterion = { key: string } & CriterionCheckContract & {
    /**
     * When its statement or check was last CHANGED (ISO-8601), if it was since
     * grades keep what they graded: an older grade is of the former one.
     */
    askedSince?: string | null;
  };

/** Was this row graded against what the goal's criterion asks now? */
function gradedAsAsked(c: AskedCriterion, row: GoalEvaluationRowLike): boolean {
  if (row.checkedAs === "unrecorded") {
    return !c.askedSince || ms(row.createdAt) >= ms(c.askedSince);
  }
  return !!row.checkedAs && sameCriterionCheck(c.key, c, row.checkedAs);
}

/**
 * The row a goal criterion stands on: the current one (a person's grade wins,
 * else the latest), except that a pass of ANOTHER check never hides a pass of
 * the goal's own — it adds nothing to it, so a met criterion stays met.
 */
function currentGrade<T extends GoalEvaluationRowLike>(
  c: AskedCriterion,
  rows: readonly T[]
): T | null {
  const latest = latestEvaluationPerCriterion(rows)[0] ?? null;
  if (latest?.verdict !== "pass" || gradedAsAsked(c, latest)) return latest;
  const asked =
    latestEvaluationPerCriterion(rows.filter((r) => gradedAsAsked(c, r)))[0] ??
    null;
  return asked?.verdict === "pass" ? asked : latest;
}

/** The start of the week a grade was given in (`operationWeekStart`). */
const weekOf = (at: Date | string): number =>
  operationWeekStart(new Date(ms(at))).getTime();

/**
 * The row an OPERATION's criterion stands on: the current one of the latest
 * week it was graded in. Every week is judged for itself, so an older week's
 * pass or person's grade never speaks for a newer one.
 */
function currentWeekGrade<T extends GoalEvaluationRowLike>(
  c: AskedCriterion,
  rows: readonly T[]
): T | null {
  const week = Math.max(...rows.map((r) => weekOf(r.createdAt)));
  return currentGrade(
    c,
    rows.filter((r) => weekOf(r.createdAt) === week)
  );
}

/**
 * The pass an operation's judge said yes to: the one it stood on when they
 * decided. `null` = there was none (a decision about an outside fact). Read,
 * not stored: a judge accepts only a waiting claim, or an outside decision or
 * their own check while nothing passes (`goalAcceptanceRefusal`).
 */
function passAccepted<T extends GoalEvaluationRowLike>(
  c: AskedCriterion,
  rows: readonly T[],
  decidedAt: number
): T | null {
  const then = currentWeekGrade(
    c,
    rows.filter((r) => ms(r.createdAt) <= decidedAt)
  );
  return then?.verdict === "pass" ? then : null;
}

/** Who the derivation must know to tell an acceptance from a claim. */
export interface GoalDerivationContext {
  /**
   * The goal's JUDGE (`goalJudge`: the judge seat, else the owner). A person's
   * passing grade on a run accepts the criterion only when it is THEIRS; any
   * other person's pass is a claim waiting on them (code-core F2). `null` —
   * the judge is not known: every person's pass reads as a claim, never as
   * an acceptance nobody gave.
   */
  judgeId: string | null;
  /**
   * An OPERATION (R6) is judged again every week: a yes speaks for the week of
   * the pass it accepted, whenever it is given, so a pass of another check in
   * a later week waits for its own, however long. Absent or false: a yes
   * stands until the work regresses.
   */
  operation?: boolean;
}

/**
 * THE derivation of a goal's criteria — every reader (the pod's track read,
 * the close rule, Relay, the browser) uses this one. For each criterion: the
 * current row across every run that carries its key (a person's grade wins,
 * as for a session — `latestEvaluationPerCriterion`), then the judge's
 * decision, then whether a run is still open on it. A person's pass accepts
 * only when that person is the goal's judge (`ctx.judgeId`). And a pass counts
 * by itself only when it was graded against the check the goal asks NOW
 * (`sameCriterionCheck`): a pass of any other check is a claim.
 */
export function deriveGoalCriteria(
  criteria: ReadonlyArray<
    GoalCriterionLike &
      AskedCriterion & { acceptance?: GoalCriterionAcceptance | null }
  >,
  runs: readonly GoalRunFacts[],
  ctx: GoalDerivationContext
): GoalCriterionState[] {
  return criteria.map((c) => {
    const carrying = runs.filter((r) => r.criterionKeys.includes(c.key));
    const rows = carrying.flatMap((r) =>
      r.evaluations
        .filter((e) => e.criterionKey === c.key)
        .map((e) => ({ ...e, run: r }))
    );
    // What a person accepted, the AI judge does not take back: its later "fail"
    // or "cannot tell" stays on the run's record. Nor does any later grade that
    // could not tell: it says nothing of the work, and hides no fail before it.
    // A count that falls and a person's grade still do. An operation is judged
    // anew each week.
    const yes = c.acceptance?.decision === "accepted" ? c.acceptance : null;
    const acceptedAt = !ctx.operation && yes ? ms(yes.at) : Infinity;
    // A count that could not be MADE says nothing against a person's yes, and
    // hides no "no" that came before it. On an operation a yes speaks for its
    // own week, so it is kept within that week alone.
    const yesWeek =
      yes && ctx.operation
        ? weekOf(passAccepted(c, rows, ms(yes.at))?.createdAt ?? yes.at)
        : null;
    const notCounted = (r: GoalEvaluationRowLike): boolean =>
      yes !== null &&
      r.evaluatorKind === "capability" &&
      r.verdict === "unmeasured" &&
      ms(r.createdAt) > ms(yes.at) &&
      (yesWeek === null || weekOf(r.createdAt) === yesWeek);
    const current = ctx.operation
      ? currentWeekGrade(
          c,
          rows.filter((r) => !notCounted(r))
        )
      : currentGrade(
          c,
          rows.filter(
            (r) =>
              r.verdict === "pass" ||
              ms(r.createdAt) <= acceptedAt ||
              (r.evaluatorKind !== "judge" && r.verdict !== "unmeasured")
          )
        );
    const sameCheck = current !== null && gradedAsAsked(c, current);
    const differs =
      current?.checkedAs && current.checkedAs !== "unrecorded" && !sameCheck
        ? criterionCheckDifference(c.key, c, current.checkedAs)
        : null;
    const meaning = criterionMeaning(c);
    const counts = rows
      .filter(
        (e) =>
          e.evaluatorKind === "evidence" || e.evaluatorKind === "capability"
      )
      .sort((a, b) => ms(b.createdAt) - ms(a.createdAt));
    const measured = counts.find((e) => !notCounted(e));
    const last = counts[0];
    const uncounted =
      last && notCounted(last)
        ? {
            at: new Date(ms(last.createdAt)).toISOString(),
            note: last.rationale?.trim() || null,
            sessionId: last.run.sessionId,
          }
        : null;
    const currentValue =
      meaning === "measured" && measured?.rationale?.trim()
        ? measured.rationale.trim()
        : null;
    const claim: GoalCriterionClaimFacts | null =
      current?.verdict === "pass"
        ? {
            by:
              current.evaluatorKind === "human" ||
              current.evaluatorKind === "evidence"
                ? (current.evaluatorId ?? null)
                : (current.run.ownerId ?? null),
            sessionId: current.run.sessionId,
            evaluationId: current.id ?? null,
            evaluatorKind: current.evaluatorKind,
            sameCheck,
            checkedAs: differs?.checked ?? null,
            askedAs: differs?.asked ?? null,
            note: current.rationale?.trim() || null,
            at: new Date(ms(current.createdAt)).toISOString(),
          }
        : null;
    const currentValueSessionId =
      currentValue !== null && measured ? measured.run.sessionId : null;
    const base = {
      key: c.key,
      meaning,
      currentValue,
      currentValueSessionId,
      claim,
      uncounted: null,
    };

    const notPassing = (): GoalCriterionMark =>
      carrying.some((r) => r.open)
        ? "under_way"
        : rows.length > 0 || carrying.length > 0
          ? "not_met"
          : "not_started";

    const decision = c.acceptance ?? null;
    const decidedAt = decision ? ms(decision.at) : 0;
    if (decision?.decision === "accepted") {
      // An acceptance stands until the work regresses after it (a count that
      // falls, never one that could not be made; a person's grade; for an
      // operation the AI judge's too).
      const regressed =
        current !== null &&
        current.verdict !== "pass" &&
        ms(current.createdAt) > decidedAt;
      // An operation: that yes was about the week it answered, not this pass.
      const answered = passAccepted(c, rows, decidedAt);
      const claimedAgain =
        ctx.operation === true &&
        current?.verdict === "pass" &&
        !sameCheck &&
        ms(current.createdAt) > decidedAt &&
        weekOf(current.createdAt) !==
          weekOf(answered?.createdAt ?? decision.at);
      if (!regressed && !claimedAgain) {
        return { ...base, uncounted, mark: "met", acceptanceState: "accepted" };
      }
    } else if (decision) {
      // Sent back or rejected: stands until a NEWER claim reopens review.
      const reclaimed =
        current?.verdict === "pass" && ms(current.createdAt) > decidedAt;
      if (!reclaimed) {
        return {
          ...base,
          mark: notPassing(),
          acceptanceState: decision.decision,
        };
      }
    }

    if (current?.verdict === "pass") {
      // An operation's week counts its judge's own grade, whatever it checked.
      const judged =
        ctx.operation === true &&
        current.evaluatorKind === "human" &&
        ctx.judgeId !== null &&
        current.evaluatorId === ctx.judgeId;
      if (!sameCheck && !judged) {
        return { ...base, mark: "claimed", acceptanceState: "waiting" };
      }
      if (current.evaluatorKind === "human") {
        // The judge's own grade IS their acceptance; anyone else's is a claim.
        return ctx.judgeId !== null && current.evaluatorId === ctx.judgeId
          ? { ...base, mark: "met", acceptanceState: "accepted" }
          : { ...base, mark: "claimed", acceptanceState: "waiting" };
      }
      const automatic =
        (current.evaluatorKind === "evidence" ||
          current.evaluatorKind === "capability") &&
        mayAcceptGoalCriterion(c, {
          kind: "automatic",
          isAuthor:
            current.evaluatorKind === "evidence" &&
            (!current.evaluatorId ||
              current.run.authors.includes(current.evaluatorId)),
        }) === null;
      return automatic
        ? { ...base, mark: "met", acceptanceState: "accepted" }
        : { ...base, mark: "claimed", acceptanceState: "waiting" };
    }
    return { ...base, mark: notPassing(), acceptanceState: null };
  });
}

/**
 * IN REVIEW (decision 2) — every REQUIRED criterion is met or claimed, and at
 * least one criterion is claimed: the work is done as far as the doers can
 * tell, and something waits on the judge. A criterion already met (accepted
 * by the judge, or a measured check that passed) does not take a goal out of
 * review — code-core F1: the most common goal mixes measured and judged
 * criteria, and the judge's first acceptance must not hide the rest. A
 * derived mark inside the active category, never a status. A goal with no
 * required criterion is never in review.
 */
export function goalInReview(
  criteria: ReadonlyArray<Pick<GoalCriterionLike, "key" | "required">>,
  states: ReadonlyArray<Pick<GoalCriterionState, "key" | "mark">>
): boolean {
  const required = criteria.filter((c) => c.required !== false);
  if (required.length === 0) return false;
  const markOf = new Map(states.map((s) => [s.key, s.mark]));
  return (
    required.every((c) => {
      const mark = markOf.get(c.key);
      return mark === "claimed" || mark === "met";
    }) && criteria.some((c) => markOf.get(c.key) === "claimed")
  );
}

/** The keys of the criteria a claim waits on the judge for — in criteria order. */
export function goalClaimedKeys(
  criteria: ReadonlyArray<Pick<GoalCriterionLike, "key">>,
  states: ReadonlyArray<Pick<GoalCriterionState, "key" | "mark">>
): string[] {
  const markOf = new Map(states.map((s) => [s.key, s.mark]));
  return criteria
    .filter((c) => markOf.get(c.key) === "claimed")
    .map((c) => c.key);
}

// ── R6: an operation, read per period ─────────────────────────────────────

/**
 * How an OPERATION's period reads (R6): it is never "done" — it is kept
 * running, and each period is met or not. Read from its required criteria's
 * grades IN the period (no new store): every one passing → `met`; one failing
 * → `not_met`; else (one not graded this period, or no required criterion)
 * `unmeasured`. The run's grade counts as it stands — a period is assessed,
 * never a claim waiting on the judge — when it is of the check the goal asks
 * now. A pass of ANOTHER check counts once the goal's judge says so: their own
 * grade in the period, or their acceptance, which counts for the week of the
 * pass it accepts, whenever it is given (a decision about an outside fact,
 * with no pass, counts by its own date). Until then it is `unmeasured`.
 */
export const OPERATION_PERIOD_MARKS = ["met", "not_met", "unmeasured"] as const;
export type OperationPeriodMark = (typeof OPERATION_PERIOD_MARKS)[number];

export interface OperationPeriodReading {
  /** ISO-8601, inclusive. */
  from: string;
  /** ISO-8601, exclusive. */
  to: string;
  mark: OperationPeriodMark;
}

/** Monday 00:00 UTC of `now`'s week — the period an operation is read over. */
export function operationWeekStart(now: Date): Date {
  const d = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - sinceMonday);
  return d;
}

export function operationPeriodReading(
  criteria: ReadonlyArray<
    Pick<GoalCriterionLike, "required"> &
      AskedCriterion & { acceptance?: GoalCriterionAcceptance | null }
  >,
  runs: readonly GoalRunFacts[],
  period: { from: Date; to: Date },
  ctx: Pick<GoalDerivationContext, "judgeId">
): OperationPeriodReading {
  const from = period.from.getTime();
  const to = period.to.getTime();
  const required = criteria.filter((c) => c.required !== false);
  let failing = false;
  let unmeasured = required.length === 0;
  for (const c of required) {
    const within = (at: Date | string) => ms(at) >= from && ms(at) < to;
    const rows = runs
      .filter((r) => r.criterionKeys.includes(c.key))
      .flatMap((r) => r.evaluations.filter((e) => e.criterionKey === c.key));
    const current = currentGrade(
      c,
      rows.filter((e) => within(e.createdAt))
    );
    const decision = c.acceptance ?? null;
    const decidedAt = decision ? ms(decision.at) : 0;
    // The judge's yes to THIS period: it stands until the work fails after it.
    const accepted =
      decision?.decision === "accepted" &&
      within(passAccepted(c, rows, decidedAt)?.createdAt ?? decision.at);
    const failed =
      current?.verdict === "fail" &&
      !(accepted && ms(current.createdAt) <= decidedAt);
    const passed =
      accepted ||
      (current?.verdict === "pass" &&
        (gradedAsAsked(c, current) ||
          (current.evaluatorKind === "human" &&
            ctx.judgeId !== null &&
            current.evaluatorId === ctx.judgeId)));
    // `unmeasured` is not a fail (the session rule, `computeSessionVerdict`).
    if (failed) failing = true;
    else if (!passed) unmeasured = true;
  }
  return {
    from: period.from.toISOString(),
    to: period.to.toISOString(),
    mark: failing ? "not_met" : unmeasured ? "unmeasured" : "met",
  };
}

// ── R4: waiting on ─────────────────────────────────────────────────────────

/**
 * What a goal or a session is WAITING ON (R4) — a derived mark with a reason,
 * never a status, distinct from `paused` (chosen). Read from what exists: the
 * owed slots of its open runs, pending proposals, `blocked_by` edges, the
 * current hold of a pause, the wait a thing's current step declares
 * (`waits`), open pull requests and open sub-sessions. `external`
 * (an outside party: a vendor, a client, CI) and `date` (a calendar date) were
 * added for holds and PRs (decision D4, 2026-10-30). `outside_world` was
 * merged into `external` (decision D-R4, 2026-11-01): two reasons a person
 * could not tell apart. Nothing produces it any more; it stays in the list
 * only so an older reader's value still parses, and reads "Outside party".
 */
export const WAITING_ON_REASONS = [
  "input",
  "approval",
  "access",
  "another_work",
  "outside_world",
  "external",
  "date",
] as const;
export type WaitingOnReason = (typeof WAITING_ON_REASONS)[number];

/**
 * Each blocked reason of an owed slot (`BLOCKED_REASONS`, `@synap/playbooks`)
 * → what the goal waits on. Explicit for EVERY blocked reason:
 * `api/__tripwires__/waiting-on-blocked-reasons.test.ts` fails when a blocked
 * reason has no row here, so a new one cannot fall silently to "input".
 */
export const BLOCKED_REASON_WAITING_ON = {
  credential: "access",
  permission: "access",
  capability: "access",
  policy: "access",
  decision: "input",
  // An act in the world waits on an outside party, like a vendor or a
  // client (decision D-R4, 2026-11-01: one reason, "Outside party").
  physical: "external",
} as const satisfies Record<string, WaitingOnReason>;

/**
 * What a pause's hold (`HOLD_ON`, `../lifecycle/hold.ts`) waits on, as a
 * waiting-on reason (decision D4). `null` = no mark: a hold on `nobody` is a
 * deliberate park, and an `unspecified` one (a person's or the system's pause
 * that said nothing) names nothing to wait on; the status already says paused.
 * Typed by every hold value, and pinned row by row by
 * `api/__tripwires__/waiting-on-hold-reasons.test.ts`.
 */
export const HOLD_ON_WAITING_ON = {
  person: "input",
  agent: "another_work",
  external: "external",
  thing: "another_work",
  decision: "input",
  date: "date",
  nobody: null,
  unspecified: null,
} as const satisfies Record<HoldOn, WaitingOnReason | null>;

/**
 * What a recorded pull request work unit waits on, by its state
 * (`PullRequestStateFacts`): an open PR whose checks have not settled waits on
 * CI, and an open PR whose checks passed waits on the merge queue, which the
 * merge bot fills by itself (backend decision 6fb4f9e2): both are `external`,
 * never a person's `approval`. A red PR is the agent's own work and a merged
 * or closed one waits on nothing: no mark.
 */
export function pullRequestWaitingOn(pr: {
  state: PullRequestState;
  checks?: PullRequestChecks;
}): WaitingOnReason | null {
  if (pr.state !== "open") return null;
  if (pr.checks === "failed") return null;
  return "external";
}

/** Refs one mark carries at most (the count is whole). */
export const WAITING_ON_REFS_MAX = 5;

/**
 * WHAT is waited on: the session, PR, person, decision, proposal, owed slot
 * or thing behind a mark. `label` is words a surface can show; `id` (a pod
 * id) and `url` (an outside page) are doors when present. A slot's `id` is
 * the session that declares it.
 */
export interface WaitingOnRef {
  kind:
    | "session"
    | "pull_request"
    | "person"
    | "decision"
    | "proposal"
    | "slot"
    | "thing";
  id?: string;
  url?: string;
  label: string;
  /**
   * What kind of wait it is (`WAIT_KINDS`, `./wait-kind.ts`), from the
   * source that named this ref ({@link waitKindOf}). Absent from an older
   * pod; a reader must work without it.
   */
  waitKind?: WaitKind;
}

/** One thing a goal or a session waits on, as the pod found it. */
export type WaitingOnSource = (
  | {
      kind: "owed_slot";
      /** The slot's blocked reason; absent = a question, a param, an ask. */
      blockedReason?: string | null;
      /**
       * Whose slot: absent or `human` = owed to a person (a need-you card);
       * `agent` = an agent's runnable blocker, which counts only because it
       * declared `blocks` (plan e7f753db §9). Its ball is the agent's.
       */
      owner?: "human" | "agent";
      /** The thing and status it holds up, as declared (`SlotBlocks`). */
      blocks?: ThingBlockerBlocks | null;
      /** The blocker's domain name (`not_connected`), as declared. */
      blockerKey?: string | null;
      /** What clears it, as declared (`SlotClearedBy`). */
      clearedBy?: ThingBlockerClearedBy | null;
    }
  | {
      kind: "pending_proposal";
      /**
       * A stable name for what holds the thing (a blocker key, as an owed
       * slot's): the proposal's type (`messaging.external.send`: approve the
       * draft), or, for a held send, why it cannot go yet (`not_connected`).
       */
      blockerKey?: string | null;
      /**
       * A send filed but HELD (`proposals.data.held`): it goes out once THEY
       * act (accept the invitation). Approving it sends nothing, so it waits
       * on them, not on a review.
       */
      held?: boolean;
    }
  | { kind: "blocked_by" }
  | {
      kind: "hold";
      on: HoldOn;
      /** The dev fact its `until.moves` names (`parseHoldDevRef`), if any. */
      devRef?: HoldDevRef["kind"] | null;
      /**
       * An `ai:` hold: the pod's AI availability now (its owner's view), which
       * says whose move it is (`WAIT_KIND_FROM.ai`). Absent or `ok` = unknown
       * to the pod: the AI service holds it.
       */
      aiKind?: AiAvailabilityKind | null;
    }
  | { kind: "work_unit"; state: PullRequestState; checks?: PullRequestChecks }
  | { kind: "child_session" }
  | {
      /**
       * The thing stands in a step that DECLARES a wait (`waits` on its
       * lifecycle option): "sent" waits on the client's reply without being a
       * pause. Read like a hold's `on`; `waitKind` is the step's own.
       */
      kind: "step";
      on: HoldOn;
      waitKind?: WaitKind;
    }
  | {
      /**
       * The thing stands in a step that REQUIRES something it lacks
       * (`requires` on its lifecycle option: a lead in outreach needs a
       * contact). Derived live from the thing's links and properties, never
       * a stored flag. Whose move: the requirement's `owner`.
       */
      kind: "requirement";
      owner: "you" | "agent";
      /** The requirement's domain name (`no_contact`), as declared. */
      blockerKey: string;
      /** What clears it, as declared. */
      clearedBy?: ThingBlockerClearedBy | null;
    }
) & { ref?: WaitingOnRef };

/** THE mapping from one source to its reason; `null` = it makes no mark. */
export function waitingOnReasonOf(
  source: WaitingOnSource
): WaitingOnReason | null {
  switch (source.kind) {
    case "pending_proposal":
      return source.held ? "external" : "approval";
    case "blocked_by":
    case "child_session":
      return "another_work";
    case "hold":
    case "step":
      return Object.hasOwn(HOLD_ON_WAITING_ON, source.on)
        ? HOLD_ON_WAITING_ON[source.on]
        : null;
    case "work_unit":
      return pullRequestWaitingOn(source);
    case "requirement":
      // A missing fact is an input the person owes; an agent's is its work.
      return source.owner === "agent" ? "another_work" : "input";
    case "owed_slot": {
      // An agent's runnable blocker: other work holds the thing, not a person.
      if (source.owner === "agent") return "another_work";
      const r = source.blockedReason?.trim().toLowerCase();
      return r && Object.hasOwn(BLOCKED_REASON_WAITING_ON, r)
        ? BLOCKED_REASON_WAITING_ON[r as keyof typeof BLOCKED_REASON_WAITING_ON]
        : "input";
    }
  }
}

/**
 * THE mapping from one source to its wait kind (decision 2), read off the one
 * map table {@link WAIT_KIND_FROM}. Every source gives a kind, unlike
 * {@link waitingOnReasonOf}: a park on `nobody` or a red PR is still a kind
 * of wait for the history, even where it makes no "Waiting on" mark.
 */
export function waitKindOf(source: WaitingOnSource): WaitKind {
  switch (source.kind) {
    case "pending_proposal":
      return source.held
        ? WAIT_KIND_FROM.source.held_send
        : WAIT_KIND_FROM.source.pending_proposal;
    case "blocked_by":
      return WAIT_KIND_FROM.source.blocked_by;
    case "child_session":
      return WAIT_KIND_FROM.source.child_session;
    case "work_unit":
      return source.checks === "passed"
        ? WAIT_KIND_FROM.source.work_unit_green
        : WAIT_KIND_FROM.source.work_unit_checks;
    case "hold":
      if (
        source.devRef === "ai" &&
        source.aiKind &&
        Object.hasOwn(WAIT_KIND_FROM.ai, source.aiKind)
      ) {
        return WAIT_KIND_FROM.ai[
          source.aiKind as keyof typeof WAIT_KIND_FROM.ai
        ];
      }
      if (source.devRef && Object.hasOwn(WAIT_KIND_FROM.dev, source.devRef)) {
        return WAIT_KIND_FROM.dev[source.devRef];
      }
      return Object.hasOwn(WAIT_KIND_FROM.hold, source.on)
        ? WAIT_KIND_FROM.hold[source.on]
        : WAIT_KIND_FROM.hold.unspecified;
    case "step":
      // The step's declared kind first ("their_reply"), else its `on`.
      if (isWaitKind(source.waitKind)) return source.waitKind;
      return Object.hasOwn(WAIT_KIND_FROM.hold, source.on)
        ? WAIT_KIND_FROM.hold[source.on]
        : WAIT_KIND_FROM.hold.unspecified;
    case "requirement":
      return source.owner === "agent"
        ? WAIT_KIND_FROM.source.requirement_agent
        : WAIT_KIND_FROM.source.requirement;
    case "owed_slot": {
      if (source.owner === "agent") return WAIT_KIND_FROM.source.agent_blocker;
      const r = source.blockedReason?.trim().toLowerCase();
      return r && r !== "none" && Object.hasOwn(WAIT_KIND_FROM.blockedReason, r)
        ? WAIT_KIND_FROM.blockedReason[
            r as keyof typeof WAIT_KIND_FROM.blockedReason
          ]
        : WAIT_KIND_FROM.blockedReason.none;
    }
  }
}

/**
 * The waits of a set of sources counted per wait kind ({@link waitKindOf}):
 * the chips a rollup draws. Every source counts, as `waitKindOf` gives every
 * source a kind; a kind with none is left out.
 */
export function countWaitKinds(
  sources: readonly WaitingOnSource[]
): Partial<Record<WaitKind, number>> {
  const out: Partial<Record<WaitKind, number>> = {};
  for (const s of sources) {
    const k = waitKindOf(s);
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

export interface WaitingOnMark {
  reason: WaitingOnReason;
  count: number;
  /**
   * What is waited on, at most {@link WAITING_ON_REFS_MAX}, in source order.
   * Absent when no source named one; a reader must work without it.
   */
  refs?: WaitingOnRef[];
}

/**
 * The waiting-on marks — one per reason present, in reason order. ONE wait
 * per SESSION named: two sources naming the same session under one reason (a
 * session that is both a `blocked_by` blocker and an open sub-session, a
 * blocker read twice) count and list it once, as the first source named it
 * (live 19 Dec 2026: a session's waitingOn listed its blocker twice). Only a
 * `session` ref is one thing by its id: a `slot` ref carries the id of the
 * session that OWES it (its label names the slot), so one session's many owed
 * slots stay many waits. Every other source is counted as it comes.
 */
export function deriveWaitingOn(
  sources: readonly WaitingOnSource[]
): WaitingOnMark[] {
  const counts = new Map<WaitingOnReason, number>();
  const refs = new Map<WaitingOnReason, WaitingOnRef[]>();
  const named = new Set<string>();
  for (const s of sources) {
    const reason = waitingOnReasonOf(s);
    if (reason === null) continue;
    if (s.ref?.kind === "session" && s.ref.id) {
      const key = `${reason}\u0000${s.ref.id}`;
      if (named.has(key)) continue;
      named.add(key);
    }
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
    const listed = refs.get(reason) ?? [];
    if (s.ref && listed.length < WAITING_ON_REFS_MAX) {
      listed.push({ ...s.ref, waitKind: waitKindOf(s) });
      refs.set(reason, listed);
    }
  }
  return WAITING_ON_REASONS.filter((r) => counts.has(r)).map((reason) => ({
    reason,
    count: counts.get(reason)!,
    ...(refs.has(reason) ? { refs: refs.get(reason)! } : {}),
  }));
}

/**
 * The ONE wait kind a row leads with, from its waiting-on marks: the named
 * ref whose ball comes first in {@link WAIT_BALLS} (yours, then theirs, an
 * agent's, a machine's, other work, a date, nobody), in source order within a
 * ball. `null` when no ref names a kind (nothing waited on, or an older pod).
 */
export function leadWaitKind(
  marks:
    | ReadonlyArray<{
        refs?: ReadonlyArray<{ waitKind?: string | null }> | null;
      }>
    | null
    | undefined
): WaitKind | null {
  let best = null as WaitKind | null;
  for (const m of marks ?? []) {
    for (const r of m.refs ?? []) {
      if (!isWaitKind(r.waitKind)) continue;
      const rank = WAIT_BALLS.indexOf(WAIT_KIND_BALL[r.waitKind]);
      if (best === null || rank < WAIT_BALLS.indexOf(WAIT_KIND_BALL[best])) {
        best = r.waitKind;
      }
    }
  }
  return best;
}

// Every value has its words in the vocabulary, and the vocabulary names
// nothing else: a value added on one side only stops the build.
type _SameKeys<A extends string, B extends string> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : never
  : never;
const _workKindWords: _SameKeys<
  TrackWorkKind,
  keyof typeof TRACK_WORK_KIND_LABELS
> = true;
const _uncertaintyWords: _SameKeys<
  TrackUncertainty,
  keyof typeof TRACK_UNCERTAINTY_LABELS
> = true;
const _meaningWords: _SameKeys<
  CriterionCheckMeaning,
  keyof typeof CRITERION_CHECK_MEANING_LABELS
> = true;
const _markWords: _SameKeys<
  GoalCriterionMark,
  keyof typeof GOAL_CRITERION_MARK_LABELS
> = true;
const _acceptanceWords: _SameKeys<
  GoalAcceptanceState,
  keyof typeof GOAL_ACCEPTANCE_LABELS
> = true;
const _waitingWords: _SameKeys<
  WaitingOnReason,
  keyof typeof WAITING_ON_REASON_LABELS
> = true;
void _workKindWords;
void _uncertaintyWords;
void _meaningWords;
void _markWords;
const _periodWords: _SameKeys<
  OperationPeriodMark,
  keyof typeof OPERATION_PERIOD_MARK_LABELS
> = true;
void _periodWords;
void _acceptanceWords;
void _waitingWords;
