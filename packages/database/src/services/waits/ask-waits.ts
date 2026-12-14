/**
 * QUESTIONS WRITE WAITS (plan b4e8769a §11.4 A7; Waits plan 0cd0e3bc §3, A7:
 * "a question's `resolvesWhen` creates a Wait from the start"). A question is
 * a slot the person owes (`owner: 'human'`, an `ask`); when it carries a
 * `resolvesWhen`, the event that answers it without the person, that
 * condition is ONE `waits` row. Every OTHER question (an `ask` the person
 * owes) has one too, on its own answer (`askUntilOf`, plan A6): all it does
 * is lapse it back to the agent.
 *
 *   subject   `slot` `<session id>/<slot key>` (`slotSubjectId`: the slot's
 *             own transition subject);
 *   until     the `resolvesWhen` (the one grammar, `waitUntilOf`), else the
 *             question's own answer (`answer:<session>/<key>`);
 *   then      `close_ask`: the question is retired `resolved`, with its
 *             receipt (`resolvedBy`), never an answer written;
 *   lapse     the slot's `lapsesAt`, else {@link ASK_LAPSE_DAYS} days after
 *             the later of `owedSince` and the Wait's birth, `onLapse` = `close_ask`
 *             `lapsed`: it goes back to the agent, unanswered (plan W4).
 *             ALWAYS: a lapsed question never takes an answer, the
 *             recommended one included; the slot's own `onLapse` is not read
 *             (`effectiveOnLapse`, #1889 review i);
 *   since     when it became the person's (the look-back reads facts against
 *             it);
 *   origin    `ask`.
 *
 * {@link bindAskWaits} runs inside EVERY slot door's transaction, from
 * `oweSlotTransitions` (the one step each locked slot write already takes,
 * `../lifecycle/slot-transition.ts`), so the question and its Wait commit
 * together, or neither does, whichever door filed it. That is why the Wait
 * does not wait for the one question door (A3 `fileAsk`): it is born where
 * every door already passes.
 *
 * What it does to a question's Waits, the slots as the write locked them
 * (`before`) and as it writes them (`after`):
 *  - owed by the person with a `resolvesWhen` or an `ask`, and no waiting
 *    Wait on that same ref: one is created (a second write is a no-op: the unique index
 *    and the read below);
 *  - a waiting Wait whose question is no longer the same
 *    ({@link askWaitStanding}): answered by the person first → `superseded`
 *    (`answered_first`, plan W9: a visible line, never a notice); retired,
 *    done or handed back → `cancelled` (`question_closed`); its
 *    `resolvesWhen` changed → `cancelled` (`question_changed`), and the new
 *    one is created.
 * The evaluator (`@synap/jobs` `workers/waits.ts`) re-judges the same
 * standing under the session's lock before it acts, so a door that writes
 * slots without this step (a raw producer) is caught there, and by the minute
 * tick's safety net.
 *
 * A write whose slots carry no `resolvesWhen` and no ask the person owes,
 * before or after, reads and writes nothing here (the cheap path every other
 * slot write takes).
 *
 * Writes go through the one door (`waits-service.ts`, tripwire
 * `wait-one-door`); this module only reads `waits` and calls the door.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createLogger } from "@synap-core/core";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import { ASK_LAPSE_DAYS } from "@synap-core/types/ask/envelope";
import { isOwedByYouIn, slotSubjectId } from "@synap-core/types/units";
import {
  waitUntilOf,
  type WaitEffect,
  type WaitRecord,
} from "@synap-core/types/waits";
import type * as schema from "../../schema/index.js";
import { waits } from "../../schema/waits.js";
import { focusSessions } from "../../schema/focus-sessions.js";
import {
  cancelWait,
  createWait,
  supersedeWait,
  waitRecordOf,
  type CreateWaitInput,
} from "./waits-service.js";

const logger = createLogger({ module: "ask-waits" });

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const DAY_MS = 86_400_000;

/** The `origin` of every Wait a question makes. */
export const ASK_WAIT_ORIGIN = "ask";

/** The `subject_type` of a question's Wait: the slot is its own subject. */
export const ASK_WAIT_SUBJECT_TYPE = "slot" as const;

/** What a question's Wait does when its event comes: close it, `resolved`. */
export const ASK_CLOSE_RESOLVED: WaitEffect = {
  kind: "close_ask",
  params: { reason: "resolved" },
};

/** What it does when nobody answered in time: back to the agent, `lapsed`. */
export const ASK_CLOSE_LAPSED: WaitEffect = {
  kind: "close_ask",
  params: { reason: "lapsed" },
};

