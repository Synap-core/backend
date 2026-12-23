/**
 * IS THE WAIT OVER? (Waits plan W1) — the pure evaluator: one switch on the
 * parsed `until` that calls TODAY's rules, never a new one:
 *  - a `date:`: the clock against its instant, or the start of its calendar
 *    day in the owner's time zone;
 *  - a fact a producer posts (`pr:` / `main:` / `job:`): `holdSettled`, over
 *    the owner's recorded facts; `ai:available`: `aiHoldMet`, over the pod's
 *    own availability reading;
 *  - `template:<space>`: the pod's own reading, now, of whether that space is
 *    current with its template;
 *  - another thing's move: {@link subjectWaitMet} (the hold-resume rule: a
 *    move after the wait began that `holdWokenBy` accepts, or the thing
 *    already stands where the wait wants it);
 *  - the person's answer or a proposal: {@link answerWaitMet} /
 *    {@link proposalWaitMet} (the hold-resume rule, owner-floored).
 *
 * The hold-resume worker calls the same three rules, so a hold and a Wait can
 * never disagree on what "met" means. The facts are READ by the caller
 * (`WaitFacts`); a fact the caller did not read is a caller error (thrown),
 * never "not met": an empty read and a missing one are different facts.
 */
import {
  UNTIL_TO_ENDED,
  holdWaitSlotMatches,
  holdWokenBy,
  parseHoldMovesRef,
  parseUntilDate,
} from "../lifecycle/hold.js";
import {
  isTerminalLifecycleCategory,
  type LifecycleCategory,
} from "../lifecycle/index.js";
import { isTerminalSessionStatus } from "../focus-sessions/statuses.js";
// Through the package's own entry: these rules' module is the producer facts'
// home, and its path names that domain (`agnostic-backend` counts a path that
// spells it, so a deep import of it is a hit: review S2 was tried and reverted).
import { aiHoldMet, holdSettled } from "../index.js";
import { parseWaitUntil, waitDayStart } from "./until.js";

// ─── The rules hold-resume and the evaluator share ─────────────────────────

/** One recorded move of the awaited thing (its transition log, oldest first). */
export interface WaitSubjectMove {
  to: string;
  category: string;
  /** ISO time the move was recorded. */
  recordedAt: string;
  transitionId?: string;
}

/**
 * THE RULE of a wait on another thing's move (`until.moves` =
 * `<subjectType>:<id>`), decided on the thing's RECORDED moves, never on its
 * current status alone: met by the first move recorded after `since` that
 * `holdWokenBy` accepts (any move, or one landing on `to` as a status or a
 * category); else when its latest move already stands where the wait wants it
 * (on `to`; with no `to`, an end: done or lost, it will not move for this
 * wait again). Null while it waits, or when `moves` names no subject.
 */
export function subjectWaitMet(
  until: { moves: string; to?: string },
  since: string,
  log: readonly WaitSubjectMove[]
): { by: "moved" | "stands"; move: WaitSubjectMove } | null {
  const ref = parseHoldMovesRef(until.moves);
  if (!ref) return null;
  const sinceMs = Date.parse(since);
  const ended = until.to === UNTIL_TO_ENDED;
  const woke = log.find(
    (m) =>
      Date.parse(m.recordedAt) > sinceMs &&
      (ended
        ? isTerminalLifecycleCategory(m.category as LifecycleCategory)
        : holdWokenBy(until, { ...ref, to: m.to, category: m.category }))
  );
  if (woke) return { by: "moved", move: woke };
  const latest = log.at(-1);
  return latest && standsWhereWaitWants(until, latest)
    ? { by: "stands", move: latest }
    : null;
}

/** The awaited thing's latest move leaves nothing more to wait for. */
function standsWhereWaitWants(
  until: { to?: string },
  latest: { to: string; category: string }
): boolean {
  return until.to != null && until.to !== UNTIL_TO_ENDED
    ? until.to === latest.to || until.to === latest.category
    : isTerminalLifecycleCategory(latest.category as LifecycleCategory);
}

/** The session a wait on an answer reads (`answer:<session>/<slot>`). */
export interface WaitAnswerSession {
  userId: string;
  status: string;
  /** The session's declared slots, as stored. */
  expectedOutputs: unknown;
}

/**
 * THE RULE of a wait on the person's answer: `answered` when the slot (its key
 * or label) of a session the wait's OWNER owns carries an answer by that owner
 * (a relayed answer is the person's words too), or that owner's attestation
 * ("I did this" on an act ask, `attestedAt`: the deed is the answer);
 * `ended` when that session ended (closed, cancelled, failed) without one,
 * or when the slot itself was
 * RETIRED without one (`retiredAt`: it closed on its own when its
 * `resolvesWhen` happened, it lapsed, its asker withdrew it, its parameter
 * arrived by another door), since nobody will answer it now; else null.
 * Another person's session never answers it.
 *
 * A slot the asking agent withdrew itself resumes a pause on it too, on
 * purpose: the wait is over either way, and a pause left on a question nobody
 * can answer any more would only lapse later.
 */
export function answerWaitMet(
  slotName: string,
  ownerId: string,
  session: WaitAnswerSession | null | undefined
): "answered" | "ended" | null {
  if (!session || session.userId !== ownerId) return null;
  const slots = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as Array<{
        key?: unknown;
        label?: unknown;
        answer?: { answeredAt?: unknown; answeredBy?: unknown } | null;
        attestedAt?: unknown;
        attestedBy?: unknown;
        retiredAt?: unknown;
      }>)
    : [];
  const named = slots.filter((slot) => holdWaitSlotMatches(slot, slotName));
  // The owner's "I did this" on an act ask (`attestedAt`) is its answer too.
  const answered = named.some(
    (slot) =>
      (typeof slot.answer?.answeredAt === "string" &&
        slot.answer.answeredBy === session.userId) ||
      (typeof slot.attestedAt === "string" &&
        slot.attestedBy === session.userId)
  );
  if (answered) return "answered";
  // `!= null`, as the owed floor reads it (`isDeliverableOutstanding`).
  const retired = named.length > 0 && named.every((s) => s.retiredAt != null);
  return retired || isTerminalSessionStatus(session.status) ? "ended" : null;
}

