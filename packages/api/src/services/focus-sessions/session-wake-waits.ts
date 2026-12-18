/**
 * THE PRODUCERS OF WAKE WAITS (wave "One wake door", plan c9b5b7ac D1a step 4
 * and D4a): news an agent must act on becomes a `wake_session` Wait on the
 * session it holds, and THE wake door runs as that Wait's effect
 * (`wake-session-wait.ts` → `wakeSessionHolder`), never a direct call. Three
 * kinds of news:
 *
 *  1. A BLOCKER DELIVERED. A `blocked_by` link released by its own Wait
 *     (`release_link`: its blocker delivered, or its PR merged) wakes the
 *     dependent session's holder ({@link bindBlockerReleasedWake}, called in
 *     the release's transaction, so the release and its wake commit
 *     together). Only an ACTIVE dependent: a planned step (`forming`) keeps
 *     `wakePlannedSession`, its status move (the unblock reactor); a paused
 *     one resumes through its own hold, which may ask to wake (`hold.wake`).
 *  2. A LANE'S NEWS TO ITS LEAD. A child session's run ending `blocked` or
 *     `failed` (the owed fact `focus_session.run_ended`), or the child
 *     closing (any end: closed, cancelled, failed), wakes the holder of the
 *     session it was spawned from (`spawned_from`), when that one is ACTIVE.
 *     A run ending `done` while the child stays open does not: that is
 *     progress, which the lead reads when the lane ends. A lane that ENDS is
 *     always news, delivered or not: the lead's next move (take the next lane,
 *     integrate, re-plan) waits on exactly that. A paused lead is not woken
 *     here: its pause says what it waits on (a step's child run pauses its
 *     parent and settles it through its own Wait).
 *  3. THE ANSWER TO A BLOCKED RUN (D4a, the backend half). A run ending
 *     `blocked` while the session owes its person an ask (`personAskOpen`)
 *     binds one Wait per owed slot: `until answer:<session>/<slot>`, so the
 *     person's answer restarts the agent even though its run has ended. The
 *     answer door keeps its inline wake when it has someone to reach at once;
 *     it then TAKES the slot's waiting Wait first ({@link takeAnswerWakes}), so
 *     an answer wakes the agent once, never twice.
 *
 * WHAT A NEWS WAIT WAITS ON. The news already happened when the Wait is made,
 * and the one `until` grammar names no link and no run end (a link is never a
 * hold's subject, `subject-lifecycles.test.ts`): a news Wait waits on the
 * moment the news happened (`until { date }`, an instant), met at once and
 * fired by the evaluator's minute tick, durably (no `afterCommit`, which is at
 * most once). An answer Wait waits on the answer itself.
 *
 * ONCE. Each Wait carries the key its wake runs under: per (dependent, link)
 * for a blocker, per (lead, lane, fact) for a lane's news, per (session,
 * slot, run end) for an answer. A fact delivered twice makes no second Wait
 * while the first waits (the waiting-row unique index), and a Wait made again
 * after the first fired wakes nobody again (the door's note under that key
 * answers `already`).
 *
 * EVERY WAIT LAPSES: a news Wait after {@link WAKE_NEWS_LAPSE_MS} (its wake
 * deferred past that, a paused or failing session, ends `lost`), an answer
 * Wait after {@link ANSWER_WAKE_LAPSE_MS} without an answer (`lapsed`, no
 * effect). A lapse is a normal end.
 *
 * Writes go through the one door (`createWait`, `claimWait`, `cancelWait`;
 * tripwire `wait-one-door`).
 */
import {
  and,
  cancelWait,
  claimWait,
  createWait,
  db,
  eq,
  focusSessions,
  getParentSessionId,
  waits,
  type CreateWaitInput,
  type CreateWaitResult,
  type WaitsExecutor,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  registerReactor,
  type Reactor,
  type ReactorPayload,
} from "@synap/events";
import {
  holdWaitMovesRef,
  holdWaitSlotMatches,
  type TransitionCause,
} from "@synap-core/types/lifecycle";
import { isUuid } from "@synap-core/types/property-render";
import { DAY_MS } from "@synap-core/types/time";
import { isOwedByYouIn } from "@synap-core/types/units";
import { parseWaitUntil, type WaitUntilInput } from "@synap-core/types/waits";
import {
  FOCUS_SESSION_CLOSE_ACTION,
  FOCUS_SESSION_SUBJECT_TYPE,
} from "./close-event.js";
import { FOCUS_SESSION_RUN_END_ACTION } from "./lifecycle-events.js";

