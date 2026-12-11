/**
 * THE WAITS EVALUATOR (Waits plan W2): a Wait fires on R2's dispatcher.
 *
 *   1. A recorded fact's KEYS (today: every transition off the outbox, a dev
 *      fact the observation door records, an answer, the pod's AI coming
 *      back) are sent here as one fan-out job ({@link waitsReactor},
 *      `wakeWaits`).
 *   2. The fan-out looks the waiting Waits up by their `until_ref` (the
 *      partial index `idx_waits_until_ref`) and sends ONE job per Wait
 *      (`singletonKey wait:<waitId>:<eventId>` with `singletonSeconds`, see
 *      {@link WAIT_FACT_DEDUP_SECONDS}: a fact delivered twice within the
 *      window is one job; the handler is idempotent beyond it).
 *   3. The job reads the Wait, judges it against the subject's CURRENT hold
 *      (a pause that ended or a hold replaced ends it `superseded` /
 *      `cancelled`, `holdStillWaits`), reads the one fact its `until` names
 *      and asks THE evaluator (`waitMet`, `@synap-core/types/waits`): the
 *      rules hold-resume calls too.
 *   4. R2's guard: the chain depth (`chainAllowsNextLink`, the cap both
 *      engines share). The fire's cause is `by: "wait"`, one link deeper than
 *      the fact that met it.
 *   5. The effect through its existing door, IN ONE TRANSACTION with the
 *      Wait's `waiting → fired` compare-and-set: `resume` is the held thing's
 *      own status door (`resumeHeldThing`, shared with hold-resume). When the
 *      effect's compare-and-set loses (someone moved it first) the Wait ends
 *      `superseded`; when the Wait already ended, the move is rolled back.
 *
 * THE BIRTH CHECK. A pause that records a Wait (its transition carries
 * `hold.waitId`) sends that Wait one job at once: it is judged against the
 * facts ALREADY recorded, read with W1's look-back rules (a state ref is met
 * by what stands now, an edge ref only by a fact after `since`), so a fact
 * that came before the wait (a PR merged before the pause, an answer given
 * before it) fires it now, not at the next sweep.
 *
 * THE MINUTE TICK (`WAITS_TICK_CRON`, the existing cron scheduler): Waits
 * whose `until_at` came, Waits whose `lapses_at` came (lapsed, unless met),
 * and every 10 minutes a safety net that evaluates every waiting Wait (a lost
 * wake, a fact recorded while the queue was down).
 *
 * THE DUAL-RUN (one release): hold-resume keeps evaluating holds as before,
 * and the Waits act too. A resume is a compare-and-set from the paused
 * status, so the second one finds the thing moved and does nothing: a Wait
 * that loses to hold-resume ends `superseded` (`left_pause`). A CHECK GATE's
 * Wait (`regrade_gate`) does not act during the dual-run: a re-grade runs the
 * AI judge, which a second run would repeat (not harmless like a resume); it
 * stays hold-resume's until the next PR turns hold-resume's evaluation off.
 *
 * Known limits, said: a goal's resume emits its own receipt when its door's
 * transaction ends, which inside a fire is before the outer commit (a rolled
 * back fire, a lapse racing it, would leave that receipt). A Wait skipped
 * for chain depth ends `superseded` (`chain_depth`), terminal: a path
 * that carries no cause (the birth check, the safety net) reads the chain off
 * the move that met it, so no path restarts a capped chain from 0.
 */