/** A slot as a question's Wait reads it (stored `expected_outputs` item). */
export interface AskWaitSlot {
  key?: string | null;
  label?: string | null;
  owner?: string | null;
  kind?: string | null;
  status?: string | null;
  answer?: unknown;
  retiredAt?: string | null;
  optional?: boolean | null;
  owedSince?: string | null;
  resolvesWhen?: { moves: string; to?: string } | null;
  lapsesAt?: string | null;
  [k: string]: unknown;
}

/** The session a question lives in. */
export interface AskWaitSession {
  id: string;
  /** The session's owner: the Wait's owner (its facts are read under them). */
  userId: string;
  workspaceId: string | null;
}

const nameOf = (slot: AskWaitSlot): string | null =>
  (typeof slot.key === "string" && slot.key) ||
  (typeof slot.label === "string" && slot.label) ||
  null;

const validDate = (iso: unknown): Date | null => {
  if (typeof iso !== "string" || !iso) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at;
};

const isSlot = (v: unknown): v is AskWaitSlot =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Is this slot the person's open question now (owed by them, in its list)? */
function owedByPerson(slot: AskWaitSlot, outputs: readonly unknown[]): boolean {
  return isOwedByYouIn(slot as Parameters<typeof isOwedByYouIn>[0], outputs);
}

/**
 * WHAT A QUESTION'S WAIT WAITS ON (plan b4e8769a A6, "every question lapses
 * through a Wait"): its `resolvesWhen`, else, for a question with an `ask`
 * and a key, the person's own answer to it (`answer:<session>/<key>`). That
 * second Wait never fires: the person answering it is its end (`answered`,
 * superseded, judged before any fact), so all it does is LAPSE, back to the
 * agent after {@link ASK_LAPSE_DAYS} days unanswered. Null for anything else:
 * a slot with no ask is a hand-over, not a question, and does not lapse.
 * Pure.
 */
export function askUntilOf(
  sessionId: string,
  slot: AskWaitSlot
): { moves: string; to?: string } | null {
  if (slot.resolvesWhen) return slot.resolvesWhen;
  if (slot.ask == null || typeof slot.key !== "string" || !slot.key) {
    return null;
  }
  return { moves: `answer:${sessionId}/${slot.key}` };
}

/**
 * Is this a question's LAPSE-ONLY Wait (on its own answer, {@link askUntilOf})?
 * Its `until` is never met by a fact: the person answering ends it as
 * `answered` (the standing), and a session that ends with the question kept
 * owed must not "resolve" it. The evaluator only lapses it. Pure.
 */
export function isLapseOnlyAskWait(
  wait: Pick<WaitRecord, "subjectId" | "untilRef">
): boolean {
  return (
    wait.untilRef.toLowerCase() === `answer:${wait.subjectId}`.toLowerCase()
  );
}

/**
 * The Wait a question makes, or null when it makes none (not owed by the
 * person, not a question ({@link askUntilOf}), no name, or an `until` that
 * names nothing). Pure: the binding and the evaluator's standing share it.
 */
export function askWaitInput(
  session: AskWaitSession,
  slot: AskWaitSlot,
  outputs: readonly unknown[],
  opts: { now: Date; cause?: TransitionCause | null }
): CreateWaitInput | null {
  const until = askUntilOf(session.id, slot);
  if (!until || !owedByPerson(slot, outputs)) return null;
  const subjectId = slotSubjectId(session.id, {
    key: slot.key ?? null,
    label: slot.label ?? null,
  });
  if (!subjectId) return null;
  if (!waitUntilOf(until)) return null;
  const since = validDate(slot.owedSince) ?? opts.now;
  // The lapse counts from when the question first gets its Wait, never
  // earlier: a question owed for 30 days before its Wait existed still gets
  // the full ASK_LAPSE_DAYS, so no card leaves the person's queue on the
  // first tick (founder's live cards, lead decision 13 Dec 2026). There is NO
  // backfill: a question owed before this shipped gets its Wait only when its
  // session's slots are next written (every slot write binds the session's
  // open questions, `bindAskWaits`); until then it never lapses (#1889
  // review h; a backfill with a founder digest is a founder decision).
  const anchor = Math.max(since.getTime(), opts.now.getTime());
  const lapsesAt =
    validDate(slot.lapsesAt) ?? new Date(anchor + ASK_LAPSE_DAYS * DAY_MS);
  return {
    userId: session.userId,
    workspaceId: session.workspaceId,
    subjectType: ASK_WAIT_SUBJECT_TYPE,
    subjectId,
    subjectPart: null,
    until,
    then: ASK_CLOSE_RESOLVED,
    lapsesAt,
    onLapse: ASK_CLOSE_LAPSED,
    since,
    cause: opts.cause ?? null,
    origin: ASK_WAIT_ORIGIN,
  };
}