const logger = createLogger({ module: "session-wake-waits" });

/** The `origin` of a blocker's wake (1). */
export const BLOCKER_WAKE_WAIT_ORIGIN = "blocked_by_wake";
/** The `origin` of a lane's wake of its lead (2). */
export const LANE_WAKE_WAIT_ORIGIN = "lane_wake";
/** The `origin` of a blocked run's wake on its person's answer (3). */
export const ANSWER_WAKE_WAIT_ORIGIN = "answer_wake";

/**
 * How long a news wake may wait to be delivered (a paused session, a failing
 * reach): a DEFAULT, listed in the PR for the founder to change.
 */
export const WAKE_NEWS_LAPSE_MS = DAY_MS;
/** How long a blocked run's wake waits for its person's answer: a DEFAULT. */
export const ANSWER_WAKE_LAPSE_MS = 30 * DAY_MS;

/**
 * How long the answer door's claim of a waiting answer Wait holds: only until
 * it cancels it, the next statement.
 */
const ANSWER_TAKE_LEASE_S = 60;

/** The run verdicts a lead is woken for (`RUN_VERDICTS`: done | blocked | failed). */
const LANE_NEWS_VERDICTS: ReadonlySet<string> = new Set(["blocked", "failed"]);

/** One wake a producer owes a session. */
interface SessionWake {
  /** The session whose holder is woken (the Wait's subject). */
  sessionId: string;
  /** Its owner: the Wait's owner. */
  userId: string;
  workspaceId: string | null;
  /** What the news is about (`subject_part`): one waiting Wait per part. */
  part: string;
  until: WaitUntilInput;
  /** The key the wake runs under: the same key never wakes twice. */
  idempotencyKey: string;
  /** The pod's line: what happened. */
  reason: string;
  origin: string;
  lapsesAt: Date;
  cause?: TransitionCause | null;
}

/** The Wait one wake makes. Pure. */
export function sessionWakeWaitInput(
  w: SessionWake,
  now: Date
): CreateWaitInput {
  return {
    userId: w.userId,
    // A session's space column is text: only a uuid is a Wait's space.
    workspaceId: w.workspaceId && isUuid(w.workspaceId) ? w.workspaceId : null,
    subjectType: "focus_session",
    subjectId: w.sessionId,
    subjectPart: w.part,
    until: w.until,
    then: {
      kind: "wake_session",
      params: { idempotencyKey: w.idempotencyKey, reason: w.reason },
    },
    lapsesAt: w.lapsesAt,
    onLapse: null,
    since: now,
    cause: w.cause ?? null,
    origin: w.origin,
  };
}

/**
 * Bind one wake (idempotent: the one already waiting stands, `exists`). A
 * refused bind is logged and answers null; what owed it stands.
 */
async function bindSessionWake(
  executor: WaitsExecutor,
  w: SessionWake,
  now: Date
): Promise<CreateWaitResult | null> {
  const r = await createWait(executor, sessionWakeWaitInput(w, now), now);
  if (r.status !== "invalid") return r;
  logger.error(
    {
      sessionId: w.sessionId,
      origin: w.origin,
      message: r.message,
      event: "session_wake_wait_invalid",
    },
    "wake: its Wait could not be stored — the session's agent will not be woken for this"
  );
  return null;
}