import { randomUUID } from "node:crypto";
import {
  and,
  backfillHoldWaits,
  currentHoldOf,
  db,
  drizzleSql,
  eq,
  fireWait,
  focusSessions,
  HOLD_WAIT_ORIGIN,
  holdStillWaits,
  asc,
  gt,
  inArray,
  lockHeldSubject,
  type SQL,
  lapseWait,
  lifecycleTransitionOutbox,
  listSubjectMoves,
  lte,
  proposals,
  readPodAiAvailability,
  supersedeWait,
  cancelWait,
  waitRecordOf,
  waits,
} from "@synap/database";
import { getBoss, registerReactor, type Reactor } from "@synap/events";
import { createLogger } from "@synap-core/core";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import { isUuid } from "@synap-core/types/property-render";
import {
  parseWaitUntil,
  waitMet,
  type WaitFacts,
  type WaitMet,
  type WaitRecord,
} from "@synap-core/types/waits";
import type { HoldEnded } from "@synap-core/types";
import { chainAllowsNextLink, nextLinkDepth } from "../utils/reactions.js";
import { readFactRows, resumeHeldThing } from "./hold-resume.js";
import {
  WAIT_FACT_DEDUP_SECONDS,
  WAITS_QUEUE,
  type WaitFactKeys,
  type WaitsJobData,
} from "./waits-wake.js";

export { WAITS_QUEUE, type WaitsJobData } from "./waits-wake.js";

const logger = createLogger({ module: "waits" });

/** Every minute: a `date:` Wait fires within a minute of its time (holds: 10). */
export const WAITS_TICK_CRON = "* * * * *";

/** The safety net runs on the tick whose minute is this, modulo 10. */
export const WAITS_SWEEP_MINUTE = 7;

/** Rows read per page (keyset on `id`). */
const PAGE = 500;
/** What one tick sends per kind (due, lapsing, swept); the rest is the next tick's. */
const TICK_CAP = 2000;
/** What one fact's fan-out sends at most (logged when reached). */
const FANOUT_CAP = 20_000;

/**
 * DEDUP OF THE SENDS (pg-boss 10.4.2, read in its installed `src/plans.js`):
 * on a STANDARD-policy queue, as `waits` is, a bare `singletonKey` is unique
 * under no index (`job_i1`..`job_i3` are the short, singleton and stately
 * policies only), so it dedups nothing. With `singletonSeconds` the job
 * carries `singleton_on` (its time slot) and `job_i4` makes (name, slot, key)
 * unique in every state but cancelled: one job per key per window, which is
 * what each send below wants. The window is bounded by pg-boss's archive
 * interval (7 days here, `boss.ts`). The handler is idempotent anyway (an
 * ended Wait is left as it is), so a send across two windows costs one read.
 */
export { WAIT_FACT_DEDUP_SECONDS };
/** The tick's sends: one per Wait per 10 minutes (a Wait left waiting is re-sent then). */
export const WAIT_TICK_DEDUP_SECONDS = 600;

export type WaitOutcome =
  | "fired"
  | "waiting"
  | "lapsed"
  | "superseded"
  | "cancelled"
  | "ended"
  | "not_found"
  | "chain_depth"
  | "left_to_hold_resume"
  | "effect_unavailable";

/**
 * The ids of the waiting Waits matching `where`, ordered by id, read page by
 * page (keyset), from after `cursor`, up to `cap`. `next` = where to go on
 * from (the cap was reached), or null (read to the end).
 */
async function waitingIds(
  where: SQL | undefined,
  cap: number,
  cursor: string | null = null
): Promise<{ ids: string[]; next: string | null }> {
  const ids: string[] = [];
  let after = cursor;
  while (ids.length < cap) {
    const rows = await db
      .select({ id: waits.id })
      .from(waits)
      .where(
        and(
          eq(waits.state, "waiting"),
          where,
          after ? gt(waits.id, after) : undefined
        )
      )
      .orderBy(asc(waits.id))
      .limit(Math.min(PAGE, cap - ids.length));
    ids.push(...rows.map((r) => r.id));
    if (rows.length < PAGE || ids.length >= cap) {
      const full = rows.length > 0 && ids.length >= cap;
      return { ids, next: full ? ids[ids.length - 1]! : null };
    }
    after = rows[rows.length - 1]!.id;
  }
  return { ids, next: ids.length ? ids[ids.length - 1]! : null };
}

