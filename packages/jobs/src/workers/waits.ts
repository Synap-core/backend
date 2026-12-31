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
 *      The effect is found by its kind (`then.kind` on a fire, `onLapse.kind`
 *      on a lapse) for ANY origin: built in (`resume`, `notify`) or
 *      registered at boot by the lane that owns its door
 *      ({@link registerWaitEffect}, W-seam). Unregistered: the Wait stays
 *      waiting, logged `effect_unavailable` (fail-closed).
 *
 * A QUESTION'S WAIT (plan b4e8769a A7, origin `ask`, bound by every slot
 * door, `@synap/database` `ask-waits.ts`) takes the same path with its own
 * standing and effect: judged against its question as it stands now (the
 * person answered first → superseded; retired, done or handed back, or
 * another `resolvesWhen` → cancelled), then `waitMet`, the chain guard, and
 * `close_ask` (the question retired `resolved` with its receipt, never an
 * answer written) through the slot door apps/api registers
 * (`registerAskCloser`), in one transaction with the fire. Its lapse sends it
 * back to the agent (retired `lapsed`). Its birth check is the slot's move
 * into `owed` (the reactor below judges the slot's own Waits); a question
 * born owed (a new slot) owes no move, and is judged by the doors that file
 * it with an event (PR2) or, at the latest, by the safety net.
 *
 * THE BIRTH CHECK. A pause that records a Wait (its transition carries
 * `hold.waitId`) sends that Wait one job at once: it is judged against the
 * facts ALREADY recorded, read with W1's look-back rules (a state ref is met
 * by what stands now, an edge ref only by a fact after `since`), so a fact
 * that came before the wait (a PR merged before the pause, an answer given
 * before it) fires it now, not at the next sweep.
 *
 * THE ONE SWEEPER (`WAITS_TICK_CRON`, every 5 minutes, the existing cron
 * scheduler): Waits whose `until_at` came, Waits whose `lapses_at` came
 * (lapsed, unless met), every waiting Wait on a fact (the safety net: a lost
 * wake, a fact recorded while the queue was down) and the holds no Wait
 * serves. Everything else is a reaction: a fact, a transition or a bound
 * wake judges its Waits when it lands.
 *
 * HOLD-RESUME'S DUPLICATE RUN IS RETIRED (push plan D4): hold-resume has no
 * schedule; its on-demand reactions stay (a move, a dev fact) until a later
 * PR retires them, and the Waits act too. A resume is a compare-and-set from the paused
 * status, so the second one finds the thing moved and does nothing: a Wait
 * that loses to hold-resume ends `superseded` (`left_pause`). A CHECK GATE's
 * Wait (`regrade_gate`, {@link regradeGateWaitEffect}) runs the AI judge,
 * which a second run would repeat (not harmless like a resume): the Wait and
 * hold-resume each CLAIM the hold's Wait before grading (`claimWait`, a
 * compare-and-set on its row), so one of them grades. Unregistered, it stays
 * hold-resume's (`left_to_hold_resume`).
 *
 * THE EFFECT'S ANSWER (see {@link WaitEffectInTransaction}): `applied` (the
 * Wait fires or lapses with the effect, one commit); `lost` (it never will:
 * the Wait ends `superseded`, terminal); `not_yet` (the condition was met but
 * the effect's own re-check says not yet: keep waiting, write nothing; a
 * blocked_by link whose blocker ended undelivered or was reopened); a THROW
 * is a transient fault only (retried, the Wait still waiting).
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
  backfillStageChildWaits,
  currentHoldOf,
  db,
  drizzleSql,
  eq,
  personTimeZone,
  fireWait,
  focusSessions,
  HOLD_WAIT_ORIGIN,
  holdStillWaits,
  asc,
  gt,
  inArray,
  lockHeldSubject,
  proposalMootReason,
  type SQL,
  lapseWait,
  lifecycleTransitionOutbox,
  listSubjectMoves,
  lte,
  proposals,
  readPodAiAvailability,
  supersedeWait,
  cancelWait,
  claimWait,
  deferWait,
  registerWaitScheduler,
  releaseWaitClaim,
  waitRecordOf,
  waits,
  ASK_WAIT_ORIGIN,
  askWaitSlotIn,
  askWaitStanding,
  endAskWait,
  isLapseOnlyAskWait,
  readAskWaitSession,
  type AskWaitSlot,
  type CurrentHold,
  type WaitsExecutor,
} from "@synap/database";
import {
  isPersonalRequestRef,
  withoutPersonalRefs,
} from "../utils/personal-request-ref.js";
import {
  getBoss,
  registerReactor,
  wakeQueueWhenNextDue,
  type Reactor,
} from "@synap/events";
import { createLogger } from "@synap-core/core";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import { isUuid } from "@synap-core/types/property-render";
import {
  parseUntilDate,
  parseWaitUntil,
  waitMet,
  type WaitEffect,
  type WaitEffectKind,
  type WaitFacts,
  type WaitMet,
  type WaitRecord,
} from "@synap-core/types/waits";
import { chainAllowsNextLink, nextLinkDepth } from "../utils/reactions.js";
import {
  AI_HOLD_RETRY_AFTER_S,
  HOLD_RESUME_QUEUE,
  type HoldResumeJobData,
  readFactRows,
  regradeCheckGateHold,
  resumeHeldThing,
} from "./hold-resume.js";
import {
  WAIT_FACT_DEDUP_SECONDS,
  WAITS_QUEUE,
  type WaitFactKeys,
  type WaitsJobData,
} from "./waits-wake.js";

export { WAITS_QUEUE, type WaitsJobData } from "./waits-wake.js";

const logger = createLogger({ module: "waits" });

/**
 * THE ONE SWEEPER (push plan step 7): the only schedule of Waits and of what
 * hold-resume used to sweep. Every 5 minutes it fires the dates that came
 * (a `date:` Wait fires within 5 minutes of its time), lapses the lapses that
 * came, evaluates every waiting Wait on a fact (the safety net: a lost wake,
 * a fact recorded while the queue was down) and sweeps the holds no Wait
 * serves. News (a fact, a transition, a wake) is judged when it lands, by
 * the reactions; this is only the net under them.
 */
export const WAITS_TICK_CRON = "*/5 * * * *";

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
/**
 * The tick's sends: one per Wait per tick (a Wait left waiting is re-sent by
 * the next one). Under the tick's 5 minutes, or the dedup window would drop
 * every second tick's send.
 */