/** A session as the producers read it: its owner, space and status. */
async function sessionOf(
  executor: WaitsExecutor,
  sessionId: string
): Promise<{
  userId: string;
  workspaceId: string | null;
  status: string;
} | null> {
  if (!isUuid(sessionId)) return null;
  const [row] = await (executor as typeof db)
    .select({
      userId: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
      status: focusSessions.status,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return row ?? null;
}

// ── 1. A blocker delivered ─────────────────────────────────────────────────

/**
 * A `blocked_by` link was just released by its Wait (its blocker delivered,
 * or its PR merged): wake the dependent's holder, in the release's
 * transaction (a SAVEPOINT: a refused bind leaves the release standing).
 * Only a SESSION dependent that is ACTIVE (see the header).
 */
export async function bindBlockerReleasedWake(
  tx: WaitsExecutor,
  link: { id: string; fromType: string; fromId: string; toType: string },
  p: { reason: string; cause?: TransitionCause | null; now: Date }
): Promise<"bound" | "skipped"> {
  if (link.fromType !== "session") return "skipped";
  const dependent = await sessionOf(tx, link.fromId);
  if (dependent?.status !== "active") return "skipped";
  try {
    const r = await bindSessionWake(
      tx,
      {
        sessionId: link.fromId,
        userId: dependent.userId,
        workspaceId: dependent.workspaceId,
        part: `blocked_by:${link.id}`,
        until: { date: p.now.toISOString() },
        idempotencyKey: `blocker-released:${link.id}`,
        reason: `What this session was blocked by is done (${p.reason}): its ${link.toType} blocker released it.`,
        origin: BLOCKER_WAKE_WAIT_ORIGIN,
        lapsesAt: new Date(p.now.getTime() + WAKE_NEWS_LAPSE_MS),
        cause: p.cause ?? null,
      },
      p.now
    );
    return r ? "bound" : "skipped";
  } catch (err) {
    logger.error(
      { err, linkId: link.id, event: "blocker_wake_bind_failed" },
      "blocked_by: the dependent's wake could not be stored — the link is released all the same"
    );
    return "skipped";
  }
}

// ── 2 and 3. A run ended, a lane closed ────────────────────────────────────

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** When the fact happened (its own time, else now): the news Wait's instant. */
function happenedAt(v: unknown, now: Date): Date {
  const at = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isNaN(at) || at > now.getTime() ? now : new Date(at);
}

/** Wake the lead of `childId` (its `spawned_from` parent) for one piece of news. */
async function bindLaneWake(
  childId: string,
  child: { userId: string },
  news: {
    factId: string;
    at: Date;
    reason: string;
    cause: TransitionCause | null;
  },
  now: Date
): Promise<void> {
  const parentId = await getParentSessionId(childId);
  if (!parentId) return;
  const parent = await sessionOf(db, parentId);
  // The producers of `spawned_from` floor it on the child's owner; this
  // floors it again, so another person's session is never woken here.
  if (!parent || parent.userId !== child.userId) return;
  if (parent.status !== "active") return;
  await bindSessionWake(
    db,
    {
      sessionId: parentId,
      userId: parent.userId,
      workspaceId: parent.workspaceId,
      part: `lane:${childId}`,
      until: { date: news.at.toISOString() },
      idempotencyKey: `lane-news:${parentId}:${childId}:${news.factId}`,
      reason: news.reason,
      origin: LANE_WAKE_WAIT_ORIGIN,
      lapsesAt: new Date(now.getTime() + WAKE_NEWS_LAPSE_MS),
      cause: news.cause,
    },
    now
  );
}

/** The owed slots of a session, by the name a wait on its answer gives them. */
async function owedSlotNames(sessionId: string): Promise<string[]> {
  const [row] = await db
    .select({ expectedOutputs: focusSessions.expectedOutputs })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  const outputs = Array.isArray(row?.expectedOutputs)
    ? (row.expectedOutputs as Array<Record<string, unknown>>)
    : [];
  const names: string[] = [];
  for (const slot of outputs) {
    if (!isOwedByYouIn(slot as Parameters<typeof isOwedByYouIn>[0], outputs)) {
      continue;
    }
    // The label is the name the answer doors use (`expectedLabel`); the
    // wait's rule matches the key or the label (`holdWaitSlotMatches`).
    const name = text(slot.label) ?? text(slot.key);
    if (name) names.push(name);
  }
  return names;
}

/** A run ended blocked with its person owing an answer: wake it on the answer. */
async function bindAnswerWakes(
  sessionId: string,
  session: { userId: string; workspaceId: string | null },
  runEnd: { factId: string; cause: TransitionCause | null },
  now: Date
): Promise<void> {
  for (const slot of await owedSlotNames(sessionId)) {
    await bindSessionWake(
      db,
      {
        sessionId,
        userId: session.userId,
        workspaceId: session.workspaceId,
        part: `answer:${slot.toLowerCase()}`,
        until: { moves: holdWaitMovesRef({ kind: "answer", sessionId, slot }) },
        idempotencyKey: `answer-wake:${sessionId}:${slot.toLowerCase()}:${runEnd.factId}`,
        reason: `The person answered "${slot}", the question this session's last run stopped on: read the answer and go on.`,
        origin: ANSWER_WAKE_WAIT_ORIGIN,
        lapsesAt: new Date(now.getTime() + ANSWER_WAKE_LAPSE_MS),
        cause: runEnd.cause,
      },
      now
    );
  }
}

/**
 * The reactor's work on one fact. A transient fault THROWS: the owed
 * delivery tries this reactor again, and every bind is idempotent.
 */
export async function bindSessionNewsWakes(
  payload: ReactorPayload,
  now: Date = new Date()
): Promise<void> {
  const sessionId = payload.subjectId;
  const factId = payload.eventId ?? null;
  if (!factId) return;
  const d = payload.data ?? {};
  const session = await sessionOf(db, sessionId);
  if (!session) return;
  const cause = payload.cause ?? null;

  if (payload.action === FOCUS_SESSION_CLOSE_ACTION) {
    const status = text(d.status) ?? "closed";
    await bindLaneWake(
      sessionId,
      session,
      {
        factId,
        at: now,
        reason: `A session started from this one ended (${status}): ${text(d.summary) ?? "read its outcome and take the next step"}.`,
        cause,
      },
      now
    );
    return;
  }

  const verdict = text(d.verdict);
  if (!verdict) return;
  if (verdict === "blocked" && d.personAskOpen === true) {
    if (session.status === "active") {
      await bindAnswerWakes(sessionId, session, { factId, cause }, now);
    }
  }
  if (LANE_NEWS_VERDICTS.has(verdict)) {
    await bindLaneWake(
      sessionId,
      session,
      {
        factId,
        at: happenedAt(d.endedAt, now),
        reason: `A run of a session started from this one ended ${verdict}${text(d.reason) ? `: ${text(d.reason)}` : ""}.`,
        cause,
      },
      now
    );
  }
}

export const sessionWakeReactor: Reactor = {
  id: "session-wake-waits",
  match: (payload) =>
    payload.subjectType === FOCUS_SESSION_SUBJECT_TYPE &&
    (payload.action === FOCUS_SESSION_RUN_END_ACTION ||
      payload.action === FOCUS_SESSION_CLOSE_ACTION),
  async handler(payload) {
    await bindSessionNewsWakes(payload);
  },
};

let registered = false;

/** Register the reactor, in every process role (apps/api's side-effect-reactors starter). */
export function registerSessionWakeReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(sessionWakeReactor);
}

// ── The answer door's half ─────────────────────────────────────────────────

/**
 * THE ANSWER DOOR TAKES ITS WAKE (D4a): before the door wakes the agent
 * inline, the slot's answer wake Waits are taken, so the answer wakes it
 * once:
 *  - `taken`: none was waking (each waiting one is claimed, then cancelled
 *    `answer_woke`): the door wakes the agent itself;
 *  - `waking`: one is being run by its evaluator (its claim holds), or fired
 *    since the answer: that Wait wakes the agent, the door does not.
 * A failed read or write THROWS: the caller decides (the door logs and its
 * answer stands).
 */
export async function takeAnswerWakes(
  sessionId: string,
  slotName: string,
  answeredAt: Date,
  now: Date = new Date()
): Promise<"taken" | "waking"> {
  const rows = await db
    .select({
      id: waits.id,
      state: waits.state,
      untilRef: waits.untilRef,
      updatedAt: waits.updatedAt,
    })
    .from(waits)
    .where(
      and(
        eq(waits.subjectType, "focus_session"),
        eq(waits.subjectId, sessionId),
        eq(waits.origin, ANSWER_WAKE_WAIT_ORIGIN)
      )
    );
  const mine = rows.filter((r) => {
    const target = parseWaitUntil({ moves: r.untilRef });
    return (
      target?.kind === "wait" &&
      target.ref.kind === "answer" &&
      holdWaitSlotMatches({ key: target.ref.slot }, slotName)
    );
  });
  if (
    mine.some(
      (r) =>
        r.state === "fired" && r.updatedAt.getTime() >= answeredAt.getTime()
    )
  ) {
    return "waking";
  }
  let waking = false;
  for (const r of mine.filter((r) => r.state === "waiting")) {
    const claim = await claimWait(
      db,
      {
        id: r.id,
        until: new Date(now.getTime() + ANSWER_TAKE_LEASE_S * 1000),
      },
      now
    );
    if (claim.status === "leased") {
      waking = true;
      continue;
    }
    if (claim.status !== "claimed") continue;
    await cancelWait(db, { id: r.id, outcomeCode: "answer_woke" }, now);
  }
  return waking ? "waking" : "taken";
}