// ── Fan-out: a fact's keys → one job per waiting Wait ─────────────────────

/** The waiting Waits on these keys (the until-ref index), every page. */
async function waitsOn(keys: WaitFactKeys): Promise<string[]> {
  const refs = [...new Set(keys.refs ?? [])];
  const answer = keys.answerSessionId?.toLowerCase();
  if (refs.length === 0 && !answer) return [];
  const byRef = refs.length > 0 ? inArray(waits.untilRef, refs) : undefined;
  // An `answer:<session>/<slot>` ref names one slot: an ended or answered
  // session wakes every Wait on any of its slots (a uuid holds no LIKE
  // wildcard).
  const byAnswer = answer
    ? drizzleSql`${waits.untilRef} LIKE ${`answer:${answer}/%`}`
    : undefined;
  const { ids, next } = await waitingIds(
    byRef && byAnswer
      ? drizzleSql`(${byRef} OR ${byAnswer})`
      : (byRef ?? byAnswer),
    FANOUT_CAP
  );
  if (next) {
    logger.warn(
      { keys, cap: FANOUT_CAP },
      "waits fan-out: reached its cap — the rest is the safety net's"
    );
  }
  return ids;
}

async function sendEach(
  ids: readonly string[],
  job: (id: string) => {
    data: Extract<WaitsJobData, { waitId: string }>;
    key: string;
    seconds: number;
  }
): Promise<void> {
  const boss = getBoss();
  for (const id of ids) {
    const { data, key, seconds } = job(id);
    await boss.send(WAITS_QUEUE, data, {
      singletonKey: key,
      singletonSeconds: seconds,
    });
  }
}

// ── The minute tick ───────────────────────────────────────────────────────

/**
 * Where each kind of the tick goes on from (keyset on `id`): a tick that
 * reached its cap leaves the rest to the next, which starts after the last id
 * sent, so a backlog larger than the cap is walked through, never the same
 * first rows forever. Per process (the tick's job runs on one worker); a
 * restart starts from the beginning again.
 */
const tickCursor: Record<"due" | "lapsing" | "swept", string | null> = {
  due: null,
  lapsing: null,
  swept: null,
};

async function tickKind(
  kind: keyof typeof tickCursor,
  where: SQL,
  why: "due" | "lapse" | "sweep"
): Promise<number> {
  const { ids, next } = await waitingIds(where, TICK_CAP, tickCursor[kind]);
  tickCursor[kind] = next;
  if (next) {
    logger.warn(
      { kind, cap: TICK_CAP, after: next },
      "waits tick: reached its cap — the next tick goes on after the last one sent"
    );
  }
  await sendEach(ids, (id) => ({
    data: { waitId: id, eventId: null, why },
    key: `wait:${id}:${why}`,
    seconds: WAIT_TICK_DEDUP_SECONDS,
  }));
  return ids.length;
}

async function tick(now: Date): Promise<{ sent: number }> {
  let sent = await tickKind("due", lte(waits.untilAt, now), "due");
  sent += await tickKind("lapsing", lte(waits.lapsesAt, now), "lapse");
  if (now.getUTCMinutes() % 10 === WAITS_SWEEP_MINUTE) {
    // The safety net: every waiting Wait on a fact (a date one is the tick's).
    sent += await tickKind(
      "swept",
      drizzleSql`${waits.untilAt} IS NULL`,
      "sweep"
    );
  }
  return { sent };
}

// ── One Wait ──────────────────────────────────────────────────────────────

