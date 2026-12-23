/**
 * ONE `until` GRAMMAR (Waits plan W1, §2B): what a Wait waits for, in the
 * exact grammar of a hold's `until` (`../lifecycle/hold.ts`: a transition
 * subject's move, a fact a producer posts, a wait on the person) plus
 * `date:<ISO>`. A hold's `until: { date }` input is the same date, spelled
 * `date:<ISO instant>` once read here, or `date:<day>` when it names a
 * calendar day (a day is the owner's day, never midnight UTC); a question's
 * `resolvesWhen` is the same grammar too.
 *
 * Nothing here parses a ref by hand: the classifier, the problem rule and the
 * spelling are the hold module's (`classifyUntilMoves`, `untilProblem`,
 * `untilMovesRef`), and tripwire `wait-until-one-grammar` keeps it so.
 *
 * THE LOOK-BACK TABLE ({@link WAIT_LOOK_BACK}) says, once, which facts
 * recorded BEFORE a Wait began still count: a STATE ref is met by what stands
 * now, whenever it was recorded (a decided proposal, a merged change); an EDGE
 * ref only by a fact recorded after `since` (a CI run, a move); BOTH = an
 * edge after `since`, or a state that already ends the wait. A Wait is checked
 * against recorded facts the moment it is made (the "event before the wait"
 * race), and this table is what that check reads.
 *
 * Pure: run-time imports are the hold module and THE ONE DATE RULE.
 */
import {
  HOLD_DEV_TO,
  UNTIL_DATE_PREFIX,
  classifyUntilMoves,
  parseUntilDate,
  untilMovesRef,
  untilProblem,
  waitDayStart,
  type HoldUntil,
  type HoldWaitRef,
  type UntilTarget,
} from "../lifecycle/hold.js";
import { dateNeedsZone, instantIn, wholeDayOf } from "../time/zone.js";

/** The first instant of a calendar day in a zone (moved to the hold module, which judges "already past" by it). */
export { waitDayStart };

/** What an `until` names, parsed (the hold module's one shape). */
export type WaitTarget = UntilTarget;

/**
 * An `until` as a door receives it: `{ moves, to? }` (a `date:` ref allowed),
 * or a hold's `{ date }`.
 */
export type WaitUntilInput = HoldUntil;

/** The words a Wait's `until` is judged in. */
export const WAIT_UNTIL_FIELD = "wait.until";

/**
 * What is wrong with a Wait's `until`, or null: THE one rule
 * (`untilProblem`), with the `date:` form, in a Wait's words. With `now`, a
 * date must lie ahead; without, the shape alone is judged.
 */
export function waitUntilProblem(
  until: WaitUntilInput | null | undefined,
  opts: { now?: Date; field?: string; timeZone?: string | null } = {}
): string | null {
  if (!until) return `${opts.field ?? WAIT_UNTIL_FIELD} is required.`;
  // A Wait's ref is read trimmed (its stored spelling is), as a question's is.
  const read: HoldUntil =
    "moves" in until ? { ...until, moves: until.moves.trim() } : until;
  return untilProblem(read, {
    field: opts.field ?? WAIT_UNTIL_FIELD,
    dateRef: true,
    mootRef: true,
    templateRef: true,
    now: opts.now,
    timeZone: opts.timeZone,
  });
}

/**
 * THE PARSER of a Wait's `until` (and a question's `resolvesWhen`): what it
 * names, or null when its shape is wrong. A hold's `{ date }` reads by THE
 * ONE DATE RULE (`@synap-core/types/time`): a whole day stays the day (a
 * trigger: due at its start in the owner's zone, plan decision W5), never
 * re-spelled as midnight UTC; a time with no offset is read in the owner's
 * `timeZone` (UTC when none is known), never the server's; any other date is
 * the instant it names.
 */
export function parseWaitUntil(
  until: WaitUntilInput | null | undefined,
  opts: { timeZone?: string | null } = {}
): WaitTarget | null {
  if (!until || waitUntilProblem(until)) return null;
  if ("date" in until) {
    const day = wholeDayOf(until.date);
    if (day) return { kind: "date", at: day };
    const at = instantIn(until.date, opts.timeZone || undefined);
    return at === null
      ? null
      : { kind: "date", at: new Date(at).toISOString() };
  }
  const moves = until.moves.trim();
  if (moves.startsWith(UNTIL_DATE_PREFIX)) {
    return { kind: "date", at: moves.slice(UNTIL_DATE_PREFIX.length) };
  }
  return classifyUntilMoves(moves, until.to);
}

/**
 * `true` when reading this `until` needs its owner's zone (THE ONE DATE
 * RULE): a `date:` that names a whole day, or a `{ date }` time with no
 * offset. An instant with its offset, and every fact, needs none.
 */
