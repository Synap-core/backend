/**
 * The goal VIEW — everything a goal page or a Declare done page shows of one
 * goal for one viewer, built ONCE (`goalViewFor`). The desk memoises it
 * (`useGoalView`, `@synap-core/hooks/goal`), the phone calls it from its own
 * read; neither re-assembles the parts (surfaces F5).
 *
 * Decided here, once:
 *   - "Done when" leads with the END STATE only. The purpose stays the
 *     header's line under the title; it never stands in for an unsaid end
 *     state (the phone's Declare done did `endState ?? purpose`).
 *   - A lasting goal (no criteria) INVITES criteria in one sentence when the
 *     viewer may edit it (the setDirection door), else EXPLAINs.
 *   - Drop conditions: the field's label ("Drop it if") + each condition as written; none ⇒ OMIT.
 *   - The Declare done door's words: "Retire" for an operation (R6), else
 *     "Declare done"; offered when the viewer may close or drop.
 *   - An operation reads per WEEK (R6): "This week · Met" from the pod's
 *     `periodReading` — never "done", never a percent.
 *   - A goal closed as MET offers "Keep it running" to a person: the pod's
 *     `tracks.startOperationFrom` (its own rule: closed + met only).
 *
 * PURE: no React.
 */
import type { Locale } from "../i18n/index.js";
import {
  resolveActionLabel,
  resolveOperationPeriodMarkLabel,
} from "../vocabulary/index.js";
import { en as goalCopyEn, goalT } from "./copy.js";
import {
  goalCriteriaCount,
  goalCriterionRows,
  goalHeader,
  goalParticipantRows,
  goalStatusMoves,
  goalVerdicts,
  viewerMayStaff,
  type GoalCriteriaCount,
  type GoalCriterionRow,
  type GoalHeaderView,
  type GoalLike,
  type GoalNameOf,
  type GoalParticipantRow,
  type GoalStatusMove,
  type GoalVerdicts,
  type GoalViewer,
} from "./model.js";
import { periodMark, type GoalMarkView } from "./marks.js";

/** Each word of the goal view, by the key of the goal catalog (`./copy.ts`) it reads. */
const GOAL_VIEW_KEYS = {
  declareDone: "goal.view.declareDone",
  dropIf: "goal.view.dropIf",
  lastingInvite: "goal.view.lastingInvite",
  addCriteria: "goal.view.addCriteria",
  lastingTitle: "goal.view.lastingTitle",
  lastingExplain: "goal.view.lastingExplain",
  aboutMethod: "goal.view.aboutMethod",
  optional: "goal.view.optional",
  sendBackAsk: "goal.view.sendBackAsk",
  acceptWithSource: "goal.view.acceptWithSource",
  sourceAsk: "goal.view.sourceAsk",
  acceptOwn: "goal.view.acceptOwn",
  acceptOwnAsk: "goal.view.acceptOwnAsk",
  takeBackOwn: "goal.view.takeBackOwn",
  takeBackOwnAsk: "goal.view.takeBackOwnAsk",
  period: "goal.view.period",
} as const satisfies Record<string, keyof typeof goalCopyEn>;

export type GoalViewCopy = {
  readonly [K in keyof typeof GOAL_VIEW_KEYS]: string;
};

/**
 * The goal view's words in `locale` (else the ambient catalog locale): the
 * goal catalog's (`goalCopy`, EN and FR), one set for desk and phone.
 */
export function goalViewCopy(locale?: Locale): GoalViewCopy {
  const t = goalT(locale);
  return Object.fromEntries(
    (Object.keys(GOAL_VIEW_KEYS) as Array<keyof typeof GOAL_VIEW_KEYS>).map(
      (word) => [word, t(GOAL_VIEW_KEYS[word])]
    )
  ) as GoalViewCopy;
}

/**
 * The same words in English, read from the catalog's source: kept for a
 * reader that has no locale yet (relay's CriterionRow). A surface that speaks
 * the person's language reads {@link goalViewCopy}.
 */
export const GOAL_VIEW_COPY = Object.fromEntries(
  (Object.keys(GOAL_VIEW_KEYS) as Array<keyof typeof GOAL_VIEW_KEYS>).map(
    (word) => [word, goalCopyEn[GOAL_VIEW_KEYS[word]]]
  )
) as {
  readonly [
    K in keyof typeof GOAL_VIEW_KEYS
  ]: (typeof goalCopyEn)[(typeof GOAL_VIEW_KEYS)[K]];
};

/** How an operation's period reads (`OPERATION_PERIOD_MARKS`). */
export type GoalPeriodMark = "met" | "not_met" | "unmeasured";

/** An operation's reading for this week — `null` for other kinds, or a pod that sent none. */
export interface GoalPeriodView {
  /** "This week". */
  label: string;
  mark: GoalPeriodMark;
  /** "Met" / "Not met" / "Not checked" — the vocabulary's. */
  markLabel: string;
  /** The mark to draw (tone, glyph, words) — `periodMark`, the criterion marks' tones. */
  markView: GoalMarkView;
  from: string;
  to: string;
}

const PERIOD_MARKS: readonly string[] = ["met", "not_met", "unmeasured"];