/** What one Wait's `until` names, read for THE evaluator (`WaitFacts`). */
async function readWaitFacts(wait: WaitRecord, now: Date): Promise<WaitFacts> {
  const target = parseWaitUntil({
    moves: wait.untilRef,
    ...(wait.untilTo != null ? { to: wait.untilTo } : {}),
  });
  if (!target) {
    throw new Error(`wait ${wait.id}: "${wait.untilRef}" is not an until.`);
  }
  switch (target.kind) {
    case "date":
      return { now };
    case "fact": {
      if (target.ref.kind === "ai") {
        const { availability } = await readPodAiAvailability();
        return { now, ai: availability ?? null };
      }
      const [rows] = await readFactRows([
        {
          ref: target.ref,
          userId: wait.userId,
          since: wait.since.toISOString(),
          to: wait.untilTo,
        },
      ]);
      return { now, factRows: rows ?? [] };
    }
    case "subject": {
      const moves = await listSubjectMoves(db, [
        { subjectType: target.subjectType, subjectId: target.subjectId },
      ]);
      return {
        now,
        moves: moves.map((m) => ({
          to: m.to,
          category: m.category,
          recordedAt: m.recordedAt,
          transitionId: m.transitionId,
        })),
      };
    }
    case "wait": {
      if (target.ref.kind === "answer") {
        const [session] = await db
          .select({
            userId: focusSessions.userId,
            status: focusSessions.status,
            expectedOutputs: focusSessions.expectedOutputs,
          })
          .from(focusSessions)
          .where(eq(focusSessions.id, target.ref.sessionId))
          .limit(1);
        return { now, session: session ?? null };
      }
      const [proposal] = await db
        .select({ status: proposals.status, ownerId: focusSessions.userId })
        .from(proposals)
        .innerJoin(focusSessions, eq(focusSessions.id, proposals.sessionId))
        .where(eq(proposals.id, target.ref.proposalId))
        .limit(1);
      return { now, proposal: proposal ?? null };
    }
  }
}

/** The recorded fact that ended it, when it names one (an `events` id). */
function settledEventIdOf(met: WaitMet, eventId: string | null): string | null {
  const own =
    met.by === "fact"
      ? met.eventId
      : met.by === "moved" || met.by === "stands"
        ? (met.move.transitionId ?? null)
        : null;
  const id = own ?? eventId;
  return id && isUuid(id) ? id : null;
}

/** Why it resumed, in the words hold-resume's moves record. */
function resumeReason(wait: WaitRecord, met: WaitMet): string {
  const ref = wait.untilRef;
  switch (met.by) {
    case "date":
      return `Its hold ran until ${met.at.toISOString()}.`;
    case "fact":
    case "ai":
      return `What it waited on (${ref}) is in.`;
    case "moved":
      return `What it waited on (${ref}) moved to ${met.move.to}.`;
    case "stands":
      return `What it waited on (${ref}) was already ${met.move.to}.`;
    case "answered":
      return `The person answered what it waited on (${ref}).`;
    case "ended":
      return `What it waited on (${ref}) ended without an answer.`;
    case "decided":
      return `What it waited on (${ref}) was decided.`;
  }
}

/** The dev fact that ended it, for the resume's follow-up (the wake's words). */
function endedOf(wait: WaitRecord, met: WaitMet): HoldEnded | undefined {
  if (met.by !== "fact") return undefined;
  const target = parseWaitUntil({ moves: wait.untilRef });
  return target?.kind === "fact" && target.ref.kind !== "ai"
    ? { ref: target.ref, settled: met.settled }
    : undefined;
}

/**
 * THE FIRE'S CAUSE: `by: "wait"`, one link deeper than the fact that met it,
 * in that fact's chain (a fact nothing caused starts one: link 1).
 */
function waitFireCause(
  wait: Pick<WaitRecord, "id">,
  eventId: string | null,
  source: TransitionCause | null | undefined
): TransitionCause {
  const from = eventId ?? wait.id;
  const seen = source?.seenAutomationIds ?? [];
  return {
    by: "wait",
    waitId: wait.id,
    transitionId: from,
    chainId: source?.chainId ?? from,
    depth: nextLinkDepth(source),
    ...(seen.length > 0 ? { seenAutomationIds: [...seen] } : {}),
  };
}