/** Where a question's Wait stands against its slot as it is NOW. */
export type AskWaitStanding =
  /** Still the person's open question, on the same `until` (`askUntilOf`). */
  | "same"
  /** The person answered it first (plan W9: superseded). */
  | "answered"
  /** Retired, done, handed back to the agent, or gone. */
  | "closed"
  /** Still owed, but it waits on another `until` now (or is no question). */
  | "changed";

/**
 * The slot a question's Wait names in this list: by key first, then by label
 * (a slot filed before its key was minted is named by its label).
 */
export function askWaitSlotIn(
  wait: Pick<WaitRecord, "subjectId">,
  outputs: readonly unknown[]
): AskWaitSlot | undefined {
  const name = askWaitSlotName(wait);
  if (!name) return undefined;
  const slots = outputs.filter(isSlot);
  return (
    slots.find((s) => s.key === name) ?? slots.find((s) => s.label === name)
  );
}

/** The session and slot name a question's Wait names (`<session>/<slot>`). */
export function askWaitSessionId(
  wait: Pick<WaitRecord, "subjectId">
): string | null {
  const i = wait.subjectId.indexOf("/");
  return i > 0 ? wait.subjectId.slice(0, i) : null;
}

function askWaitSlotName(wait: Pick<WaitRecord, "subjectId">): string | null {
  const i = wait.subjectId.indexOf("/");
  return i > 0 && i < wait.subjectId.length - 1
    ? wait.subjectId.slice(i + 1)
    : null;
}

const hasAnswer = (slot: AskWaitSlot): boolean => {
  const a = slot.answer;
  return (
    a != null && (typeof a !== "object" || Object.keys(a as object).length > 0)
  );
};

/**
 * Where this Wait stands against its question in `outputs` (the session's
 * whole list as stored now). Pure.
 */
export function askWaitStanding(
  wait: Pick<WaitRecord, "subjectId" | "untilRef" | "untilTo">,
  outputs: readonly unknown[]
): AskWaitStanding {
  const slot = askWaitSlotIn(wait, outputs);
  if (!slot) return "closed";
  if (!owedByPerson(slot, outputs)) {
    return hasAnswer(slot) && slot.retiredAt == null ? "answered" : "closed";
  }
  const sessionId = askWaitSessionId(wait);
  const wants = sessionId ? askUntilOf(sessionId, slot) : null;
  const until = wants ? waitUntilOf(wants) : null;
  return until &&
    until.ref === wait.untilRef &&
    (until.to ?? null) === (wait.untilTo ?? null)
    ? "same"
    : "changed";
}

/** How a Wait whose question moved on ends (never `fired`: nothing happened). */
export async function endAskWait(
  tx: Db | Tx,
  wait: Pick<WaitRecord, "id">,
  standing: Exclude<AskWaitStanding, "same">,
  now: Date
) {
  switch (standing) {
    case "answered":
      return supersedeWait(
        tx,
        { id: wait.id, outcomeCode: "answered_first" },
        now
      );
    case "closed":
      return cancelWait(
        tx,
        { id: wait.id, outcomeCode: "question_closed" },
        now
      );
    case "changed":
      return cancelWait(
        tx,
        { id: wait.id, outcomeCode: "question_changed" },
        now
      );
  }
}

/** The waiting question Waits on these slots, in one read (the subject index). */
async function waitingAskWaitsOf(
  tx: Db | Tx,
  subjectIds: readonly string[]
): Promise<WaitRecord[]> {
  if (subjectIds.length === 0) return [];
  const rows = await (tx as Db)
    .select()
    .from(waits)
    .where(
      and(
        eq(waits.subjectType, ASK_WAIT_SUBJECT_TYPE),
        inArray(waits.subjectId, [...new Set(subjectIds)]),
        eq(waits.origin, ASK_WAIT_ORIGIN),
        eq(waits.state, "waiting")
      )
    );
  return rows.map(waitRecordOf);
}

/** What one binding did (counted for its log line and its tests). */
export interface AskWaitsBound {
  created: string[];
  kept: string[];
  ended: string[];
  invalid: string[];
}