export function waitUntilNeedsZone(
  until: WaitUntilInput | null | undefined
): boolean {
  if (!until) return false;
  if ("date" in until) return dateNeedsZone(until.date);
  const target = parseWaitUntil(until);
  return target?.kind === "date" && parseUntilDate(target.at)?.kind === "day";
}

/** A Wait's `until` as the `waits` row stores it. */
export interface WaitUntilStored {
  /** The ref in its ONE spelling: the unique index compares it. */
  ref: string;
  to: string | null;
  /** When a `date:` Wait comes due; null for every other ref. */
  at: Date | null;
}

/**
 * THE STORED SPELLING of a Wait's `until`, or null when it names nothing: a
 * fact's or a wait's ref in the hold's one spelling, an instant as
 * `date:<toISOString()>`, a calendar day kept as the day (`date:2026-12-15`,
 * due at that day's start in the owner's `timeZone`, plan decision W5;
 * UTC when none is known).
 */
export function waitUntilOf(
  until: WaitUntilInput | null | undefined,
  opts: { timeZone?: string | null } = {}
): WaitUntilStored | null {
  const target = parseWaitUntil(until, opts);
  if (!target) return null;
  if (target.kind === "date") {
    const date = parseUntilDate(target.at);
    if (!date) return null;
    if (date.kind === "instant") {
      const at = new Date(date.at);
      return { ref: `${UNTIL_DATE_PREFIX}${at.toISOString()}`, to: null, at };
    }
    return {
      ref: `${UNTIL_DATE_PREFIX}${date.day}`,
      to: null,
      at: waitDayStart(date.day, opts.timeZone),
    };
  }
  return {
    ref: untilMovesRef(target),
    to:
      target.kind === "wait" ||
      target.kind === "moot" ||
      target.kind === "template"
        ? null
        : target.to,
    at: null,
  };
}

/** Which recorded facts count for a ref (see the file header). */
export type WaitLookBack = "state" | "edge" | "both";

type FactKind = keyof typeof HOLD_DEV_TO;
/** Per fact kind: its rule with no `to` (`default`), and per `to` it accepts. */
type FactLookBack = {
  [K in FactKind]: { default: WaitLookBack } & Record<
    (typeof HOLD_DEV_TO)[K][number],
    WaitLookBack
  >;
};

/**
 * THE LOOK-BACK TABLE, declared once. Every form is classified: a `to` added
 * to `HOLD_DEV_TO` stops the build until it has a row here. Each row is what
 * today's rule already does, pinned against that rule by `met.test.ts`:
 *  - `date`: the clock, whenever;
 *  - `moot`: what stands now (the proposal's target), whenever;
 *  - `template`: what stands now (the space's template health), whenever;
 *  - `subject`: a move after `since` (onto `to`, when given), or the thing
 *    already stands where the wait wants it (on `to`; with none, ended);
 *  - `wait.answer`: answered whenever, or its session ended;
 *  - `wait.proposal`: no longer pending, whenever;
 *  - `fact.pr`: merged or closed, whenever; its checks: a run that ended
 *    after `since`; `settles`: merged or closed whenever, or a red run after;
 *  - `fact.main`, `fact.job`, `fact.ai`: a reading made after `since`.
 */
export const WAIT_LOOK_BACK = {
  date: "state",
  moot: "state",
  template: "state",
  subject: "both",
  wait: { answer: "state", proposal: "state" },
  fact: {
    pr: {
      default: "state",
      merged: "state",
      closed: "state",
      checks_failed: "edge",
      checks_green: "edge",
      settles: "both",
    },
    main: { default: "edge" },
    job: { default: "edge", passed: "edge", failed: "edge" },
    ai: { default: "edge" },
  },
} as const satisfies {
  date: WaitLookBack;
  moot: WaitLookBack;
  template: WaitLookBack;
  subject: WaitLookBack;
  wait: Record<HoldWaitRef["kind"], WaitLookBack>;
  fact: FactLookBack;
};

/** Which recorded facts count for this `until` (its look-back table row). */
export function waitLookBack(target: WaitTarget): WaitLookBack {
  switch (target.kind) {
    case "date":
      return WAIT_LOOK_BACK.date;
    case "moot":
      return WAIT_LOOK_BACK.moot;
    case "template":
      return WAIT_LOOK_BACK.template;
    case "subject":
      return WAIT_LOOK_BACK.subject;
    case "wait":
      return WAIT_LOOK_BACK.wait[target.ref.kind];
    case "fact": {
      const rows: Record<string, WaitLookBack> =
        WAIT_LOOK_BACK.fact[target.ref.kind];
      // A parsed target's `to` is one the hold grammar accepts, and every
      // accepted `to` has a row (the table's type): a miss is a bug, loudly.
      const row = rows[target.to ?? "default"];
      if (!row) {
        throw new Error(
          `waitLookBack: no look-back row for ${target.ref.kind}:${target.to ?? "(none)"}.`
        );
      }
      return row;
    }
  }
}