/**
 * The fact a fire is caused by: the job's (its fan-out carries the fact's
 * cause), else, when the job carries none (a birth check, the safety net, a
 * due date), the recorded move that met it, with the cause that move
 * recorded on the transition log.
 */
async function sourceOf(
  input: { eventId: string | null; cause?: TransitionCause | null },
  met: WaitMet
): Promise<{ eventId: string | null; cause: TransitionCause | null }> {
  if (input.cause) return { eventId: input.eventId, cause: input.cause };
  const moveId =
    met.by === "moved" || met.by === "stands"
      ? (met.move.transitionId ?? null)
      : null;
  if (!moveId) return { eventId: input.eventId, cause: null };
  const [row] = await db
    .select({
      cause: drizzleSql<TransitionCause | null>`${lifecycleTransitionOutbox.transition}->'cause'`,
    })
    .from(lifecycleTransitionOutbox)
    .where(eq(lifecycleTransitionOutbox.transitionId, moveId))
    .limit(1);
  const cause =
    row?.cause && typeof row.cause === "object"
      ? (row.cause as TransitionCause)
      : null;
  return { eventId: input.eventId ?? moveId, cause };
}

class EffectLost extends Error {
  constructor() {
    super("the held thing moved first");
  }
}
class HoldChanged extends Error {
  constructor(readonly stands: "same" | "replaced" | "gone") {
    super(`the hold changed before the fire (${stands})`);
  }
}
class WaitEndedMeanwhile extends Error {
  constructor(readonly state: string) {
    super(`the Wait already ended (${state})`);
  }
}

/**
 * Evaluate ONE Wait (see the header). Idempotent: an ended Wait is left as
 * it is, so a redelivered job, two facts at once, or hold-resume's own resume
 * never act twice.
 */