export function goalPeriod(
  goal: Pick<GoalLike, "workKind" | "periodReading">,
  locale?: Locale
): GoalPeriodView | null {
  const r = goal.periodReading;
  if (goal.workKind !== "operation" || !r) return null;
  // An unknown mark (a newer pod) reads as not checked — never as met.
  const mark = (
    PERIOD_MARKS.includes(r.mark) ? r.mark : "unmeasured"
  ) as GoalPeriodMark;
  return {
    label: goalViewCopy(locale).period,
    mark,
    markLabel: resolveOperationPeriodMarkLabel(mark),
    markView: periodMark(mark),
    from: r.from,
    to: r.to,
  };
}

/** The goal's drop conditions — `null` when it names none (OMIT: nothing to fill here). */
export interface GoalDropConditionsView {
  /** "Drop it if" (the field's label). */
  label: string;
  items: { key: string; text: string }[];
}

export function goalDropConditions(
  goal: Pick<GoalLike, "dropConditions">,
  locale?: Locale
): GoalDropConditionsView | null {
  const items = goal.dropConditions
    .map((text, i) => ({ key: `drop:${i}`, text: text.trim() }))
    .filter((c) => c.text.length > 0);
  return items.length > 0
    ? { label: goalViewCopy(locale).dropIf, items }
    : null;
}

/** The empty "Done when" answer for a lasting goal — `null` when it has criteria. */
export type GoalLastingView =
  | { tone: "invite"; title: string; action: string }
  | { tone: "explain"; title: string; description: string };

/** What leads "Done when", above its rows (`GoalView.criteria`) and count. */
export interface GoalDoneWhenView {
  /** What done looks like — `null` when unsaid (never the purpose in its place). */
  endState: string | null;
  lasting: GoalLastingView | null;
}

/**
 * "Keep it running" — offered to a person on a goal closed as MET that is not
 * itself an operation (the pod refuses any other source). A repeat answers
 * the live operation already started (`exists`): the host lands on it.
 */
export function goalMayKeepRunning(
  goal: Pick<GoalLike, "status" | "verdict" | "workKind">,
  viewer: GoalViewer
): boolean {
  return (
    viewer.kind === "person" &&
    !!viewer.userId &&
    goal.status === "completed" &&
    goal.verdict === "met" &&
    goal.workKind !== "operation"
  );
}

/** The door to Declare done — `null` when the viewer may neither close nor drop. */
export interface GoalDeclareDoor {
  label: string;
  /** The judge has a verdict waiting (in review): the page's primary. */
  primary: boolean;
}

export interface GoalView {
  header: GoalHeaderView;
  doneWhen: GoalDoneWhenView;
  /** `null` = participants not read — say so, never an empty "Who's on it". */
  participants: GoalParticipantRow[] | null;
  dropConditions: GoalDropConditionsView | null;
  moves: GoalStatusMove[];
  verdicts: GoalVerdicts;
  declare: GoalDeclareDoor | null;
  /** The viewer may change the goal (end state, criteria, people): its owner or judge, a person. */
  mayEdit: boolean;
  /** The "Done when" rows, in the goal's declared order. */
  criteria: GoalCriterionRow[];
  /** "3 of 5 met · 1 claimed" — never a percent. */
  count: GoalCriteriaCount;
  /** An operation's week (R6); `null` otherwise. */
  period: GoalPeriodView | null;
  /** "Keep it running" (R6) — `null` when not offered (see `goalMayKeepRunning`). */
  keepRunning: { label: string } | null;
}

export interface GoalViewOptions {
  viewer: GoalViewer;
  /** A fallback name for a participant the read did not name — see `GoalNameOf`. */
  nameOf?: GoalNameOf;
  now?: Date;
  /** The words' language; default the ambient catalog locale. */
  locale?: Locale;
}

/** The whole view of one goal for one viewer. */
export function goalViewFor(
  goal: GoalLike,
  { viewer, nameOf, now, locale }: GoalViewOptions
): GoalView {
  const copy = goalViewCopy(locale);
  const header = goalHeader(goal, nameOf);
  const rows = goalCriterionRows(goal, viewer, locale);
  const count = goalCriteriaCount(goal);
  const verdicts = goalVerdicts(goal, viewer);
  const mayEdit = viewerMayStaff(goal, viewer);
  const lasting: GoalLastingView | null =
    goal.criteria.length > 0
      ? null
      : mayEdit
        ? {
            tone: "invite",
            title: copy.lastingInvite,
            action: copy.addCriteria,
          }
        : {
            tone: "explain",
            title: copy.lastingTitle,
            description: copy.lastingExplain,
          };
  const declare: GoalDeclareDoor | null =
    verdicts.mayClose || verdicts.mayDrop
      ? {
          label:
            goal.workKind === "operation"
              ? resolveActionLabel("retire", "imperative", locale)
              : copy.declareDone,
          primary: verdicts.mayClose && goal.inReview === true,
        }
      : null;
  return {
    header,
    doneWhen: { endState: header.endState, lasting },
    participants: goalParticipantRows(goal, viewer, nameOf, now),
    dropConditions: goalDropConditions(goal, locale),
    moves: goalStatusMoves(goal, viewer),
    verdicts,
    declare,
    mayEdit,
    criteria: rows,
    count,
    period: goalPeriod(goal, locale),
    // The pod's verb for `startOperationFrom` ("Keep it running").
    keepRunning: goalMayKeepRunning(goal, viewer)
      ? {
          label: resolveActionLabel("track.keep_running", "imperative", locale),
        }
      : null,
  };
}