export const WAIT_TICK_DEDUP_SECONDS = 240;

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
  | "effect_unavailable"
  /** Claimed by another runner, or judged again later (`claimWait`). */
  | "deferred";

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
  const subjects = keys.subjects ?? [];
  if (refs.length === 0 && !answer && subjects.length === 0) return [];
  const byRef = refs.length > 0 ? inArray(waits.untilRef, refs) : undefined;
  // An `answer:<session>/<slot>` ref names one slot: an ended or answered
  // session wakes every Wait on any of its slots (a uuid holds no LIKE
  // wildcard).
  const byAnswer = answer
    ? drizzleSql`${waits.untilRef} LIKE ${`answer:${answer}/%`}`
    : undefined;
  // A thing's OWN Waits (`idx_waits_subject`): a question that became the
  // person's is judged at once against the facts already recorded (its
  // birth check: an event that came before the question).
  const bySubject =
    subjects.length > 0
      ? drizzleSql`(${drizzleSql.join(
          subjects.map(
            (s) =>
              drizzleSql`(${waits.subjectType} = ${s.subjectType} AND ${waits.subjectId} = ${s.subjectId})`
          ),
          drizzleSql` OR `
        )})`
      : undefined;
  const parts = [byRef, byAnswer, bySubject].filter(
    (p): p is NonNullable<typeof p> => p != null
  );
  const { ids, next } = await waitingIds(
    parts.length === 1
      ? parts[0]
      : drizzleSql`(${drizzleSql.join(parts, drizzleSql` OR `)})`,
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

// ── The sweeper's tick ───────────────────────────────────────────────────────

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
  // The safety net, every tick: every waiting Wait on a fact (a date one is
  // the first kind's).
  sent += await tickKind(
    "swept",
    drizzleSql`${waits.untilAt} IS NULL`,
    "sweep"
  );
  // The coverage passes: open things of a kind that is not off get their
  // Wait (backfilled Waits only close or log, they never wake anyone), and
  // each active cron automation its slot's Wait. One failing never stops
  // the next.
  for (const [pass, run] of coveragePasses) {
    try {
      const covered = await run(now);
      logger.info({ pass, covered }, "waits tick: the coverage pass ran");
    } catch (err) {
      logger.warn(
        { err, pass },
        "waits tick: the coverage pass failed — the next tick runs it"
      );
    }
  }
  // THE LOOK-AHEAD: the queue's wake timer covers only a job due within 5
  // minutes (`DELAYED_WAKE_HORIZON_MS`), and a Wait's date is hours to months
  // out when it is created. So every tick queues the exact-time job (the same
  // keys the door uses) of each Wait whose date or lapse falls
  // before the next tick, and re-arms the queue's wake for the next due job.
  // The key does not make this a no-op beside the door's job: pg-boss's
  // singleton window is the hour of the INSERT time
  // (`WAIT_FACT_DEDUP_SECONDS`), not of `startAfter`, so the door's job and
  // this one can both exist and both fire at the due time. That is safe:
  // `claimWait`'s compare-and-set lets only one act.
  // That also covers a Wait made before the door scheduled, and one made due
  // at birth with no producer to judge it.
  try {
    await scheduleLookAhead(now);
  } catch (err) {
    logger.warn(
      { err },
      "waits tick: the look-ahead was not queued — the next tick queues it"
    );
  }
  try {
    wakeQueueWhenNextDue(getBoss(), WAITS_QUEUE);
  } catch (err) {
    logger.warn({ err }, "waits tick: the queue's next-due wake was not armed");
  }
  // The holds no Wait serves (a bind refused or failed): hold-resume has no
  // schedule of its own any more, this is the one that runs it, and it
  // resumes only those (`waitless`), never a hold a Wait also judges.
  try {
    await getBoss().send(HOLD_RESUME_QUEUE, {
      waitless: true,
    } satisfies HoldResumeJobData);
  } catch (err) {
    logger.warn(
      { err },
      "waits tick: the waitless-holds sweep was not sent — the next tick sends it"
    );
  }
  return { sent };
}

/**
 * THE DUE-TIME JOBS (push plan step 7): every Wait the one door creates gets
 * ONE job at its date and ONE at its lapse, each at its time (the queue's
 * arrival hook wakes the worker then, for a time within its 5-minute wake
 * horizon: a farther one is re-queued by the tick's look-ahead, which also
 * re-arms the wake, and is otherwise the idle poll's or the sweeper's). The key carries the time, so a
 * re-dated Wait schedules its own and the old one finds it not yet due. The
 * sweeper stays only as the net under a lost send. Registered by
 * {@link registerWaitsReactor} in every process role; never throws.
 */
export async function scheduleWaitDueJobs(
  wait: WaitRecord,
  now: Date,
  /** Only a time up to here is queued (the tick's look-ahead window). */
  upTo?: Date
): Promise<void> {
  const jobs: Array<{ at: Date; why: "due" | "lapse" }> = [];
  if (
    wait.untilAt &&
    parseWaitUntil({ moves: wait.untilRef })?.kind === "date"
  ) {
    jobs.push({ at: wait.untilAt, why: "due" });
  }
  if (wait.lapsesAt) jobs.push({ at: wait.lapsesAt, why: "lapse" });
  for (const { at, why } of jobs) {
    // Already due: its producer judges it (`judgeWaitNow`) or the sweeper.
    if (at.getTime() <= now.getTime()) continue;
    if (upTo && at.getTime() > upTo.getTime()) continue;
    await getBoss().send(
      WAITS_QUEUE,
      {
        waitId: wait.id,
        eventId: null,
        why,
        dueAt: at.toISOString(),
      } satisfies WaitsJobData,
      {
        startAfter: at,
        singletonKey: `wait:${wait.id}:${why}-at:${at.getTime()}`,
        singletonSeconds: WAIT_FACT_DEDUP_SECONDS,
      }
    );
  }
}

/** The tick's period and the margin a look-ahead adds, so no time falls between two. */
const TICK_PERIOD_MS = 5 * 60_000;
const LOOK_AHEAD_MARGIN_MS = 60_000;

/**
 * Queue the exact-time job of every waiting Wait whose date or lapse comes
 * before the next tick (plus a margin). Both reads are bounded in time and run
 * on the partial indexes (`idx_waits_until_at`, `idx_waits_lapses_at`).
 */
