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
 *     A blocker spawned FROM its dependent (a detour) is skipped: its end is
 *     the lead's lane news (2), one wake, not two.
 *  2. A LANE'S NEWS TO ITS LEAD. A child session's run ending `blocked` or
 *     `failed` (the owed fact `focus_session.run_ended`), or the child
 *     closing (any end: closed, cancelled, failed), wakes the holder of the
 *     session it was spawned from (`spawned_from`), when that one is ACTIVE.
 *     A run ending `done` while the child stays open does not: that is
 *     progress, which the lead reads when the lane ends. A lane that ENDS is
 *     always news, delivered or not: the lead's next move (take the next lane,
 *     integrate, re-plan) waits on exactly that. A paused lead is not woken
 *     here: its pause says what it waits on (a step's child run pauses its
 *     parent and settles it through its own Wait). A lane closed by the
 *     agent that holds the lead's run (the lead closing its own lane) is no
 *     news to it, unless that agent also held the lane's run (one agent
 *     working both: the close may be the lane's own, so it wakes).
 *     THE GOAL'S LEAD hears the same news: the session in charge of the
 *     child's goal (`conversationHolder`), when it is not already the parent.
 *  3. THE ANSWER TO A BLOCKED RUN (D4a, the backend half). A run ending
 *     `blocked` while the session owes its person an ask (`personAskOpen`)
 *     binds one Wait per owed slot: `until answer:<session>/<slot>`, so the
 *     person's answer restarts the agent even though its run has ended. The
 *     answer door keeps its inline wake when it has someone to reach at once:
 *     it CLAIMS the slot's waiting Wait first ({@link takeAnswerWakes}), wakes,
 *     and cancels the Wait only once its wake went out ({@link endAnswerWakes});
 *     a failed wake leaves the claim to run out, and the Wait wakes the agent.
 *     A room reply whose send already starts a turn, and a relayed answer
 *     (the relaying agent has it), take the Wait without a wake. An answer
 *     includes the owner's "I did this" on an act ask (`answerWaitMet`). A
 *     question that ended without an answer (retired, withdrawn) wakes
 *     nobody: the effect ends such a Wait `no_answer`. A Wait bound after its
 *     answer already landed is judged at once, never left to the safety net.
 *     The binding runs on the queued rules job, so the answer can land before
 *     it: a door that carried it to the agent records that
 *     (`recordAnswerReached`); an answer no door carried still gets its Wait,
 *     which fires at once.
 *
 * WHAT A NEWS WAIT WAITS ON. The news already happened when the Wait is made,
 * and the one `until` grammar names no link and no run end (a link is never a
 * hold's subject, `subject-lifecycles.test.ts`): a news Wait waits on the
 * moment the news happened (`until { date }`, an instant), met at once and
 * JUDGED WHEN IT IS BOUND (push plan step 7: {@link judgeWaitNow} sends its
 * birth check once the bind has committed); the one sweeper is only the net
 * under a lost send, so it stays durable. An answer Wait waits on the answer itself.
 *
 * ONCE. Each Wait carries the key its wake runs under: per (dependent, link)
 * for a blocker, per (lead, lane, fact) for a lane's news, per (session,
 * slot, run end) for an answer. A fact delivered twice makes no second Wait
 * while the first waits (the waiting-row unique index), and a fact delivered
 * again after its Wait fired makes no Wait at all: the bind finds the fired
 * Wait under that key and answers `exists` with it. So each fired
 * `wake_session` Wait is one wake, which its readers count as such
 * (`firedSessionWakeWhere`: signalAt, the feed's `session_woken`).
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
  drizzleSql,
  eq,
  eventOutbox,
  focusSessions,
  getParentSessionId,
  waits,
  waitRecordOf,
  type CreateWaitInput,
  type CreateWaitResult,
  type WaitsExecutor,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  holdWaitMovesRef,
  holdWaitSlotMatches,
  type TransitionCause,
} from "@synap-core/types/lifecycle";
import { isUuid } from "@synap-core/types/property-render";
import { DAY_MS } from "@synap-core/types/time";
import { isOwedByYouIn, RUN_VERDICTS } from "@synap-core/types/units";
import { parseWaitUntil, type WaitUntilInput } from "@synap-core/types/waits";
import { FOCUS_SESSION_CLOSE_ACTION } from "./close-event.js";
import { FOCUS_SESSION_RUN_ENDED_EVENT_TYPE } from "./lifecycle-events.js";
import { ANSWER_REACHED_META_KEY } from "./session-metadata.js";
import { judgeWaitNow } from "@synap/jobs/workers/waits-wake.js";
import { newestRunOf } from "../runs/newest-run.js";
import { runWorkerOf } from "../runs/run-holder.js";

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
 * How long the answer door's claim of a waiting answer Wait holds: longer
 * than the door's own wake (an IS turn queued, or a binding's send).
 */