export async function evaluateWait(
  input: {
    waitId: string;
    eventId: string | null;
    cause?: TransitionCause | null;
    why: Extract<WaitsJobData, { waitId: string }>["why"];
  },
  now: Date = new Date(),
  /** Test seam: runs just before the fire's transaction opens. */
  hooks: { beforeFire?: () => Promise<void> } = {}
): Promise<WaitOutcome> {
  const [row] = await db
    .select()
    .from(waits)
    .where(eq(waits.id, input.waitId))
    .limit(1);
  if (!row) return "not_found";
  const wait = waitRecordOf(row);
  if (wait.state !== "waiting") return "ended";
  const log = (outcome: WaitOutcome, extra: Record<string, unknown> = {}) => {
    logger.info(
      {
        waitId: wait.id,
        why: input.why,
        eventId: input.eventId,
        subject: `${wait.subjectType}:${wait.subjectId}`,
        until: wait.untilRef,
        outcome,
        ...extra,
      },
      "wait evaluated"
    );
    return outcome;
  };

  // Only a hold makes Waits so far (W2): another door's Wait has no effect
  // here yet, and is never judged against a hold it does not describe.
  if (wait.origin !== HOLD_WAIT_ORIGIN) {
    return log("effect_unavailable", { origin: wait.origin });
  }
  // A hold's Wait is judged against the subject's CURRENT hold first.
  const current = await currentHoldOf(db, wait);
  const stands = holdStillWaits(current, wait);
  if (stands === "gone") {
    const r = await supersedeWait(
      db,
      { id: wait.id, outcomeCode: "left_pause" },
      now
    );
    return log(r.status === "settled" ? "superseded" : "ended");
  }
  if (stands === "replaced") {
    const r = await cancelWait(
      db,
      { id: wait.id, outcomeCode: "hold_replaced" },
      now
    );
    return log(r.status === "settled" ? "cancelled" : "ended");
  }

  const met = waitMet(wait, await readWaitFacts(wait, now));
  if (!met) {
    if (
      input.why === "lapse" &&
      wait.lapsesAt &&
      wait.lapsesAt.getTime() <= now.getTime()
    ) {
      // A resume Wait's safety lapse: `onLapse` is the "still waiting" signal
      // (`notify`), and its durable `wait.lapsed` row is that notice to the
      // owner. Only the Wait ends: the pause and its hold stand.
      const r = await lapseWait(db, { id: wait.id }, now);
      return log(r.status === "settled" ? "lapsed" : "ended");
    }
    return log("waiting");
  }

  if (wait.then.kind === "notify") {
    // The review Wait: its durable `wait.fired` row is the review signal
    // (the status watcher raises the same review off the hold). It moves
    // nothing, so no chain guard applies.
    const r = await fireWait(
      db,
      { id: wait.id, settledEventId: settledEventIdOf(met, input.eventId) },
      now
    );
    return log(r.status === "settled" ? "fired" : "ended", {
      signal: wait.then.params?.signal ?? null,
    });
  }
  if (wait.then.kind === "regrade_gate") {
    // The dual-run: a check gate's re-grade stays hold-resume's (see header).
    return log("left_to_hold_resume");
  }
  if (wait.then.kind !== "resume" || !current) {
    return log("effect_unavailable", { effect: wait.then.kind });
  }

  // R2's guard: the chain this fact belongs to may make one more link. The
  // chain is the job's (a fact's own fan-out), else the one the fact that met
  // it recorded (a birth check or the safety net carry none: a thing's move
  // still names its chain), so no path evaluates a capped chain from 0.
  const source = await sourceOf(input, met);
  if (!chainAllowsNextLink(source.cause)) {
    // TERMINAL (lead decision, 10 Dec 2026): a Wait the cap stopped never
    // fires later through another path. Its durable `wait.superseded` row,
    // with code `chain_depth`, is the owner's notice.
    const r = await supersedeWait(
      db,
      { id: wait.id, outcomeCode: "chain_depth" },
      now
    );
    return log(r.status === "settled" ? "chain_depth" : "ended", {
      depth: nextLinkDepth(source.cause),
      chainId: source.cause?.chainId ?? null,
    });
  }
  const cause = waitFireCause(wait, source.eventId, source.cause);
  const settledEventId = settledEventIdOf(met, source.eventId);

  await hooks.beforeFire?.();
  let afterCommit: (() => Promise<void>) | null = null;
  try {
    await db.transaction(async (tx) => {
      // The subject's own row first (the lock order every pause door takes,
      // then the Wait's): under it, the hold that stands is read AGAIN. The
      // resume's compare-and-set compares the STATUS only, so a thing resumed
      // and paused again since the read above (on another hold, maybe an
      // open-ended one) would otherwise be un-paused by this old Wait.
      await lockHeldSubject(tx, current);
      const standing = await currentHoldOf(tx, wait);
      if (standing?.transitionId !== current.transitionId) {
        throw new HoldChanged(holdStillWaits(standing, wait));
      }
      const done = await resumeHeldThing(tx, current, resumeReason(wait, met), {
        cause,
        ended: endedOf(wait, met),
      });
      if (!done.moved) throw new EffectLost();
      const fired = await fireWait(tx, { id: wait.id, settledEventId }, now);
      if (fired.status !== "settled") {
        throw new WaitEndedMeanwhile(
          fired.status === "conflict" ? fired.state : fired.status
        );
      }
      afterCommit = done.afterCommit;
    });
  } catch (err) {
    if (err instanceof EffectLost) {
      const r = await supersedeWait(
        db,
        { id: wait.id, outcomeCode: "moved_first" },
        now
      );
      return log(r.status === "settled" ? "superseded" : "ended");
    }
    if (err instanceof WaitEndedMeanwhile) {
      return log("ended", { state: err.state });
    }
    if (err instanceof HoldChanged) {
      // `same` cannot come back (the transition changed): another hold of
      // the same pause is a replaced one.
      const r =
        err.stands === "gone"
          ? await supersedeWait(
              db,
              { id: wait.id, outcomeCode: "left_pause" },
              now
            )
          : await cancelWait(
              db,
              { id: wait.id, outcomeCode: "hold_replaced" },
              now
            );
      return log(
        r.status !== "settled"
          ? "ended"
          : err.stands === "gone"
            ? "superseded"
            : "cancelled",
        { holdChangedBeforeFire: true }
      );
    }
    throw err;
  }
  await (afterCommit as (() => Promise<void>) | null)?.();
  return log("fired", { by: met.by, depth: cause.depth });
}