/** The proposal a wait on a decision reads, with its session's owner. */
export interface WaitProposal {
  status: string;
  /** The owner of the session it was filed under. */
  ownerId: string | null;
}

/**
 * THE RULE of a wait on a proposal: met once it is no longer pending
 * (decided, expired, withdrawn), and only for one filed under a session the
 * wait's owner owns.
 */
export function proposalWaitMet(
  ownerId: string,
  proposal: WaitProposal | null | undefined
): boolean {
  return Boolean(
    proposal && proposal.ownerId === ownerId && proposal.status !== "pending"
  );
}

// ─── The evaluator ─────────────────────────────────────────────────────────

/** The pod's latest reading of its AI availability (`aiHoldMet`'s input). */
export type WaitAiReading = Parameters<typeof aiHoldMet>[1];

/** The owner's recorded producer facts (`events` rows) `holdSettled` reads. */
export type WaitFactRows = Parameters<typeof holdSettled>[3];

/**
 * What the caller read for ONE Wait. Only the fact its `until` names is
 * needed; `undefined` = not read (an error), `null` = read and absent.
 */
export interface WaitFacts {
  now: Date;
  /** The owner's IANA zone, for a calendar-day `date:` (UTC when none). */
  timeZone?: string | null;
  /** The owner's recorded facts that may name it (a fact ref but `ai:`). */
  factRows?: WaitFactRows;
  /** The pod's AI availability (`ai:available`). */
  ai?: WaitAiReading;
  /** The awaited thing's recorded moves, oldest first (a subject ref). */
  moves?: readonly WaitSubjectMove[];
  /** The session an `answer:` names. */
  session?: WaitAnswerSession | null;
  /** The proposal a `proposal:` names. */
  proposal?: WaitProposal | null;
  /**
   * Why the proposal a `moot:` names has nothing left to decide (a stable
   * code), or null while it has.
   */
  moot?: string | null;
  /** Is the space a `template:` names current with its template, now? */
  templateCurrent?: boolean;
}

/** A Wait as the evaluator reads it (a `WaitRecord` is one). */
export interface WaitToJudge {
  userId: string;
  untilRef: string;
  untilTo: string | null;
  since: Date | string;
}

/** Why a Wait is over: which rule said so, and the fact that ended it. */
export type WaitMet =
  | { by: "date"; at: Date }
  | {
      by: "fact";
      settled: NonNullable<ReturnType<typeof holdSettled>>;
      eventId: string | null;
    }
  | { by: "ai" }
  | { by: "moved" | "stands"; move: WaitSubjectMove }
  | { by: "answered" | "ended" }
  | { by: "decided" }
  | { by: "moot"; reason: string }
  | { by: "template" };

function read<T>(value: T | undefined, name: keyof WaitFacts): T {
  if (value === undefined) {
    throw new Error(
      `waitMet: the ${name} this Wait names were not read (a caller error, never "not met").`
    );
  }
  return value;
}

/**
 * THE EVALUATOR: why this Wait is over, or null while it waits. Throws when
 * its stored `until` does not parse (a row no door could write) or when the
 * fact it names was not read.
 */
export function waitMet(wait: WaitToJudge, facts: WaitFacts): WaitMet | null {
  const to = wait.untilTo ?? undefined;
  const target = parseWaitUntil({
    moves: wait.untilRef,
    ...(to != null ? { to } : {}),
  });
  if (!target) {
    throw new Error(`waitMet: "${wait.untilRef}" is not a Wait's until.`);
  }
  const since =
    wait.since instanceof Date ? wait.since.toISOString() : wait.since;
  switch (target.kind) {
    case "date": {
      const date = parseUntilDate(target.at);
      if (!date) {
        throw new Error(`waitMet: "${wait.untilRef}" is not a Wait's until.`);
      }
      const at =
        date.kind === "instant"
          ? new Date(date.at)
          : waitDayStart(date.day, facts.timeZone);
      return facts.now.getTime() >= at.getTime() ? { by: "date", at } : null;
    }
    case "fact": {
      const ref = target.ref;
      if (ref.kind === "ai") {
        return aiHoldMet(since, read(facts.ai, "ai")) ? { by: "ai" } : null;
      }
      const settled = holdSettled(
        ref,
        { to: target.to },
        since,
        read(facts.factRows, "factRows")
      );
      return settled
        ? { by: "fact", settled, eventId: settled.eventId ?? null }
        : null;
    }
    case "subject": {
      const met = subjectWaitMet(
        { moves: wait.untilRef, ...(to != null ? { to } : {}) },
        since,
        read(facts.moves, "moves")
      );
      return met;
    }
    case "moot": {
      const reason = read(facts.moot, "moot");
      return reason ? { by: "moot", reason } : null;
    }
    case "template":
      return read(facts.templateCurrent, "templateCurrent")
        ? { by: "template" }
        : null;
    case "wait": {
      if (target.ref.kind === "answer") {
        const by = answerWaitMet(
          target.ref.slot,
          wait.userId,
          read(facts.session, "session")
        );
        return by ? { by } : null;
      }
      return proposalWaitMet(wait.userId, read(facts.proposal, "proposal"))
        ? { by: "decided" }
        : null;
    }
  }
}