const ANSWER_TAKE_LEASE_S = 120;

/**
 * The run verdicts a lead is woken for: every verdict (`RUN_VERDICTS`) but
 * `done`, which is progress while the lane stays open.
 */
const LANE_NEWS_VERDICTS: ReadonlySet<string> = new Set(
  RUN_VERDICTS.filter((v) => v !== "done")
);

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
 * Bind one wake (idempotent: the one already waiting stands, `exists`; so
 * does one that already FIRED under the same key: the wake happened, and a
 * second Wait would fire again waking nobody). A refused bind is logged and
 * answers null; what owed it stands.
 */
async function bindSessionWake(
  executor: WaitsExecutor,
  w: SessionWake,
  now: Date
): Promise<CreateWaitResult | null> {
  // The session's own Waits (the subject index), then the key.
  const [fired] = await (executor as typeof db)
    .select()
    .from(waits)
    .where(
      and(
        eq(waits.subjectType, "focus_session"),
        eq(waits.subjectId, w.sessionId),
        eq(waits.state, "fired"),
        drizzleSql`${waits.then}->>'kind' = 'wake_session'`,
        drizzleSql`${waits.then}->'params'->>'idempotencyKey' = ${w.idempotencyKey}`
      )
    )
    .limit(1);
  if (fired) return { status: "exists", wait: waitRecordOf(fired) };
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
  closedAt: Date | null;
  trackId: string | null;
} | null> {
  if (!isUuid(sessionId)) return null;
  const [row] = await (executor as typeof db)
    .select({
      userId: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
      status: focusSessions.status,
      closedAt: focusSessions.closedAt,
      trackId: focusSessions.trackId,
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
 * Only a SESSION dependent that is ACTIVE, and not for a blocker spawned from
 * it (a detour: the lane news wakes it, see the header).
 */
export async function bindBlockerReleasedWake(
  tx: WaitsExecutor,
  link: {
    id: string;
    fromType: string;
    fromId: string;
    toType: string;
    toId: string;
  },
  p: {
    reason: string;
    cause?: TransitionCause | null;
    now: Date;
    /**
     * Filled with the id of the Wait this bind made: the caller judges it
     * once its transaction has committed (`judgeWaitNow`), a Wait not yet
     * committed being invisible to the job.
     */
    bound?: string[];
  }
): Promise<"bound" | "skipped"> {
  if (link.fromType !== "session") return "skipped";
  const dependent = await sessionOf(tx, link.fromId);
  if (dependent?.status !== "active") return "skipped";
  if (
    link.toType === "session" &&
    (await getParentSessionId(link.toId, tx as typeof db)) === link.fromId
  ) {
    return "skipped";
  }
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
    if (r?.status === "created") p.bound?.push(r.wait.id);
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
  const at =
    v instanceof Date
      ? v.getTime()
      : typeof v === "string"
        ? Date.parse(v)
        : NaN;
  return Number.isNaN(at) || at > now.getTime() ? now : new Date(at);
}

/** The agent that holds a session's run (`live`: a live one only), or null. */
async function runAgentOf(
  sessionId: string,
  live: boolean
): Promise<string | null> {
  const run = await newestRunOf(sessionId, { live });
  const worker = run ? runWorkerOf(run) : null;
  return worker?.kind === "agent" ? worker.agentUserId : null;
}

/**
 * Did the lead close its own lane? The closing agent holds the lead's live
 * run and did not hold the lane's (one agent working both: it may be the
 * lane's own close, so it is news).
 */
async function leadClosedItsLane(
  leadId: string,
  laneId: string,
  closer: string | null
): Promise<boolean> {
  if (!closer || (await runAgentOf(leadId, true)) !== closer) return false;
  return (await runAgentOf(laneId, false)) !== closer;
}

/** The session in charge of the goal `childId` is filed in, itself excepted. */
async function goalLeadOf(
  childId: string,
  trackId: string | null
): Promise<string | null> {
  if (!trackId) return null;
  const [{ conversationHolder }, { findObjectChannel }] = await Promise.all([
    import("./object-hold.js"),
    import("../comments/object-channel.js"),
  ]);
  const room = await findObjectChannel({ type: "track", id: trackId });
  const holder = room ? await conversationHolder(db, room.id) : null;
  return holder && holder.sessionId !== childId ? holder.sessionId : null;
}

/**
 * Wake the leads of `childId` for one piece of news: its `spawned_from`
 * parent, and the session in charge of its goal. One that is both is woken
 * once. Answers how many Waits it made.
 */
async function bindLaneWakes(
  childId: string,
  child: { userId: string; trackId: string | null },
  news: Omit<LaneNews, "reason"> & { reason: (from: string) => string },
  now: Date
): Promise<number> {
  const parentId = await getParentSessionId(childId);
  const goalLeadId = await goalLeadOf(childId, child.trackId);
  let made = 0;
  const wake = async (leadId: string, from: string) => {
    const reason = news.reason(from);
    if (await bindLaneWake(leadId, childId, child, { ...news, reason }, now)) {
      made++;
    }
  };
  if (parentId) await wake(parentId, "started from this one");
  if (goalLeadId && goalLeadId !== parentId) {
    await wake(goalLeadId, "under the goal you are in charge of");
  }
  return made;
}

interface LaneNews {
  factId: string;
  at: Date;
  reason: string;
  cause: TransitionCause | null;
  /** A close: the agent that closed the lane, when an agent did. */
  closer?: string | null;
}

/** Wake ONE lead of `childId` for one piece of news. */
async function bindLaneWake(
  parentId: string,
  childId: string,
  child: { userId: string },
  news: LaneNews,
  now: Date
): Promise<boolean> {
  const parent = await sessionOf(db, parentId);
  // The producers of `spawned_from` floor it on the child's owner; this
  // floors it again, so another person's session is never woken here. A goal's
  // lead may be another person's: their sessions are not each other's news.
  if (!parent || parent.userId !== child.userId) return false;
  if (parent.status !== "active") return false;
  if (
    news.closer !== undefined &&
    (await leadClosedItsLane(parentId, childId, news.closer))
  ) {
    return false;
  }
  const bound = await bindSessionWake(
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
  // Committed (the bind ran on `db`): judged now, not at the sweeper.
  if (bound?.status !== "created") return false;
  await judgeWaitNow(bound.wait.id);
  return true;
}

/**
 * Record that the slot's agent has this answer: the answer door woke it (or a
 * turn, a relay or a refused run stands in for that wake). Read by
 * {@link runEndAskNames}. Written only for a session that owes a run's end
 * (its fact, owed with the end itself): with none, no job can be pending, and
 * a later run's end is newer than this answer. Best-effort: unrecorded, the
 * agent is at worst woken once more.
 */
export async function recordAnswerReached(
  sessionId: string,
  slotName: string,
  answeredAt: Date
): Promise<void> {
  const patch = JSON.stringify({
    [slotName.trim().toLowerCase()]: answeredAt.toISOString(),
  });
  try {
    await db
      .update(focusSessions)
      .set({
        metadata: drizzleSql`coalesce(${focusSessions.metadata}, '{}'::jsonb) || jsonb_build_object(${ANSWER_REACHED_META_KEY}::text, coalesce(${focusSessions.metadata} -> ${ANSWER_REACHED_META_KEY}::text, '{}'::jsonb) || ${patch}::jsonb)`,
      })
      .where(
        and(
          eq(focusSessions.id, sessionId),
          drizzleSql`EXISTS (SELECT 1 FROM ${eventOutbox} WHERE ${eventOutbox.subjectKey} = ${`focus_session:${sessionId}`} AND ${eventOutbox.type} = ${FOCUS_SESSION_RUN_ENDED_EVENT_TYPE})`
        )
      );
    // empty-ok: the answer and its wake stand; a second wake is the worst case
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "answer: recording that the agent has it failed — it may be woken once more"
    );
  }
}

/** When the owner answered this slot (or said "I did this"), if they did. */
function answeredAtOf(
  slot: Record<string, unknown>,
  ownerId: string
): number | null {
  const answer = slot.answer as Record<string, unknown> | null | undefined;
  const times = [
    answer?.answeredBy === ownerId ? answer.answeredAt : null,
    slot.attestedBy === ownerId ? slot.attestedAt : null,
  ]
    .map((v) => (typeof v === "string" ? Date.parse(v) : NaN))
    .filter((v) => !Number.isNaN(v));
  return times.length > 0 ? Math.max(...times) : null;
}

/**
 * The asks a run that ended blocked must be woken on, by the name a wait on
 * their answer gives them: the slots still owed, AND the ones the person
 * answered since the run ended that no door has carried to the agent. This
 * runs on a queued job, so an answer can land first, at a door that found no
 * Wait to take and nobody to reach: its Wait is bound all the same, judged at
 * birth, and fires at once.
 */
async function runEndAskNames(
  sessionId: string,
  ownerId: string,
  endedAt: Date | null
): Promise<string[]> {
  const [row] = await db
    .select({
      expectedOutputs: focusSessions.expectedOutputs,
      metadata: focusSessions.metadata,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  const outputs = Array.isArray(row?.expectedOutputs)
    ? (row.expectedOutputs as Array<Record<string, unknown>>)
    : [];
  const reached = Object.entries(
    ((row?.metadata as Record<string, unknown> | null)?.[
      ANSWER_REACHED_META_KEY
    ] ?? {}) as Record<string, string>
  );
  const names: string[] = [];
  for (const slot of outputs) {
    // The label is the name the answer doors use (`expectedLabel`); the
    // wait's rule matches the key or the label (`holdWaitSlotMatches`).
    const name = text(slot.label) ?? text(slot.key);
    if (!name) continue;
    if (isOwedByYouIn(slot as Parameters<typeof isOwedByYouIn>[0], outputs)) {
      names.push(name);
      continue;
    }
    const answered = answeredAtOf(slot, ownerId);
    if (!endedAt || answered === null || answered < endedAt.getTime()) continue;
    const has = reached.some(
      ([at, when]) =>
        holdWaitSlotMatches(slot, at) && Date.parse(when) >= answered
    );
    if (!has) names.push(name);
  }
  return names;
}

/**
 * Bind the Wait that wakes a blocked run's agent on its person's answer to
 * one slot. Made, it is judged ONCE at once (the evaluator's own read and
 * rule, `untilMetNow`): an answer that landed after the slot was read owed
 * fires it now (its wake runs under its key, so the answer door's own wake
 * is not repeated), never only at the 5-minute safety net.
 */
export async function bindAnswerWake(
  sessionId: string,
  session: { userId: string; workspaceId: string | null },
  slot: string,
  runEnd: { factId: string; cause: TransitionCause | null },
  now: Date = new Date()
): Promise<CreateWaitResult | null> {
  const r = await bindSessionWake(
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
  if (r?.status !== "created") return r;
  const { evaluateWait, untilMetNow } =
    await import("@synap/jobs/workers/waits.js");
  const met = await untilMetNow({
    userId: r.wait.userId,
    untilRef: r.wait.untilRef,
    untilTo: r.wait.untilTo,
    since: r.wait.since,
  });
  if (met) {
    await evaluateWait({ waitId: r.wait.id, eventId: null, why: "birth" });
  }
  return r;
}

/** One piece of a session's news, as a durable fact carries it. */
export interface SessionNewsFact {
  /** The session the news is about. */
  subjectId: string;
  /** `closed` or `run_ended`. */
  action: string;
  /** The fact's id: a redelivery names the same one. */
  eventId?: string | null;
  data?: Record<string, unknown>;
  cause?: TransitionCause | null;
  /** The agent the fact recorded (who closed, who ran). */
  agentUserId?: string | null;
}

/**
 * Bind the wakes one fact owes (the `builtin:session-news-wakes-who-waits`
 * rule, `services/reactions/wake-session-news-effect.ts`); answers how many
 * Waits it made. A transient fault THROWS: the reactions job is retried, and
 * every bind is idempotent.
 */
export async function bindSessionNewsWakes(
  fact: SessionNewsFact,
  now: Date = new Date()
): Promise<number> {
  const sessionId = fact.subjectId;
  const factId = fact.eventId ?? null;
  if (!factId) return 0;
  const d = fact.data ?? {};
  const session = await sessionOf(db, sessionId);
  if (!session) return 0;
  const cause = fact.cause ?? null;
  let made = 0;

  if (fact.action === FOCUS_SESSION_CLOSE_ACTION) {
    const status = text(d.status) ?? "closed";
    return bindLaneWakes(
      sessionId,
      session,
      {
        factId,
        // The close's own time: the same fact delivered again names the
        // same instant, so it makes no second waiting Wait.
        at: happenedAt(session.closedAt, now),
        reason: (from) =>
          `A session ${from} ended (${status}): ${text(d.summary) ?? "read its outcome and take the next step"}.`,
        cause,
        closer: fact.agentUserId ?? null,
      },
      now
    );
  }

  const verdict = text(d.verdict);
  if (!verdict) return 0;
  if (
    verdict === "blocked" &&
    d.personAskOpen === true &&
    session.status === "active"
  ) {
    const endedAt = text(d.endedAt);
    for (const slot of await runEndAskNames(
      sessionId,
      session.userId,
      endedAt ? new Date(endedAt) : null
    )) {
      const r = await bindAnswerWake(
        sessionId,
        session,
        slot,
        { factId, cause },
        now
      );
      if (r?.status === "created") made++;
    }
  }
  if (LANE_NEWS_VERDICTS.has(verdict)) {
    made += await bindLaneWakes(
      sessionId,
      session,
      {
        factId,
        at: happenedAt(d.endedAt, now),
        reason: (from) =>
          `A run of a session ${from} ended ${verdict}${text(d.reason) ? `: ${text(d.reason)}` : ""}.`,
        cause,
      },
      now
    );
  }
  return made;
}

// ── The answer door's half ─────────────────────────────────────────────────

/** What the answer door took of a slot's answer wake Waits. */
export interface AnswerWakeTake {
  /**
   * A Wait wakes the agent for this answer (being run under its claim, or
   * fired since the answer): the door does not.
   */
  waking: boolean;
  /** The waiting Waits the door claimed: end them once its wake went out. */
  claimed: string[];
}

/**
 * THE ANSWER DOOR TAKES ITS WAKE (D4a): before the door wakes the agent
 * inline, it CLAIMS the slot's waiting answer wake Waits (held
 * {@link ANSWER_TAKE_LEASE_S}), so their evaluator cannot run them meanwhile.
 * Once its wake went out it ends them ({@link endAnswerWakes}); a wake that
 * failed leaves the claims to run out, and the Wait wakes the agent then.
 * `waking`: one is being run by its evaluator (its claim holds, or it fired
 * between the read and the claim), or fired since the answer. A failed read
 * or write THROWS: the caller decides.
 */
export async function takeAnswerWakes(
  sessionId: string,
  slotName: string,
  answeredAt: Date,
  now: Date = new Date()
): Promise<AnswerWakeTake> {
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
  let waking = mine.some(
    (r) => r.state === "fired" && r.updatedAt.getTime() >= answeredAt.getTime()
  );
  const claimed: string[] = [];
  for (const r of mine.filter((r) => r.state === "waiting")) {
    const claim = await claimWait(
      db,
      {
        id: r.id,
        until: new Date(now.getTime() + ANSWER_TAKE_LEASE_S * 1000),
      },
      now
    );
    if (claim.status === "claimed") claimed.push(r.id);
    else if (
      claim.status === "leased" ||
      (claim.status === "conflict" && claim.state === "fired")
    ) {
      waking = true;
    }
  }
  return { waking, claimed };
}

/** End the answer wake Waits the door claimed: the agent has the answer. */
export async function endAnswerWakes(
  claimed: readonly string[],
  outcomeCode:
    "answer_woke" | "answer_turn" | "answer_relayed" | "answer_run_refused",
  now: Date = new Date()
): Promise<void> {
  for (const id of claimed) {
    await cancelWait(db, { id, outcomeCode }, now);
  }
}