// ── The job ───────────────────────────────────────────────────────────────

export async function handleWaits(
  data: WaitsJobData = {},
  now: Date = new Date()
): Promise<unknown> {
  if ("waitId" in data && typeof data.waitId === "string") {
    return evaluateWait(data, now);
  }
  if ("fanout" in data && data.fanout) {
    const ids = await waitsOn(data.fanout);
    const eventId = data.eventId ?? null;
    // A wake with no fact id (the AI coming back) is one evaluation per
    // Wait per wake: its own key.
    const occurrence = eventId ?? randomUUID();
    await sendEach(ids, (id) => ({
      data: { waitId: id, eventId, cause: data.cause ?? null, why: "event" },
      key: `wait:${id}:${occurrence}`,
      seconds: WAIT_FACT_DEDUP_SECONDS,
    }));
    return { sent: ids.length };
  }
  if ("backfill" in data && data.backfill) {
    return backfillHoldWaits(db, now);
  }
  return tick(now);
}

// ── The reactor: every transition's fact keys ─────────────────────────────

/**
 * Every transition is a fact some Wait may wait on (a thing's move, a
 * proposal decided, a session ended): its keys are sent to the queue (off the
 * emit path), where the job looks the Waits up. A pause that recorded a Wait
 * sends that Wait its birth check.
 */
export const waitsReactor: Reactor = {
  id: "waits",
  match: (payload) => payload.action === "transition",
  async handler(payload, { boss }) {
    const d = (payload.data ?? {}) as Record<string, unknown>;
    if (typeof d.to !== "string" || typeof d.category !== "string") return;
    const transitionId =
      typeof d.transitionId === "string"
        ? d.transitionId
        : (payload.eventId ?? null);
    // The move's own cause (the fan-out carries it as `cause`).
    const cause = payload.cause ?? null;
    const ended =
      payload.subjectType === "focus_session" &&
      (d.category === "done" || d.category === "lost");
    await boss.send(
      WAITS_QUEUE,
      {
        fanout: {
          // A thing's move, and a proposal's (`proposal:<id>` is its key too).
          refs: [`${payload.subjectType}:${payload.subjectId}`],
          ...(ended ? { answerSessionId: payload.subjectId } : {}),
        },
        eventId: transitionId,
        cause,
      } satisfies WaitsJobData,
      transitionId
        ? {
            singletonKey: `waits:fanout:${transitionId}`,
            singletonSeconds: WAIT_FACT_DEDUP_SECONDS,
          }
        : {}
    );
    const waitId = (d.hold as { waitId?: unknown } | null | undefined)?.waitId;
    if (d.category === "paused" && typeof waitId === "string") {
      await boss.send(
        WAITS_QUEUE,
        {
          waitId,
          eventId: transitionId,
          cause,
          why: "birth",
        } satisfies WaitsJobData,
        {
          singletonKey: `wait:${waitId}:${transitionId ?? "birth"}`,
          singletonSeconds: WAIT_FACT_DEDUP_SECONDS,
        }
      );
    }
  },
};

let registered = false;

/**
 * Register the reactor. Called by apps/api's side-effect-reactors starter, in
 * EVERY process role (as hold-resume's): the reactor runs where the move is
 * appended. Idempotent.
 */
export function registerWaitsReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(waitsReactor);
}