async function scheduleLookAhead(now: Date): Promise<void> {
  const upTo = new Date(now.getTime() + TICK_PERIOD_MS + LOOK_AHEAD_MARGIN_MS);
  for (const col of [waits.untilAt, waits.lapsesAt]) {
    const rows = await db
      .select()
      .from(waits)
      .where(and(eq(waits.state, "waiting"), gt(col, now), lte(col, upTo)))
      .orderBy(asc(col))
      .limit(TICK_CAP);
    for (const row of rows) {
      await scheduleWaitDueJobs(waitRecordOf(row), now, upTo);
    }
  }
}

// ── One Wait ──────────────────────────────────────────────────────────────

/**
 * Is this space current with its template, now? Template health's answer: it
 * lives in @synap/api, filled at boot by apps/api in every process role (the
 * question doors read it at birth, the worker on a wake and on every sweep).
 * Unfilled, reading a `template:` Wait throws: never "not current".
 */
export type TemplateCurrentReader = (workspaceId: string) => Promise<boolean>;

let templateCurrentReader: TemplateCurrentReader | null = null;

export function registerTemplateCurrentReader(
  fn: TemplateCurrentReader | null
): void {
  templateCurrentReader = fn;
}

/** What one Wait's `until` names, read for THE evaluator (`WaitFacts`). */
async function readWaitFacts(
  wait: Pick<WaitRecord, "id" | "userId" | "untilRef" | "untilTo" | "since">,
  now: Date
): Promise<WaitFacts> {
  const target = parseWaitUntil({
    moves: wait.untilRef,
    ...(wait.untilTo != null ? { to: wait.untilTo } : {}),
  });
  if (!target) {
    throw new Error(`wait ${wait.id}: "${wait.untilRef}" is not an until.`);
  }
  switch (target.kind) {
    case "date":
      // A calendar day is due at its START in the owner's zone (plan
      // decision W5), as the door that bound it set its due time: the
      // evaluator reads the same zone, never UTC midnight (an owner east of
      // UTC was judged up to 14 h late). A failed read throws: a transient
      // fault, the Wait stays waiting. An instant needs no zone.
      return parseUntilDate(target.at)?.kind === "day"
        ? { now, timeZone: await personTimeZone(db, wait.userId) }
        : { now };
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
    case "template":
      if (!templateCurrentReader) {
        throw new Error(
          `wait ${wait.id}: no template reader is registered in this process.`
        );
      }
      return {
        now,
        templateCurrent: await templateCurrentReader(target.workspaceId),
      };
    case "moot":
      return { now, moot: await proposalMootReason(target.proposalId, db) };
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
    case "template":
      return `The space it waited on (${ref}) is up to date.`;
    case "moot":
      return `Nothing was left to decide in what it waited on (${ref}): ${met.reason}.`;
  }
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
  constructor(readonly outcomeCode?: string) {
    super("the effect's target moved first");
  }
}
class EffectNotYet extends Error {
  constructor(readonly outcomeCode?: string) {
    super("the effect's target is not there yet");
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

// ── THE EFFECTS a Wait runs (W-seam) ──────────────────────────────────────

/** What an effect is handed, inside the fire's (or the lapse's) transaction. */
export interface WaitEffectInput {
  wait: WaitRecord;
  /** The effect to run: the Wait's `then` (a fire) or its `onLapse` (a lapse). */
  effect: WaitEffect;
  /**
   * What the effect acts on, resolved once by the evaluator: the effect's
   * explicit `target` (R3), else the Wait's own subject.
   */
  target: { subjectType: string; subjectId: string };
  phase: "fire" | "lapse";
  /** What met it (a fire); null on a lapse. */
  met: WaitMet | null;
  /** A hold's Wait: the hold that stands, re-read under the subject's lock. */
  hold: CurrentHold | null;
  /** The fire's cause (`by: "wait"`, one link deeper); null on a lapse. */
  cause: TransitionCause | null;
  /** The recorded fact that met it, when one names it (an `events` id). */
  settledEventId: string | null;
  now: Date;
}

export type WaitEffectResult =
  /**
   * Written through its door. `afterCommit` runs once the fire committed:
   * BEST EFFORT, AT MOST ONCE (a crash between the commit and it loses it,
   * and nothing runs it again). Anything durable belongs inside `apply`;
   * `afterCommit` is for a delivery or a notice whose loss is acceptable.
   */
  | {
      status: "applied";
      afterCommit?: () => Promise<void>;
      /**
       * Ends the Wait `fired` with this code instead of `met`: a SHADOW pass
       * (the reconciler recorded what it would do and did nothing) says so.
       */
      outcomeCode?: string;
    }
  /**
   * The effect will NEVER apply to this Wait: its target moved first, is
   * gone, or its door refused it. Nothing written; the Wait ends
   * `superseded` with `outcomeCode` (default `moved_first`), terminal: it is
   * not tried again.
   */
  | { status: "lost"; outcomeCode?: string }
  /**
   * The condition was met but the effect's own re-check says NOT YET (its
   * target does not stand where the effect needs it, and may later): keep
   * waiting, write nothing. The transaction rolls back, the Wait stays
   * `waiting`, and the next fact on its `until` (or the safety net) judges
   * it again. `outcomeCode` is logged only. An ANSWER, never a fault (a
   * fault throws); a target that can never apply is `lost`.
   */
  | { status: "not_yet"; outcomeCode?: string };

interface WaitEffectBase {
  /**
   * False for an effect that moves nothing (a notice): R2's chain guard does
   * not apply to it. Default true.
   */
  moves?: boolean;
  /**
   * The origins (the door that made the Wait) it serves; absent = any. A Wait
   * of another origin finds no handler (`effect_unavailable`).
   */
  origins?: readonly string[];
}

/**
 * ONE effect of the Wait grammar (`WAIT_EFFECT_KINDS`), through ONE existing
 * door, IN the transaction: `apply` writes in the executor it is handed (the
 * evaluator's transaction, which then fires or lapses the Wait), so the
 * effect and the Wait's end commit together; it never commits on its own.
 *
 * THE RULE OF ITS ANSWER (both modes): a target that is gone, moved, or
 * refused by its door is an ANSWER, `{ status: "lost", outcomeCode }` (the
 * Wait ends, terminal, with that code). The condition met but the effect's
 * own re-check says not yet is an ANSWER too: `{ status: "not_yet" }` here,
 * `{ status: "again", afterSeconds }` outside a transaction (keep waiting,
 * write nothing). THROW ONLY FOR A TRANSIENT FAULT (a lost connection, a
 * timeout): a throw leaves the Wait waiting, so the job's retry and the
 * 5-minute sweeper try it again, forever. A handler that throws for a
 * permanent refusal is a Wait that never ends.
 */
export interface WaitEffectInTransaction extends WaitEffectBase {
  apply(
    executor: WaitsExecutor,
    input: WaitEffectInput
  ): Promise<WaitEffectResult>;
  run?: never;
}

/** What an effect run outside a transaction answers. */
export type WaitRunResult =
  /** It did its work: the Wait fires (or lapses), with `outcomeCode` when given. */
  | { status: "applied"; outcomeCode?: string }
  /** Its target moved first: the Wait ends `superseded` with `outcomeCode`. */
  | { status: "lost"; outcomeCode?: string }
  /**
   * Not yet (the AI judge still refused): judged again in `afterSeconds`.
   * The outside mode's `not_yet`: met, but its own re-check says not yet.
   */
  | { status: "again"; afterSeconds: number };

/**
 * ONE effect that runs OUTSIDE a transaction, because it calls out (a check
 * gate's re-grade runs the AI judge, W-off-a): the evaluator first CLAIMS the
 * Wait (`claimWait`: a compare-and-set no second runner wins, held
 * `leaseSeconds`), runs `run` once the claim committed, then ends the Wait
 * by its answer, or re-checks it later (`again`). A runner that dies leaves
 * the Wait waiting: the sweeper's tick sends it again once the claim ran out.
 */
export interface WaitEffectOutside extends WaitEffectBase {
  run(input: WaitEffectInput): Promise<WaitRunResult>;
  /** How long a claim holds the Wait (and the least time between two runs). */
  leaseSeconds: number;
  apply?: never;
}

export type WaitEffectHandler = WaitEffectInTransaction | WaitEffectOutside;

/**
 * THE BUILT-INS, which every process has: a hold's `resume` (the held thing's
 * own status door, shared with hold-resume) and `notify` (its durable
 * `wait.fired` / `wait.lapsed` row IS the signal: the status watcher raises
 * the review off the hold, the owner reads the lapse).
 */
const BUILT_IN_EFFECTS: ReadonlyMap<WaitEffectKind, WaitEffectHandler> =
  new Map<WaitEffectKind, WaitEffectHandler>([
    [
      "resume",
      {
        origins: [HOLD_WAIT_ORIGIN],
        async apply(tx, { wait, met, hold, cause }) {
          if (!hold) return { status: "lost", outcomeCode: "left_pause" };
          const done = await resumeHeldThing(
            tx as Parameters<typeof resumeHeldThing>[0],
            hold,
            met
              ? (
                  await withoutPersonalRefs(
                    [{ reason: resumeReason(wait, met) }],
                    tx as Parameters<typeof withoutPersonalRefs>[1]
                  )
                )[0]!.reason
              : "Its wait lapsed.",
            { cause }
          );
          return done.moved
            ? { status: "applied", afterCommit: done.afterCommit }
            : { status: "lost" };
        },
      },
    ],
    ["notify", { moves: false, apply: async () => ({ status: "applied" }) }],
  ]);

const registeredEffects = new Map<WaitEffectKind, WaitEffectHandler>();

/**
 * THE SEAM (W-seam): fill one effect kind's slot. The evaluator dispatches a
 * met Wait by its `then.kind` (a lapsed one by its `onLapse.kind`) for ANY
 * origin, so a lane adds an effect in ITS OWN file and registers it at boot
 * (apps/api's background starters, the `registerReactionEffect` pattern),
 * never by editing this file. Unfilled, the Wait stays waiting, logged
 * `effect_unavailable`: fail-closed, never a guess. `null` empties the slot.
 * The built-ins (`resume`, `notify`) cannot be replaced.
 *
 * A question's Wait (`close_ask`) keeps its own slot (`registerAskCloser`):
 * it is judged against the session's slot under the session's lock, and its
 * closer takes that slot, not a generic input.
 */
export function registerWaitEffect(
  kind: WaitEffectKind,
  handler: WaitEffectHandler | null
): void {
  if (BUILT_IN_EFFECTS.has(kind)) {
    throw new Error(`registerWaitEffect: "${kind}" is a built-in effect.`);
  }
  if (handler) registeredEffects.set(kind, handler);
  else registeredEffects.delete(kind);
}

/**
 * THE COVERAGE PASS SLOTS, one per name: apps/api fills them at boot with
 * the bounded passes that give a thing its missing Wait: `moot`, each open
 * thing of a kind in `shadow` or `on` (reconciler slice 3,
 * `coverMootWaits`; jobs cannot import api), and `schedule`, each active
 * cron automation its slot's Wait (S5b, `coverScheduleWaits`). Run by every
 * tick, after the sweep, in registration order; a failure never stops the
 * tick nor the next pass. `null` empties a slot; unfilled, nothing is covered.
 */
export type WaitCoveragePass = (now: Date) => Promise<unknown>;
const coveragePasses = new Map<string, WaitCoveragePass>();

export function registerWaitCoveragePass(
  name: string,
  pass: WaitCoveragePass | null
): void {
  if (pass) coveragePasses.set(name, pass);
  else coveragePasses.delete(name);
}

/** The handler a Wait of this origin runs for this kind, or null. */
export function waitEffectFor(
  kind: WaitEffectKind,
  origin: string
): WaitEffectHandler | null {
  const handler = BUILT_IN_EFFECTS.get(kind) ?? registeredEffects.get(kind);
  if (!handler) return null;
  return !handler.origins || handler.origins.includes(origin) ? handler : null;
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
    /** A due-time job's own time (see `WaitsJobData`). */
    dueAt?: string | null;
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

  // A question's Wait (A7) is judged against its question, never a hold.
  if (wait.origin === ASK_WAIT_ORIGIN) {
    return evaluateAskWait(wait, input, now, hooks, log);
  }
  // A hold's Wait is judged against the subject's CURRENT hold first; any
  // other door's Wait is judged by its effect (W-seam: the effect's own
  // compare-and-set says whether its target moved first).
  const current: CurrentHold | null =
    wait.origin === HOLD_WAIT_ORIGIN ? await currentHoldOf(db, wait) : null;
  if (wait.origin === HOLD_WAIT_ORIGIN) {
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
  }

  // A due-time job was released by the DATABASE clock at its time; this
  // worker's clock may read a few ms before it. Judge the date at the later
  // of the two, so an exact-time job is never "not yet" (and left to the
  // 5-minute tick). A re-dated Wait's old job carries the OLD time, which
  // still falls short of the new date.
  const dueMs = input.dueAt ? Date.parse(input.dueAt) : Number.NaN;
  const judgedAt = Number.isFinite(dueMs)
    ? new Date(Math.max(now.getTime(), dueMs))
    : now;
  const met = waitMet(wait, await readWaitFacts(wait, judgedAt));
  const lapsing =
    !met &&
    input.why === "lapse" &&
    wait.lapsesAt != null &&
    wait.lapsesAt.getTime() <= judgedAt.getTime();
  if (!met && !lapsing) {
    // A claim that ran out on a Wait whose fact is not in (a re-grade that
    // said "not yet", then AI went away): released, so the sweeper's tick stops
    // sending it every tick; its fact, or the 5-minute net, sends it.
    if (
      wait.untilAt != null &&
      parseWaitUntil({ moves: wait.untilRef })?.kind !== "date" &&
      wait.untilAt.getTime() <= now.getTime()
    ) {
      await releaseWaitClaim(
        db,
        { id: wait.id, claimedUntil: wait.untilAt },
        now
      );
    }
    return log("waiting");
  }

  // A lapse with no `onLapse`: only the Wait ends (its durable `wait.lapsed`
  // row is the notice). A hold's resume Wait lapses through its `notify`.
  const effect = met ? wait.then : wait.onLapse;
  if (!effect) {
    const r = await lapseWait(db, { id: wait.id }, now);
    return log(r.status === "settled" ? "lapsed" : "ended");
  }
  const handler = waitEffectFor(effect.kind, wait.origin);
  if (!handler) {
    // The dual-run: a check gate's re-grade stays hold-resume's until its
    // effect is registered (see header). Anything else unregistered is left
    // waiting: fail-closed, never a guess.
    return log(
      effect.kind === "regrade_gate" && wait.origin === HOLD_WAIT_ORIGIN
        ? "left_to_hold_resume"
        : "effect_unavailable",
      {
        effect: effect.kind,
        origin: wait.origin,
        phase: met ? "fire" : "lapse",
      }
    );
  }

  // R2's guard (an effect that moves something): the chain this fact belongs
  // to may make one more link. The chain is the job's (a fact's own fan-out),
  // else the one the fact that met it recorded (a birth check or the safety
  // net carry none: a thing's move still names its chain), so no path
  // evaluates a capped chain from 0. A lapse is the clock's: no chain.
  let cause: TransitionCause | null = null;
  let settledEventId: string | null = null;
  if (met) {
    const source = await sourceOf(input, met);
    if (handler.moves !== false && !chainAllowsNextLink(source.cause)) {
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
    cause = waitFireCause(wait, source.eventId, source.cause);
    settledEventId = settledEventIdOf(met, source.eventId);
  }

  if (handler.run) {
    return runOutside(handler, {
      wait,
      effect,
      target: effect.target ?? {
        subjectType: wait.subjectType,
        subjectId: wait.subjectId,
      },
      phase: met ? "fire" : "lapse",
      met,
      hold: current,
      cause,
      settledEventId,
      // Its claim compares `until_at` with this: the raw clock, a few ms
      // early, would find the slot leased until its own due time.
      now: judgedAt,
      log,
    });
  }

  await hooks.beforeFire?.();
  let afterCommit: (() => Promise<void>) | null = null;
  try {
    await db.transaction(async (tx) => {
      let hold: CurrentHold | null = null;
      if (current) {
        // The subject's own row first (the lock order every pause door
        // takes, then the Wait's): under it, the hold that stands is read
        // AGAIN. The resume's compare-and-set compares the STATUS only, so a
        // thing resumed and paused again since the read above (on another
        // hold, maybe an open-ended one) would otherwise be un-paused by this
        // old Wait.
        await lockHeldSubject(tx, current);
        hold = await currentHoldOf(tx, wait);
        if (hold?.transitionId !== current.transitionId) {
          throw new HoldChanged(holdStillWaits(hold, wait));
        }
      }
      // The effect through its door first (it takes its subject's lock), then
      // the Wait's compare-and-set: both commit, or neither.
      const done = await handler.apply(tx, {
        wait,
        effect,
        target: effect.target ?? {
          subjectType: wait.subjectType,
          subjectId: wait.subjectId,
        },
        phase: met ? "fire" : "lapse",
        met,
        hold,
        cause,
        settledEventId,
        now,
      });
      if (done.status === "lost") throw new EffectLost(done.outcomeCode);
      if (done.status === "not_yet") throw new EffectNotYet(done.outcomeCode);
      const ended = met
        ? await fireWait(
            tx,
            { id: wait.id, settledEventId, outcomeCode: done.outcomeCode },
            now
          )
        : await lapseWait(
            tx,
            { id: wait.id, outcomeCode: done.outcomeCode },
            now
          );
      if (ended.status !== "settled") {
        throw new WaitEndedMeanwhile(
          ended.status === "conflict" ? ended.state : ended.status
        );
      }
      afterCommit = done.afterCommit ?? null;
    });
  } catch (err) {
    if (err instanceof EffectLost) {
      const r = await supersedeWait(
        db,
        { id: wait.id, outcomeCode: err.outcomeCode ?? "moved_first" },
        now
      );
      return log(r.status === "settled" ? "superseded" : "ended", {
        effect: effect.kind,
      });
    }
    if (err instanceof EffectNotYet) {
      // Nothing written (the transaction rolled back): the Wait waits on.
      return log("waiting", {
        effect: effect.kind,
        notYet: err.outcomeCode ?? null,
      });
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
  return met
    ? log("fired", {
        by: met.by,
        effect: effect.kind,
        ...(handler.moves !== false ? { depth: cause?.depth ?? null } : {}),
        ...(effect.kind === "notify"
          ? { signal: effect.params?.signal ?? null }
          : {}),
      })
    : log("lapsed", { effect: effect.kind });
}

/**
 * An effect that runs outside a transaction (see {@link WaitEffectOutside}):
 * claim, run, then end the Wait by its answer. Two runners (two jobs, or
 * hold-resume during the dual-run, which claims the same Wait) never both
 * run it: the loser of the claim is `deferred`.
 */
async function runOutside(
  handler: WaitEffectOutside,
  input: WaitEffectInput & {
    log: (outcome: WaitOutcome, extra?: Record<string, unknown>) => WaitOutcome;
  }
): Promise<WaitOutcome> {
  const { log, ...effectInput } = input;
  const { wait, met, now, settledEventId } = effectInput;
  const claim = await claimWait(
    db,
    {
      id: wait.id,
      until: new Date(now.getTime() + handler.leaseSeconds * 1000),
    },
    now
  );
  if (claim.status === "leased") {
    return log("deferred", { until: claim.until.toISOString() });
  }
  if (claim.status !== "claimed") return log("ended");
  const result = await handler.run(effectInput);
  if (result.status === "again") {
    const until = new Date(now.getTime() + result.afterSeconds * 1000);
    const r = await deferWait(db, { id: wait.id, until }, now);
    if (r.status !== "deferred") return log("ended");
    // Its own delayed job (the tick's is a backstop, one per 5 minutes).
    await getBoss().send(
      WAITS_QUEUE,
      { waitId: wait.id, eventId: null, why: "due" } satisfies WaitsJobData,
      {
        startAfter: result.afterSeconds,
        singletonKey: `wait:${wait.id}:again:${until.getTime()}`,
        singletonSeconds: result.afterSeconds,
      }
    );
    return log("deferred", {
      effect: effectInput.effect.kind,
      until: until.toISOString(),
    });
  }
  if (result.status === "lost") {
    const r = await supersedeWait(
      db,
      { id: wait.id, outcomeCode: result.outcomeCode ?? "moved_first" },
      now
    );
    return log(r.status === "settled" ? "superseded" : "ended", {
      effect: effectInput.effect.kind,
    });
  }
  const ended = met
    ? await fireWait(
        db,
        { id: wait.id, settledEventId, outcomeCode: result.outcomeCode },
        now
      )
    : await lapseWait(
        db,
        { id: wait.id, outcomeCode: result.outcomeCode },
        now
      );
  if (ended.status !== "settled") return log("ended");
  return log(met ? "fired" : "lapsed", {
    effect: effectInput.effect.kind,
    ...(met ? { by: met.by, depth: effectInput.cause?.depth ?? null } : {}),
  });
}

/**
 * A CHECK GATE'S RE-GRADE (`regrade_gate`, W-off-a): the gate its AI judge
 * left held is graded again through the api's slot
 * (`registerAiHeldGateRegrader`), never un-paused here. It calls the judge,
 * so it runs outside a transaction under a claim of the hold's Wait, the
 * same claim hold-resume takes before it grades (the dual-run grades once).
 * A pass fires the Wait. A grade that replaced the hold (re-held at the
 * check, re-dated, sent back to `onFail`) went through a pause door, which
 * ended this Wait as replaced; the new hold brings its own Waits.
 * Still held on the SAME hold (the AI service's cache still refuses): judged
 * again after `AI_HOLD_RETRY_AFTER_S`, the hold-resume retry's delay. Filled
 * at boot by apps/api (`registerWaitEffect`), beside the regrader.
 */
export const regradeGateWaitEffect: WaitEffectOutside = {
  origins: [HOLD_WAIT_ORIGIN],
  leaseSeconds: AI_HOLD_RETRY_AFTER_S,
  async run({ wait, hold }) {
    if (!hold) return { status: "lost", outcomeCode: "left_pause" };
    const graded = await regradeCheckGateHold(hold);
    if (graded === "passed") return { status: "applied" };
    if (graded === "not_gate") {
      return { status: "lost", outcomeCode: "left_pause" };
    }
    const after = await currentHoldOf(db, wait);
    return after?.transitionId === hold.transitionId
      ? { status: "again", afterSeconds: AI_HOLD_RETRY_AFTER_S }
      : { status: "applied" };
  },
};

// ── A question's Wait (plan b4e8769a A7) ──────────────────────────────────

/** How a question closes when its Wait ends (the closer's input). */
export interface AskCloseInput {
  wait: WaitRecord;
  sessionId: string;
  /** The slot as it stands under the lock (the one the close retires). */
  slot: AskWaitSlot;
  close:
    | {
        /** Its `resolvesWhen` happened: retired `resolved`, with the receipt. */
        reason: "resolved";
        resolvedBy: {
          ref: string;
          /** The fact's own id; null when no recorded fact names one. */
          eventId: string | null;
          /** When the fact happened (the line's time), not when it closed. */
          at: string;
          waitId: string;
          to?: string;
        };
      }
    /** Nobody answered by its lapse: back to the agent, retired `lapsed`. */
    | { reason: "lapsed" };
  /** The fire's cause (`by: "wait"`), on the slot's owed → retired move. */
  cause: TransitionCause | null;
  now: Date;
}

export interface AskCloseResult {
  /** False: the question was no longer the person's (nothing written). */
  closed: boolean;
  /** What the close owes once the transaction commits (its room line). */
  afterCommit: () => Promise<void>;
}

/**
 * THE CLOSE OF A QUESTION (`close_ask`): the session's slot door, which lives
 * in @synap/api, filled at boot by apps/api (`registerAskCloser`, the
 * `registerReactionEffect` pattern). It writes IN the evaluator's
 * transaction (the executor it is handed), so the Wait's end and the
 * question's close commit together. Unfilled, a question's Wait is left
 * waiting and logged `effect_unavailable`: fail-closed, never a guess.
 */
export type AskCloser = (
  executor: unknown,
  input: AskCloseInput
) => Promise<AskCloseResult>;

let askCloser: AskCloser | null = null;

export function registerAskCloser(fn: AskCloser | null): void {
  askCloser = fn;
}

class QuestionMovedOn extends Error {
  constructor(readonly standing: "answered" | "closed" | "changed") {
    super(`the question moved on before its Wait ended (${standing})`);
  }
}

/**
 * Where the awaited thing landed, in one word, for the receipt and its line:
 * the proposal's decision, the thing's status, the PR's end, the job's
 * verdict, the answer. Undefined for a date, main or the AI.
 */
function metTo(met: WaitMet, facts: WaitFacts): string | undefined {
  switch (met.by) {
    case "decided":
      return facts.proposal?.status ?? undefined;
    case "moved":
    case "stands":
      return met.move.to;
    case "answered":
    case "ended":
      return met.by;
    case "fact": {
      const s = met.settled;
      if (s.by === "checks")
        return s.verdict === "green" ? "checks_green" : "checks_failed";
      if (s.by === "job") return s.verdict;
      if (s.by === "main_green") return undefined;
      return s.by;
    }
    case "moot":
      return met.reason;
    case "date":
    case "ai":
    case "template":
      return undefined;
  }
}

/** The last move of a subject that ENDED it (done or lost), off the log. */
async function lastEndingMove(
  subjectType: string,
  subjectId: string
): Promise<{ transitionId: string | null; at: Date | null } | null> {
  const moves = await listSubjectMoves(db, [{ subjectType, subjectId }]);
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i]!;
    if (m.category === "done" || m.category === "lost") {
      const t = Date.parse(String(m.recordedAt));
      return {
        transitionId: m.transitionId ?? null,
        at: Number.isFinite(t) ? new Date(t) : null,
      };
    }
  }
  return null;
}

/**
 * THE FACT a question's Wait closed on, for its receipt: the recorded fact's
 * own id and the time it HAPPENED (the decision's, the move's, the PR's), so
 * the line says when the thing happened, not when the close ran. Never the
 * question's own move. `sourceEventId` is the job's fact (a fan-out of that
 * very fact); without one (a birth check, the safety net) the fact is read
 * off the transition log (a proposal's decision, the answered slot's move,
 * the session's end), else the proposal's `reviewed_at`. Unknown → null.
 */
async function askFactOf(
  wait: Pick<WaitRecord, "untilRef">,
  met: WaitMet,
  facts: WaitFacts,
  sourceEventId: string | null
): Promise<{ eventId: string | null; at: Date | null }> {
  const id = (v: string | null | undefined) => (v && isUuid(v) ? v : null);
  switch (met.by) {
    case "date":
      return { eventId: null, at: met.at };
    case "ai":
    case "moot":
    case "template":
      return { eventId: id(sourceEventId), at: null };
    case "fact": {
      const row = met.eventId
        ? facts.factRows?.find((r) => r.id === met.eventId)
        : undefined;
      const t = row ? new Date(row.timestamp).getTime() : NaN;
      return {
        eventId: id(met.eventId) ?? id(sourceEventId),
        at: Number.isFinite(t) ? new Date(t) : null,
      };
    }
    case "moved":
    case "stands": {
      const t = Date.parse(String(met.move.recordedAt));
      return {
        eventId: id(met.move.transitionId) ?? id(sourceEventId),
        at: Number.isFinite(t) ? new Date(t) : null,
      };
    }
    case "decided":
    case "answered":
    case "ended": {
      const target = parseWaitUntil({ moves: wait.untilRef });
      if (target?.kind !== "wait") return { eventId: null, at: null };
      // The receipt is read by everybody in the session.
      if (await isPersonalRequestRef(wait.untilRef))
        return { eventId: null, at: null };
      const subject =
        target.ref.kind === "proposal"
          ? { type: "proposal", id: target.ref.proposalId }
          : { type: "slot", id: `${target.ref.sessionId}/${target.ref.slot}` };
      const move =
        (await lastEndingMove(subject.type, subject.id)) ??
        (met.by === "ended" && target.ref.kind === "answer"
          ? await lastEndingMove("focus_session", target.ref.sessionId)
          : null);
      let at = move?.at ?? null;
      if (
        !at &&
        target.ref.kind === "proposal" &&
        isUuid(target.ref.proposalId)
      ) {
        const [row] = await db
          .select({ reviewedAt: proposals.reviewedAt })
          .from(proposals)
          .where(eq(proposals.id, target.ref.proposalId))
          .limit(1);
        at = row?.reviewedAt ?? null;
      }
      return {
        eventId: id(sourceEventId) ?? id(move?.transitionId),
        at,
      };
    }
  }
}

/** An `until` that already happened, as a question door reads it. */
export interface UntilMetNow {
  /** Which rule said so. */
  by: WaitMet["by"];
  /** Where the awaited thing landed, in one word, when the rule names one. */
  to?: string;
  /** The recorded fact (an `events` / transition id) that met it, else null. */
  eventId: string | null;
  /** When it happened, when the fact says so (else null). */
  at: Date | null;
}

/**
 * Has this `until` already happened for its owner? THE question doors' birth
 * judgement (plan b4e8769a A7, birth policy): the SAME read
 * ({@link readWaitFacts}), the SAME rule (`waitMet`) and the SAME receipt
 * ({@link askFactOf}) a question's Wait gets on its first evaluation, run
 * BEFORE the question is filed, so a question whose fact is already there is
 * never put in front of the person. `since` is when the question would
 * become theirs (now). Null while it has not happened.
 */
export async function untilMetNow(
  input: {
    userId: string;
    untilRef: string;
    untilTo: string | null;
    since: Date;
  },
  now: Date = new Date()
): Promise<UntilMetNow | null> {
  const wait = { id: "birth", ...input };
  const facts = await readWaitFacts(wait, now);
  const met = waitMet(wait, facts);
  if (!met) return null;
  const fact = await askFactOf(wait, met, facts, null);
  const to = metTo(met, facts);
  return { by: met.by, ...(to ? { to } : {}), ...fact };
}

/**
 * Evaluate ONE question's Wait: judged against its question as it stands
 * (answered first → superseded; retired, done or handed back → cancelled;
 * another `resolvesWhen` → cancelled), then THE evaluator (`waitMet`), then
 * R2's chain guard, then the close, IN ONE TRANSACTION with the Wait's end,
 * under the session's row lock (the lock every slot door takes first, then
 * the Wait's, as the pause doors do). Its lapse: back to the agent.
 */
async function evaluateAskWait(
  wait: WaitRecord,
  input: {
    waitId: string;
    eventId: string | null;
    cause?: TransitionCause | null;
    why: Extract<WaitsJobData, { waitId: string }>["why"];
  },
  now: Date,
  hooks: { beforeFire?: () => Promise<void> },
  log: (outcome: WaitOutcome, extra?: Record<string, unknown>) => WaitOutcome
): Promise<WaitOutcome> {
  const endFor = async (
    standing: "answered" | "closed" | "changed",
    extra: Record<string, unknown> = {}
  ) => {
    const r = await endAskWait(db, wait, standing, now);
    return log(
      r.status !== "settled"
        ? "ended"
        : standing === "answered"
          ? "superseded"
          : "cancelled",
      { standing, ...extra }
    );
  };
  const session = await readAskWaitSession(db, wait);
  const standing = session
    ? askWaitStanding(wait, session.expectedOutputs)
    : "closed";
  if (standing !== "same") return endFor(standing);

  // A question with no `resolvesWhen` waits on its own answer only to lapse
  // (A6): no fact ever meets it (its answer is the standing above).
  const lapseOnly = isLapseOnlyAskWait(wait);
  const facts = lapseOnly ? { now } : await readWaitFacts(wait, now);
  const met = lapseOnly ? null : waitMet(wait, facts);
  const lapsing =
    !met &&
    input.why === "lapse" &&
    wait.lapsesAt != null &&
    wait.lapsesAt.getTime() <= now.getTime();
  if (!met && !lapsing) return log("waiting");
  const closer = askCloser;
  if (!closer) {
    return log("effect_unavailable", { effect: "close_ask" });
  }

  let cause: TransitionCause | null = null;
  let settledEventId: string | null = null;
  let fact: { eventId: string | null; at: Date | null } = {
    eventId: null,
    at: null,
  };
  if (met) {
    // R2's guard, as a hold's Wait takes it (see evaluateWait).
    const source = await sourceOf(input, met);
    if (!chainAllowsNextLink(source.cause)) {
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
    // The real fact (never the question's own move): its id names the
    // chain link and the receipt, its time is the line's.
    fact = await askFactOf(wait, met, facts, source.eventId);
    cause = waitFireCause(wait, fact.eventId, source.cause);
    settledEventId = settledEventIdOf(met, fact.eventId);
  }
  const to = met ? metTo(met, facts) : undefined;
  // A personal request is its person's alone: the receipt says that what the
  // question waited on happened, never which request or how it was decided.
  const unnamed = met !== null && (await isPersonalRequestRef(wait.untilRef));

  await hooks.beforeFire?.();
  let afterCommit: (() => Promise<void>) | null = null;
  try {
    await db.transaction(async (tx) => {
      const locked = await readAskWaitSession(tx, wait, { lock: true });
      const under = locked
        ? askWaitStanding(wait, locked.expectedOutputs)
        : "closed";
      if (under !== "same" || !locked) {
        throw new QuestionMovedOn(under === "same" ? "closed" : under);
      }
      const slot = askWaitSlotIn(wait, locked.expectedOutputs)!;
      const ended = met
        ? await fireWait(tx, { id: wait.id, settledEventId }, now)
        : await lapseWait(tx, { id: wait.id }, now);
      if (ended.status !== "settled") {
        throw new WaitEndedMeanwhile(
          ended.status === "conflict" ? ended.state : ended.status
        );
      }
      const done = await closer(tx, {
        wait,
        sessionId: locked.id,
        slot,
        close: met
          ? {
              reason: "resolved",
              resolvedBy: {
                ref: unnamed ? "proposal" : wait.untilRef,
                eventId: fact.eventId,
                at: (fact.at ?? now).toISOString(),
                waitId: wait.id,
                ...(to && !unnamed ? { to } : {}),
              },
            }
          : { reason: "lapsed" },
        cause,
        now,
      });
      if (!done.closed) throw new QuestionMovedOn("closed");
      afterCommit = done.afterCommit;
    });
  } catch (err) {
    if (err instanceof QuestionMovedOn) {
      return endFor(err.standing, { questionMovedBeforeClose: true });
    }
    if (err instanceof WaitEndedMeanwhile) {
      return log("ended", { state: err.state });
    }
    throw err;
  }
  await (afterCommit as (() => Promise<void>) | null)?.();
  return met
    ? log("fired", { by: met.by, depth: cause?.depth ?? null, to })
    : log("lapsed");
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
    const holds = await backfillHoldWaits(db, now);
    // A step's child runs (W5a): their settle is a Wait. One that already
    // ended is judged at once (its birth check), not at the safety net.
    const stageChildren = await backfillStageChildWaits(db, now);
    await sendEach(stageChildren.endedWaitIds, (id) => ({
      data: { waitId: id, eventId: null, why: "birth" },
      key: `wait:${id}:birth`,
      seconds: WAIT_FACT_DEDUP_SECONDS,
    }));
    return { holds, stageChildren };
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
  // An OBSERVATION a Wait may wait on (its `waitRef`: `pr:` / `main:` /
  // `job:`), too (plan c9b5b7ac D5a).
  observations: true,
  match: (payload) =>
    payload.observationType
      ? Boolean(payload.observationContext?.waitRef)
      : payload.action === "transition",
  async handler(payload, { boss }) {
    // The Waits on the observed fact's key, one job per fact.
    const waitRef = payload.observationContext?.waitRef;
    if (payload.observationType) {
      if (!waitRef) return;
      await boss.send(
        WAITS_QUEUE,
        {
          fanout: { refs: [waitRef] },
          eventId: payload.eventId ?? null,
          cause: null,
        } satisfies WaitsJobData,
        payload.eventId
          ? {
              singletonKey: `waits:fanout:${payload.eventId}`,
              singletonSeconds: WAIT_FACT_DEDUP_SECONDS,
            }
          : {}
      );
      return;
    }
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
    // A slot's move (`<session>/<slot>`): one answered, done or retired
    // (closed on its own, lapsed, withdrawn) ends the waits on its answer;
    // one that became the person's question has its own Wait judged now
    // against the facts already recorded (the question's birth check).
    const slotSession =
      payload.subjectType === "slot"
        ? (payload.subjectId.split("/")[0] ?? null)
        : null;
    const slotLeft =
      !!slotSession && (d.category === "done" || d.category === "lost");
    const slotAsked = !!slotSession && d.to === "owed";
    const answerSessionId = ended
      ? payload.subjectId
      : slotLeft
        ? slotSession
        : null;
    await boss.send(
      WAITS_QUEUE,
      {
        fanout: {
          // A thing's move, and a proposal's (`proposal:<id>` is its key too).
          refs: [`${payload.subjectType}:${payload.subjectId}`],
          ...(answerSessionId ? { answerSessionId } : {}),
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
    // The question's BIRTH CHECK: its own Waits, judged against the facts
    // already recorded. Its own move into `owed` is not the fact that may
    // close it, so this job carries no event and no cause: the evaluator
    // reads the real fact (`askFactOf`) for the receipt and the chain.
    if (slotAsked) {
      await boss.send(
        WAITS_QUEUE,
        {
          fanout: {
            subjects: [{ subjectType: "slot", subjectId: payload.subjectId }],
          },
          eventId: null,
          cause: null,
        } satisfies WaitsJobData,
        transitionId
          ? {
              singletonKey: `waits:birth:${transitionId}`,
              singletonSeconds: WAIT_FACT_DEDUP_SECONDS,
            }
          : {}
      );
    }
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
  registerWaitScheduler(scheduleWaitDueJobs);
}