/**
 * THE SLOT DOORS' STEP (see the header), in the caller's transaction, with
 * the slots as locked and as written. A Wait the door cannot store (a bug:
 * the slot wire judged the same `resolvesWhen`) never refuses the person's
 * write: it is logged, and the question stays on the card without it.
 */
export async function bindAskWaits(
  tx: Db | Tx,
  input: {
    session: AskWaitSession;
    before: readonly unknown[] | null | undefined;
    after: readonly unknown[] | null | undefined;
    cause?: TransitionCause | null;
    now?: Date;
  }
): Promise<AskWaitsBound> {
  const bound: AskWaitsBound = {
    created: [],
    kept: [],
    ended: [],
    invalid: [],
  };
  const before = (input.before ?? []).filter(isSlot);
  const after = (input.after ?? []).filter(isSlot);
  // The cheap path: no question here (a `resolvesWhen`, or an ask the
  // person owes, which lapses through its Wait), before or after.
  const asked = [...before, ...after].filter(
    (s) => s.resolvesWhen || (s.ask != null && s.owner === "human")
  );
  if (asked.length === 0) return bound;
  const now = input.now ?? new Date();
  const session = input.session;
  const subjectIds = asked
    .map((s) =>
      slotSubjectId(session.id, { key: s.key ?? null, label: s.label ?? null })
    )
    .filter((id): id is string => !!id);
  // A question filed by its label before its key was minted is the same
  // question under its key now: read both spellings.
  for (const s of after) {
    if (s.key && s.label && s.resolvesWhen) {
      subjectIds.push(`${session.id}/${s.label}`);
    }
  }
  const standing = await waitingAskWaitsOf(tx, subjectIds);
  const live = new Map<string, WaitRecord>();
  for (const w of standing) {
    const where = askWaitStanding(w, after);
    if (where === "same") {
      const slot = askWaitSlotIn(w, after);
      const name = slot ? nameOf(slot) : null;
      if (name && !live.has(name)) {
        live.set(name, w);
        bound.kept.push(w.id);
        continue;
      }
      // A second waiting Wait on the same question (two spellings of it):
      // one is enough.
      await cancelWait(tx, { id: w.id, outcomeCode: "question_changed" }, now);
      bound.ended.push(w.id);
      continue;
    }
    await endAskWait(tx, w, where, now);
    bound.ended.push(w.id);
  }
  for (const slot of after) {
    const name = nameOf(slot);
    if (!name || live.has(name)) continue;
    const made = askWaitInput(session, slot, after, {
      now,
      cause: input.cause,
    });
    if (!made) continue;
    const r = await createWait(tx, made, now);
    switch (r.status) {
      case "created":
        bound.created.push(r.wait.id);
        break;
      case "exists":
        bound.kept.push(r.wait.id);
        break;
      case "invalid":
        bound.invalid.push(r.message);
        break;
    }
  }
  if (bound.invalid.length > 0) {
    logger.error(
      {
        event: "ask_wait_invalid",
        sessionId: session.id,
        messages: bound.invalid,
      },
      "question: a Wait could not be stored — the question stands, it will not close on its own"
    );
  }
  return bound;
}

/** A question's session as the evaluator and the close read it. */
export interface AskWaitSessionRow {
  id: string;
  userId: string;
  status: string;
  channelId: string | null;
  workspaceId: string | null;
  expectedOutputs: unknown[];
}

/**
 * The session a question's Wait names, read (and, with `lock`, row-locked
 * `FOR UPDATE`: the lock every slot door takes, so nothing changes its slots
 * until the caller commits). Null when it is gone.
 */
export async function readAskWaitSession(
  tx: Db | Tx,
  wait: Pick<WaitRecord, "subjectId">,
  opts: { lock?: boolean } = {}
): Promise<AskWaitSessionRow | null> {
  const sessionId = askWaitSessionId(wait);
  if (!sessionId) return null;
  const q = (tx as Db)
    .select({
      id: focusSessions.id,
      userId: focusSessions.userId,
      status: focusSessions.status,
      channelId: focusSessions.channelId,
      workspaceId: focusSessions.workspaceId,
      expectedOutputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  const [row] = opts.lock ? await q.for("update") : await q;
  if (!row) return null;
  return {
    id: row.id,
    userId: row.userId,
    status: String(row.status),
    channelId: row.channelId ?? null,
    workspaceId: row.workspaceId ?? null,
    expectedOutputs: Array.isArray(row.expectedOutputs)
      ? (row.expectedOutputs as unknown[])
      : [],
  };
}
