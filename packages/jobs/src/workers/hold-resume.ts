/**
 * HOLD RESUME (status-flow plan W4) — a paused thing goes back to the status
 * it left when what it waited on is over:
 *
 *   - `until.date`: the sweep (this queue with no data, sent by the waits sweeper as
 *     `waitless`, only for holds no Wait serves) resumes every
 *     current hold whose date has come;
 *   - `until.moves`: the reactor below sends this queue the transition of
 *     every move; the job resumes the holds that waited on that thing (and,
 *     with `until.to`, on it reaching that status or category). That send
 *     happens ONCE per move, so a lost one (a delivery that failed, a
 *     process without the reactor) or a pause recorded after the move is
 *     caught on the thing's recorded moves (`subjectHoldsMet`): when a pause
 *     on a thing is recorded (`pausedOn`, the reactor below) and on every
 *     sweep;
 *   - `until.moves` naming a DEV FACT (`pr:<owner/name>#<n>`,
 *     `main:<owner/name>`, `job:<name>`, plan P1.4): the delivery of an
 *     observation that may be it (api `record-observation.ts`, its
 *     `waitRef`) sends this queue `devFact` = that ref (this file's
 *     reactor), and the sweep re-checks every dev hold (a fact recorded
 *     while the queue was down, or before the pause). Either way the ONE
 *     rule decides (`holdSettled`, `@synap-core/types`) over the facts the
 *     hold's owner recorded.
 *   - `until.moves` = `ai:available`: the pod's pull of its AI availability
 *     (`cp-entitlement-sync`) wakes this queue (`wakeAiHolds`) when it sees
 *     AI come back and on every tick while AI holds wait and AI is
 *     available; the sweep re-checks every AI hold too. Met while the
 *     latest pull reads available, checked after the pause began
 *     (`aiHoldMet`, over the pod's own record: availability is the pod's).
 *   - A session's CHECK GATE hold (`check:<stage>`, on AI or on a dated
 *     retry) is RE-GRADED when it comes due, never only un-paused (the
 *     registered `AiHeldGateRegrader`): a pass moves on, a judge that still
 *     cannot run keeps it held, a real verdict holds it as the check's own
 *     hold. An AI hold still held is woken again once the AI service's
 *     entitlement cache has caught up (`AI_HOLD_RETRY_AFTER_S`).
 *   - `until.moves` naming a WAIT (`answer:<session>/<slot>`,
 *     `proposal:<id>`, plan 07f8a997 W1 part C): the answer door
 *     (`answerExpectedOutput`) sends this queue `waits` when an answer lands;
 *     the reactor below sends it on every proposal's transition (a decision,
 *     an expiry, a withdrawal) and when a pause that names a wait is recorded
 *     (the Inngest trap: an answer given BEFORE the wait began must still
 *     resume it, at once); the sweep re-checks every wait hold. Met = the slot of a session the hold's
 *     OWNER owns carries an answer, or that session ENDED (closed, cancelled,
 *     failed) without one — nobody will answer it now, so the wait is over,
 *     as a proposal's is when it expires — or the proposal (filed under a
 *     session the owner owns) is no longer pending (`waitHoldsMet`). A
 *     session's end sends `waits` for its slots (the reactor below).
 *
 * A passed `reviewBy` is NOT a move: it is a signal the watcher reads
 * (`CurrentHold.reviewDue`). The holds are read with the one helper
 * (`listHolds`, @synap/database); each resume is the SYSTEM's move through
 * the subject's own write — `applyStatusMove` for an entity, the goal's
 * `TrackRepository.transitionStatus`, `setSessionStatus` for a session — a
 * compare-and-set from the paused status, so a thing someone moved meanwhile
 * is left as it is. The resume executes a decision already made (the pause
 * and its `until` went through governance when they were filed), so it is
 * not governed again, like an approval replay.
 */
import {
  EventRepository,
  TrackRepository,
  and,
  applyStatusMove,
  asc,
  gte,
  lt,
  lte,
  healthSnapshots,
  podSettings,
  claimWait,
  readPodAiAvailability,
  db,
  desc,
  drizzleSql,
  eq,
  events,
  focusSessions,
  gt,
  inArray,
  isCheckGateHold as isCheckGateHoldOf,
  listHolds,
  listSubjectMoves,
  proposals,
  repoState,
  resolveStatusMoveTarget,
  setRunStatus,
  setSessionStatus,
  sql,
  waitingResumeWaitsOf,
  waits as waitsTable,
  type CurrentHold,
  type SQL,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import {
  dispatchLifecycleTransition,
  dispatchOwed,
  oweEvent,
  getBoss,
  registerReactor,
  type Reactor,
} from "@synap/events";
import { randomUUID } from "node:crypto";
import { settleParentAutomationRunFromChild } from "../utils/automation-parent-settle.js";
import { wakeWaits } from "./waits-wake.js";
import { DAY_MS, DURATIONS, HOUR_MS, windowMs } from "@synap-core/types/time";
import { createLogger } from "@synap-core/core";
import {
  CHECK_GATE_METADATA_KEY,
  type SessionStatus,
} from "@synap-core/types/focus-sessions";
import {
  holdWokenBy,
  holdDevMovesRef,
  parseHoldDevRef,
  parseHoldMovesRef,
  parseHoldWaitRef,
  HOLD_AI_MOVES,
  type HoldWaitRef,
  type TransitionCause,
} from "@synap-core/types/lifecycle";
import {
  answerWaitMet,
  proposalWaitMet,
  subjectWaitMet,
} from "@synap-core/types/waits";
import {
  DEV_LOOP_EVENT_TYPES,
  HOST_HEALTH_EVENT_TYPE,
  aiHoldMet,
  devboxJobWorkflow,
  holdReadsChecks,
  holdDevFactOf,
  holdSettled,
  type DevLoopEventRowLike,
  type HoldDevEventRef,
} from "@synap-core/types";
import type {
  PlaybookRunStatus,
  ProjectTrackStatus,
} from "@synap/database/schema";

const logger = createLogger({ module: "hold-resume" });

export const HOLD_RESUME_QUEUE = "hold-resume";

/**
 * The dedup window of a fact's sends to this queue (`singletonSeconds`). On a
 * STANDARD-policy queue, as this one is (`createAllQueues` gives none), a bare
 * `singletonKey` is unique under no index in pg-boss 10.4.2 (`src/plans.js`:
 * `job_i1`..`job_i3` are the short, singleton and stately policies); only
 * with `singletonSeconds` does the job carry `singleton_on` and `job_i4`
 * make (name, slot, key) unique, in every state but cancelled. Each key here
 * names ONE fact (a move's event id, an observation's id, an answer's
 * landing), so a send of the same key is a redelivery and one per window is
 * right. An hour (as the Waits' `WAIT_FACT_DEDUP_SECONDS`): a redelivery
 * comes from an outbox retry after a crash between the send and the settle,
 * minutes later. Residual, stated: the slot is aligned to the clock, so a
 * redelivery that crosses an hour boundary is a second job; the job is
 * idempotent (a resume is a compare-and-set from the paused status), so it
 * costs one read.
 */
export const HOLD_RESUME_FACT_DEDUP_SECONDS = 3600;

/** One job per fact: the send options of a fact's key (none without an id). */
export function holdResumeOnce(key: string | null | undefined): {
  singletonKey?: string;
  singletonSeconds?: number;
} {
  return key
    ? { singletonKey: key, singletonSeconds: HOLD_RESUME_FACT_DEDUP_SECONDS }
    : {};
}

/**
 * How long a check gate still held after AI came back waits before it is
 * graded again: the AI service caches a pod's entitlement for 120 s, so a
 * top-up can read "available" on the Control Plane while the judge is still
 * refused.
 */
export const AI_HOLD_RETRY_AFTER_S = 120;

/**
 * Wake the holds that wait on AI (`until: ai:available`): now, or after
 * `afterSeconds` (one delayed wake per window, however many ask for it).
 */
export async function wakeAiHolds(afterSeconds = 0): Promise<void> {
  // The Waits on AI too (Waits plan W2, the dual-run). A delayed wake is a
  // check gate's re-grade retry, which stays hold-resume's: only now.
  if (afterSeconds <= 0) {
    await wakeWaits({ refs: [HOLD_AI_MOVES] }, { eventId: null });
  }
  await getBoss().send(
    HOLD_RESUME_QUEUE,
    { devFact: HOLD_AI_MOVES } satisfies HoldResumeJobData,
    afterSeconds > 0
      ? {
          startAfter: afterSeconds,
          singletonKey: "hold-resume:ai-retry",
          singletonSeconds: afterSeconds,
        }
      : {}
  );
}
/**
 * What moved, when the job was sent by the reactor, or the dev fact that may
 * have landed, when the observation door sent it (both absent: the
 * sweep).
 *
 * THE SWEEP IS NO LONGER A CRON OF ITS OWN (push plan step 7, decision D4):
 * the one waits sweeper (`WAITS_TICK_CRON`, `workers/waits.ts`) is the only
 * schedule, and it sends this queue `{ waitless: true }`.
 */
export interface HoldResumeJobData {
  /**
   * The sweeper's send: sweep ONLY the holds no Wait serves (a bind refused
   * or failed). Every hold bound to a Wait is that Wait's alone, so a date
   * hold resumes once, at its time, never by two runs.
   */
  waitless?: true;
  awaiting?: {
    subjectType: string;
    subjectId: string;
    to: string;
    category: string;
  };
  /** A dev ref in its stored spelling (`holdDevMovesRef`): `pr:owner/name#12`. */
  devFact?: string;
  /**
   * An answer or a proposal decision landed, or a pause that waits on one was
   * recorded: re-check the wait holds (`answer:` / `proposal:`). Narrowed to
   * the ones naming that session's slots or that proposal when given.
   */
  waits?: { sessionId?: string; proposalId?: string };
  /**
   * A pause that waits on a thing's move was recorded: its `until.moves`
   * (`focus_session:<id>`, `entity:<id>`...). The holds on that thing are
   * decided now on its recorded moves, so a thing that already moved or ended
   * before the pause releases it at once.
   */
  pausedOn?: string;
}

/**
 * One wait on a dev fact, as its facts are read: the ref, whose facts (the
 * owner floor), since when, and the `to` it waits for. A hold and a Wait
 * (`workers/waits.ts`) read through the same reader.
 */
export interface FactReader {
  ref: HoldDevEventRef;
  userId: string;
  /** ISO: when the wait began. */
  since: string;
  to: string | null | undefined;
}

/**
 * The trust levels a hold, a Wait or a blocker release ACTS on. A fact stamps
 * its level on its row (`data.trust`, written by the pod, never the sender);
 * a row with no stamp (recorded before it existed) is `keyed`, as it always
 * was. An ALLOW-LIST, so a level this code does not know fails CLOSED: it
 * acts on nothing until someone teaches it.
 */
const ACTING_TRUST = ["keyed", "system"] as const;

/** The rows a hold may act on: a recorded level it trusts, or none recorded. */
export function notAsserted(data: SQL | typeof events.data): SQL {
  return drizzleSql`coalesce(${data}->>'trust', 'keyed') in (${drizzleSql.join(
    ACTING_TRUST.map((t) => drizzleSql`${t}`),
    drizzleSql`, `
  )})`;
}

/** The rows a hold does NOT act on (the other half of {@link notAsserted}). */
function unverifiedOnly(data: SQL | typeof events.data): SQL {
  return drizzleSql`not (${notAsserted(data)})`;
}

/** How {@link readFactRows} reads trust: the facts acted on, or the ones not. */
export type FactTrustRead = "acting" | "unverified";

/**
 * The facts the dev holds are decided on — ONE query per kind of ref, for
 * every hold at once (never one per hold: the sweep re-checks every
 * dev hold). Each hold then reads its own rows: its owner's, of its ref,
 * after its pause began where the ref is decided by the newest fact (a main,
 * a job). Returned per hold, in `held` order.
 *
 * Deliberately the OWNER floor (`events.userId = h.userId`), not the shared
 * `eventVisibleWhere` the PR fold reads with: a read shows a fact, a hold
 * ACTS on it (moves a status). Under the shared floor any workspace member's
 * key (an agent's included) could record a forged `dev.pr_merged` and resume
 * someone else's hold. The producers post under the owner's key, so the owner
 * floor loses no real fact. (`eventVisibleWhere` also lives in `@synap/api`,
 * which depends on this package.)
 *
 * Bounded: a PR's facts are the few its number names; a main's and a job's
 * are the NEWEST one per owner and repo (job) since the earliest pause that
 * waits on it — what the per-hold `limit 1` read before.
 */
export async function readFactRows(
  holds: ReadonlyArray<FactReader>,
  /**
   * Which trust the rows are read at. `acting` (the default): the facts a
   * hold, a Wait or a blocker release ACTS on. `unverified`: only the facts
   * it does NOT act on (`asserted`, or a level this reader does not know),
   * read to see what would have settled a hold had the fact been accepted
   * (`unverifiedFactSettlesHold`): never to resume anything.
   */
  read: FactTrustRead = "acting"
): Promise<DevLoopEventRowLike[][]> {
  // `id`: the fact's row, so the resume can name the event that ended it.
  const select = {
    id: events.id,
    userId: events.userId,
    type: events.type,
    timestamp: events.timestamp,
    data: events.data,
  };
  const repoOf = drizzleSql`lower(${events.data}->>'repo')`;
  // TRUST (connected sources, slice 2): THE one reader every hold, Wait and
  // blocker release goes through, so the gate is here once (`notAsserted`).
  const trusted = (data: SQL | typeof events.data) =>
    read === "acting" ? notAsserted(data) : unverifiedOnly(data);
  const prs = holds.flatMap(({ ref, userId }) =>
    ref.kind === "pr"
      ? [{ user: userId, repo: ref.repo.toLowerCase(), number: ref.number }]
      : []
  );
  // Only a hold on the PR's checks verdict (or on it settling: checks red,
  // merged or closed) reads its CI runs: a merged or closed hold reads
  // exactly the PR facts it read before.
  const onChecks = (r: FactReader) => holdReadsChecks(r.to ?? undefined);
  const prChecks = holds.flatMap((r) =>
    r.ref.kind === "pr" && onChecks(r)
      ? [
          {
            user: r.userId,
            repo: r.ref.repo.toLowerCase(),
            number: r.ref.number,
            since: r.since,
          },
        ]
      : []
  );
  const mains = holds.flatMap(({ ref, userId, since }) =>
    ref.kind === "main"
      ? [{ user: userId, repo: ref.repo.toLowerCase(), since }]
      : []
  );
  const jobs = holds.flatMap(({ ref, userId, since }) =>
    ref.kind === "job"
      ? [
          {
            user: userId,
            workflow: devboxJobWorkflow(ref.name),
            since,
          },
        ]
      : []
  );
  const hosts = holds.flatMap(({ ref, userId, since }) =>
    ref.kind === "host" ? [{ user: userId, host: ref.name, since }] : []
  );
  const earliest = (xs: ReadonlyArray<{ since: string }>) =>
    new Date(Math.min(...xs.map((x) => Date.parse(x.since))));
  const tuples = (rows: ReadonlyArray<ReadonlyArray<string>>) =>
    drizzleSql.join(
      rows.map(
        (r) =>
          drizzleSql`(${drizzleSql.join(
            r.map((v) => drizzleSql`${v}::text`),
            drizzleSql`, `
          )})`
      ),
      drizzleSql`, `
    );
  type Row = DevLoopEventRowLike & { userId: string };
  // The window of a main's read, whichever way it reads (the log, or the
  // projection joined to it): one spelling.
  const mainWindow = () => ({
    types: [DEV_LOOP_EVENT_TYPES.repoSnapshot],
    since: earliest(mains),
  });
  const [prRows, mainRows, jobRows, prCheckRows, hostRows] = await Promise.all([
    prs.length
      ? db
          .select(select)
          .from(events)
          .where(
            and(
              inArray(events.type, [
                DEV_LOOP_EVENT_TYPES.prOpened,
                DEV_LOOP_EVENT_TYPES.prMerged,
                DEV_LOOP_EVENT_TYPES.prClosed,
              ]),
              drizzleSql`(${events.userId}, ${repoOf}, ${events.data}->>'number') in (${tuples(
                prs.map((p) => [p.user, p.repo, String(p.number)])
              )})`,
              trusted(events.data)
            )
          )
      : Promise.resolve([] as Row[]),
    // A main: the newest snapshot per owner and repo, off its projection
    // (`repo_state`, 0548: the newest per repo, writer, space and session)
    // joined to its event by (id, timestamp) after the earliest pause: the
    // newest of an owner's keys is the owner's newest snapshot, as the log
    // answers (MEASURED on the founder's pod, 19 Dec 2026, read-only, two
    // repos over 3 days: the log scan 177-441 ms, the join 0.16 ms).
    mains.length && read === "unverified"
      ? // The projection holds ACTING snapshots only (0559): an asserted
        // snapshot is not in it. Read the newest unverified one off the log,
        // bounded in time as every events read is (`readEvents`).
        readEvents(mainWindow(), (ev) =>
          db
            .selectDistinctOn(
              [ev.c.userId, drizzleSql`lower(${ev.c.data}->>'repo')`],
              select
            )
            .from(ev.from)
            .where(
              and(
                ev.where,
                drizzleSql`(${ev.c.userId}, lower(${ev.c.data}->>'repo')) in (${tuples(
                  mains.map((m) => [m.user, m.repo])
                )})`,
                gt(ev.c.timestamp, earliest(mains)),
                trusted(ev.c.data)
              )
            )
            .orderBy(
              ev.c.userId,
              drizzleSql`lower(${ev.c.data}->>'repo')`,
              desc(ev.c.timestamp),
              desc(ev.c.id)
            )
        )
      : mains.length
        ? readEvents(mainWindow(), (ev) =>
            db
              .selectDistinctOn([repoState.userId, repoState.repo], select)
              .from(repoState)
              .innerJoin(
                ev.from,
                and(
                  eq(ev.c.id, repoState.eventId),
                  eq(ev.c.timestamp, repoState.eventAt)
                )
              )
              .where(
                and(
                  ev.where,
                  drizzleSql`(${repoState.userId}, ${repoState.repo}) in (${tuples(
                    mains.map((m) => [m.user, m.repo])
                  )})`,
                  gt(ev.c.timestamp, earliest(mains)),
                  trusted(ev.c.data)
                )
              )
              .orderBy(
                repoState.userId,
                repoState.repo,
                desc(ev.c.timestamp),
                desc(ev.c.id)
              )
          )
        : Promise.resolve([] as Row[]),
    jobs.length
      ? db
          .selectDistinctOn(
            [events.userId, drizzleSql`${events.data}->>'workflow'`],
            select
          )
          .from(events)
          .where(
            and(
              eq(events.type, DEV_LOOP_EVENT_TYPES.ciFinished),
              drizzleSql`(${events.userId}, ${events.data}->>'workflow') in (${tuples(
                jobs.map((j) => [j.user, j.workflow])
              )})`,
              gt(events.timestamp, earliest(jobs)),
              trusted(events.data)
            )
          )
          .orderBy(
            events.userId,
            drizzleSql`${events.data}->>'workflow'`,
            desc(events.timestamp)
          )
      : Promise.resolve([] as Row[]),
    prChecks.length
      ? db
          .select(select)
          .from(events)
          .where(
            and(
              eq(events.type, DEV_LOOP_EVENT_TYPES.ciFinished),
              drizzleSql`(${events.userId}, ${repoOf}, ${events.data}->>'pr') in (${tuples(
                prChecks.map((p) => [p.user, p.repo, String(p.number)])
              )})`,
              gt(events.timestamp, earliest(prChecks)),
              trusted(events.data)
            )
          )
      : Promise.resolve([] as Row[]),
    // A host: the newest HEALTHY reading per owner and host since the earliest
    // pause. Only healthy rows: a host that fell sick again before the sweep
    // ran must not hide the recovery a waiter wants.
    hosts.length
      ? db
          .selectDistinctOn(
            [events.userId, drizzleSql`${events.data}->>'host'`],
            select
          )
          .from(events)
          .where(
            and(
              eq(events.type, HOST_HEALTH_EVENT_TYPE),
              drizzleSql`(${events.userId}, ${events.data}->>'host') in (${tuples(
                hosts.map((h) => [h.user, h.host])
              )})`,
              drizzleSql`${events.data}->>'healthy' = 'true'`,
              gt(events.timestamp, earliest(hosts)),
              trusted(events.data)
            )
          )
          .orderBy(
            events.userId,
            drizzleSql`${events.data}->>'host'`,
            desc(events.timestamp)
          )
      : Promise.resolve([] as Row[]),
  ]);
  const data = (r: Row) => (r.data ?? {}) as Record<string, unknown>;
  const after = (r: Row, since: string) =>
    new Date(r.timestamp).getTime() > Date.parse(since);
  return holds.map((h) => {
    const { ref } = h;
    const mine = (r: Row) => r.userId === h.userId;
    switch (ref.kind) {
      case "pr": {
        const repo = ref.repo.toLowerCase();
        const facts = (prRows as Row[]).filter(
          (r) =>
            mine(r) &&
            String(data(r).repo ?? "").toLowerCase() === repo &&
            data(r).number === ref.number
        );
        if (!onChecks(h)) return facts;
        return [
          ...facts,
          ...(prCheckRows as Row[]).filter(
            (r) =>
              mine(r) &&
              String(data(r).repo ?? "").toLowerCase() === repo &&
              data(r).pr === ref.number &&
              after(r, h.since)
          ),
        ];
      }
      case "main": {
        const repo = ref.repo.toLowerCase();
        return (mainRows as Row[]).filter(
          (r) =>
            mine(r) &&
            String(data(r).repo ?? "").toLowerCase() === repo &&
            after(r, h.since)
        );
      }
      case "job": {
        const workflow = devboxJobWorkflow(ref.name);
        return (jobRows as Row[]).filter(
          (r) => mine(r) && data(r).workflow === workflow && after(r, h.since)
        );
      }
      case "host":
        return (hostRows as Row[]).filter(
          (r) => mine(r) && data(r).host === ref.name && after(r, h.since)
        );
    }
  });
}

/**
 * The dev holds whose fact is in, with the ref each waited on. An AI hold
 * (`ai:available`) is flagged `ai`: what it waited on is the pod's own
 * availability record, and a check gate held on it is re-graded.
 */
async function devHoldsMet(
  held: readonly CurrentHold[],
  read: FactTrustRead = "acting"
): Promise<
  Array<{
    h: CurrentHold;
    moves: string;
    ai?: true;
  }>
> {
  const ai: CurrentHold[] = [];
  const dev = held.flatMap((h) => {
    const until = h.hold.until;
    if (!until || !("moves" in until)) return [];
    const ref = parseHoldDevRef(until.moves);
    if (!ref) return [];
    if (ref.kind === "ai") {
      ai.push(h);
      return [];
    }
    // One pause whose start does not parse is one bad row: skipped and
    // logged, never a failed read of every other dev hold.
    if (Number.isNaN(Date.parse(h.hold.since))) {
      logger.warn(
        {
          subjectType: h.subjectType,
          subjectId: h.subjectId,
          since: h.hold.since,
        },
        "dev hold: its pause start does not parse — this hold is skipped, the others resume"
      );
      return [];
    }
    return [{ h, ref, until, moves: until.moves }];
  });
  const [rows, latest] = await Promise.all([
    dev.length > 0
      ? readFactRows(
          dev.map(({ h, ref, until }) => ({
            ref,
            userId: h.userId,
            since: h.hold.since,
            to: until.to,
          })),
          read
        )
      : Promise.resolve([]),
    ai.length > 0
      ? readPodAiAvailability().then((r) => r.availability)
      : Promise.resolve(null),
  ]);
  return [
    ...dev.flatMap(({ h, ref, until, moves }, i) => {
      const settled = holdSettled(ref, until, h.hold.since, rows[i]!);
      return settled ? [{ h, moves }] : [];
    }),
    ...ai.flatMap((h) =>
      aiHoldMet(h.hold.since, latest)
        ? [{ h, moves: HOLD_AI_MOVES, ai: true as const }]
        : []
    ),
  ];
}

/**
 * Would the facts the pod holds as UNVERIFIED (`asserted`) have settled a
 * hold, a Wait or a blocker's release that waits on this fact's ref? The
 * question a source with only a shared secret raises: its fact is recorded,
 * nothing acts on it (`readFactRows` reads only trusted rows), and a person is
 * asked to accept it only when accepting would move something.
 *
 * Reads the same rows, owner floor and rule as the resume (`devHoldsMet`, a
 * Wait's `readWaitFacts`, `holdSettled`), at the other trust. It resumes and
 * fires nothing. A fact no hold can wait on (`holdDevFactOf` null) is `false`.
 */
export async function unverifiedFactHold(
  fact: { userId: string; type: string; data: unknown },
  now: Date = new Date()
): Promise<string | null> {
  const moves = holdDevFactOf(fact.type, fact.data);
  const ref = moves ? parseHoldDevRef(moves) : null;
  if (!moves || !ref || ref.kind === "ai") return null;
  // The subject a hold awaits is the ref's kind and the rest of its one
  // spelling: no second reading of the ref by hand.
  const held = (
    await listHolds(
      db,
      {
        awaiting: {
          subjectType: ref.kind,
          subjectId: holdDevMovesRef(ref).slice(ref.kind.length + 1),
        },
      },
      now
    )
  ).filter((h) => h.userId === fact.userId);
  if (held.length > 0 && (await devHoldsMet(held, "unverified")).length > 0) {
    return moves;
  }
  const waiting = await db
    .select({
      userId: waitsTable.userId,
      since: waitsTable.since,
      untilTo: waitsTable.untilTo,
    })
    .from(waitsTable)
    .where(
      and(
        eq(waitsTable.state, "waiting"),
        eq(waitsTable.untilRef, moves),
        eq(waitsTable.userId, fact.userId)
      )
    );
  if (waiting.length === 0) return null;
  const rows = await readFactRows(
    waiting.map((w) => ({
      ref,
      userId: w.userId,
      since: w.since.toISOString(),
      to: w.untilTo,
    })),
    "unverified"
  );
  return waiting.some((w, k) =>
    holdSettled(ref, { to: w.untilTo }, w.since.toISOString(), rows[k] ?? [])
  )
    ? moves
    : null;
}

/** Would an unverified fact have settled a hold or a Wait? (`unverifiedFactHold`.) */
export async function unverifiedFactSettlesHold(
  fact: { userId: string; type: string; data: unknown },
  now: Date = new Date()
): Promise<boolean> {
  return (await unverifiedFactHold(fact, now)) !== null;
}

/** Does a wait hold name this trigger's session or proposal (none named: every one)? */
function waitNamed(
  ref: HoldWaitRef,
  on: NonNullable<HoldResumeJobData["waits"]>
): boolean {
  if (!on.sessionId && !on.proposalId) return true;
  return ref.kind === "answer"
    ? ref.sessionId === on.sessionId?.toLowerCase()
    : ref.proposalId === on.proposalId?.toLowerCase();
}

/**
 * The wait holds that are met — ONE read per kind for every hold at once.
 * The OWNER floor, as for dev facts: a hold acts, so only the hold owner's own
 * session's answer, or a proposal filed under a session the owner owns, may
 * resume it (the door refused any other when the hold was set; this read
 * would not see it either).
 */
async function waitHoldsMet(
  held: readonly CurrentHold[],
  on: NonNullable<HoldResumeJobData["waits"]> = {}
): Promise<Array<{ h: CurrentHold; moves: string; ended?: true }>> {
  const waits = held.flatMap((h) => {
    const until = h.hold.until;
    if (!until || !("moves" in until)) return [];
    const ref = parseHoldWaitRef(until.moves);
    return ref && waitNamed(ref, on) ? [{ h, ref, moves: until.moves }] : [];
  });
  if (waits.length === 0) return [];
  const sessionIds = [
    ...new Set(
      waits.flatMap(({ ref }) => (ref.kind === "answer" ? [ref.sessionId] : []))
    ),
  ];
  const proposalIds = [
    ...new Set(
      waits.flatMap(({ ref }) =>
        ref.kind === "proposal" ? [ref.proposalId] : []
      )
    ),
  ];
  const [sessionRows, proposalRows] = await Promise.all([
    sessionIds.length
      ? db
          .select({
            id: focusSessions.id,
            userId: focusSessions.userId,
            status: focusSessions.status,
            expectedOutputs: focusSessions.expectedOutputs,
          })
          .from(focusSessions)
          .where(inArray(focusSessions.id, sessionIds))
      : Promise.resolve([]),
    proposalIds.length
      ? db
          .select({
            id: proposals.id,
            status: proposals.status,
            ownerId: focusSessions.userId,
          })
          .from(proposals)
          .innerJoin(focusSessions, eq(focusSessions.id, proposals.sessionId))
          .where(inArray(proposals.id, proposalIds))
      : Promise.resolve([]),
  ]);
  const sessions = new Map(sessionRows.map((r) => [r.id, r]));
  const decided = new Map(proposalRows.map((r) => [r.id, r]));
  return waits.flatMap(({ h, ref, moves }) => {
    // THE rules a Wait's evaluator calls too (`@synap-core/types/waits`).
    if (ref.kind === "answer") {
      const by = answerWaitMet(ref.slot, h.userId, sessions.get(ref.sessionId));
      if (by === "answered") return [{ h, moves }];
      // The asking session ended without the answer: the wait is over (an
      // orchestrator closed before its plan-approval never strands the
      // sessions it held).
      return by === "ended" ? [{ h, moves, ended: true as const }] : [];
    }
    return proposalWaitMet(h.userId, decided.get(ref.proposalId))
      ? [{ h, moves }]
      : [];
  });
}

/**
 * The holds on a THING's move (`until.moves` = `entity:<id>`,
 * `focus_session:<id>`..., `parseHoldMovesRef`) that its RECORDED moves
 * already satisfy — the safety net under the reactor's one `awaiting` send,
 * which a lost delivery, a process without the reactor or a pause recorded
 * after the move never sends again. Decided on the transition log, never on
 * the thing's current status alone, with the reactor's own rule
 * (`holdWokenBy`: any move, or one landing on `until.to` as a status or a
 * category). Met when:
 *  - a move of the thing recorded after the pause began wakes the hold;
 *  - or the thing already stands where the hold waits for it (its latest
 *    move lands on `until.to`) or, with no `to`, has ENDED (done or lost):
 *    it will not move for this hold again, as a wait on a session that
 *    ended without its answer is over.
 * One read for every hold at once. A failed read throws (the sweep surfaces
 * it as a failed job and runs again); it is never "nothing to resume".
 */
async function subjectHoldsMet(
  held: readonly CurrentHold[]
): Promise<Array<{ h: CurrentHold; reason: string }>> {
  const holds = held.flatMap((h) => {
    const until = h.hold.until;
    if (!until || !("moves" in until)) return [];
    const ref = parseHoldMovesRef(until.moves);
    if (!ref) return [];
    if (Number.isNaN(Date.parse(h.hold.since))) {
      logger.warn(
        {
          subjectType: h.subjectType,
          subjectId: h.subjectId,
          since: h.hold.since,
        },
        "hold on a move: its pause start does not parse — this hold is skipped, the others resume"
      );
      return [];
    }
    return [{ h, until, ref }];
  });
  if (holds.length === 0) return [];
  const moves = await listSubjectMoves(
    db,
    holds.map(({ ref }) => ref)
  );
  const byThing = new Map<string, typeof moves>();
  for (const m of moves) {
    const key = `${m.subjectType}:${m.subjectId}`;
    byThing.set(key, [...(byThing.get(key) ?? []), m]);
  }
  return holds.flatMap(({ h, until, ref }) => {
    const log = byThing.get(`${ref.subjectType}:${ref.subjectId}`) ?? [];
    // THE rule a Wait's evaluator calls too (`@synap-core/types/waits`).
    const met = subjectWaitMet(until, h.hold.since, log);
    if (!met) return [];
    return [
      {
        h,
        reason:
          met.by === "moved"
            ? `What it waited on (${until.moves}) moved to ${met.move.to}.`
            : `What it waited on (${until.moves}) was already ${met.move.to}.`,
      },
    ];
  });
}

// ── THE SWITCH-OFF (W-off, founder decision F3) ───────────────────────────

/**
 * THE ASK: a POD SETTING (`pod_settings.settings.holdResumeEvaluation`),
 * read at runtime, never an env var (founder, 29 Nov 2026: behaviour is
 * configurable without reloading the backend; tripwire `env-config`). `off`
 * (any case, spaces trimmed) asks hold-resume's evaluation to stop; anything
 * else, or no row, keeps it.
 */
export const HOLD_RESUME_EVALUATION_SETTING = "holdResumeEvaluation";
/**
 * The pod health metric that counts the live holds no Wait can resume
 * (api `services/health/metrics/work/holds-without-wait.ts`).
 */
export const HOLDS_WITHOUT_WAIT_METRIC = "work.holds_without_wait";
/** How long that count must have read 0 before the switch-off takes. */
export const HOLD_RESUME_OFF_CLEAN_DAYS = DURATIONS.holdResumeOffClean.days;
/**
 * The longest gap allowed between two readings (and from the newest to now):
 * the metric is read daily, every 24 h and at most one 15-minute tick late;
 * a longer silence is a gap, and a gap is not a 0.
 */
export const HOLD_RESUME_OFF_MAX_GAP_HOURS =
  DURATIONS.holdResumeOffMaxGap.hours;
/** How long one process keeps the switch's answer. */
const SWITCH_CACHE_MS = windowMs("holdResumeSwitchCache");

export interface HoldResumeSwitch {
  off: boolean;
  /**
   * Why, as a code a screen words in its own language: `not_asked`;
   * `too_young` (the metric has no reading before the clean window);
   * `gap` (a silence longer than the allowed gap); `not_zero` (a reading
   * in the window was not 0, or could not be measured); `clean` (off).
   */
  code: "clean" | "gap" | "not_asked" | "not_zero" | "too_young";
  /** Why, in words (logged when the switch-off was asked and refused). */
  reason: string;
}

/** The pod setting's `off`, in any case ("OFF" too), spaces trimmed. */
export function holdResumeOffAsked(
  setting: string | null | undefined
): boolean {
  return setting?.trim().toLowerCase() === "off";
}

/**
 * The pod setting {@link HOLD_RESUME_EVALUATION_SETTING}, or null (no row,
 * not a string). A read that fails answers null: the evaluation stays ON
 * (fail closed).
 */
export async function readHoldResumeEvaluation(): Promise<string | null> {
  try {
    const [row] = await db
      .select({ settings: podSettings.settings })
      .from(podSettings)
      .orderBy(asc(podSettings.createdAt))
      .limit(1);
    const value = row?.settings?.[HOLD_RESUME_EVALUATION_SETTING];
    return typeof value === "string" ? value : null;
  } catch (err) {
    logger.warn(
      { err },
      "hold-resume: the evaluation setting could not be read — it stays on"
    );
    return null;
  }
}

/**
 * IS HOLD-RESUME'S EVALUATION OFF? Only when BOTH hold:
 *  1. it was asked: the pod setting {@link HOLD_RESUME_EVALUATION_SETTING}
 *     is `off` (set by the pod's owner, read at runtime);
 *  2. the pod's own record says no paused thing lacked a Wait for
 *     {@link HOLD_RESUME_OFF_CLEAN_DAYS} days: the health metric
 *     {@link HOLDS_WITHOUT_WAIT_METRIC} was read before that window began,
 *     the window has NO GAP (no two readings, nor the newest and now, more
 *     than {@link HOLD_RESUME_OFF_MAX_GAP_HOURS} apart), and every reading in
 *     it is exactly 0.
 * FAIL CLOSED: no reading, a gap, a reading that could not be measured
 * (`null`) or any reading above 0 keeps it ON. So it cannot take before the
 * rule is met, however early it is asked, and a hold that loses its Wait
 * afterwards turns it back on by itself (its next reading is not 0). While
 * off, the Waits resume every hold bound to one; hold-resume still resumes a
 * hold that has NO Wait (`hold.waitId` null: a bind refused or failed), so a
 * hold that loses its Wait after the switch is never stranded until the next
 * daily reading turns it back on. Its queue and wakes stay; its sweep is no
 * cron of its own (decision D4): the waits sweeper sends `{ waitless: true }`,
 * which skips this evaluation and resumes only the holds no Wait serves.
 */
export async function holdResumeSwitch(
  now: Date = new Date(),
  /** The pod setting's value; omitted, it is read (`readHoldResumeEvaluation`). */
  setting?: string | null
): Promise<HoldResumeSwitch> {
  const asked =
    setting === undefined ? await readHoldResumeEvaluation() : setting;
  if (!holdResumeOffAsked(asked)) {
    return {
      off: false,
      code: "not_asked",
      reason: "the switch-off was not asked",
    };
  }
  const since = new Date(now.getTime() - HOLD_RESUME_OFF_CLEAN_DAYS * DAY_MS);
  const maxGapMs = HOLD_RESUME_OFF_MAX_GAP_HOURS * HOUR_MS;
  // The last reading before the window, then every reading in it.
  const [before] = await db
    .select({ at: healthSnapshots.at })
    .from(healthSnapshots)
    .where(
      and(
        eq(healthSnapshots.metricKey, HOLDS_WITHOUT_WAIT_METRIC),
        lt(healthSnapshots.at, since)
      )
    )
    .orderBy(desc(healthSnapshots.at))
    .limit(1);
  if (!before) {
    return {
      off: false,
      code: "too_young",
      reason: `${HOLDS_WITHOUT_WAIT_METRIC} has not been read for ${HOLD_RESUME_OFF_CLEAN_DAYS} days yet`,
    };
  }
  const recent = await db
    .select({ value: healthSnapshots.value, at: healthSnapshots.at })
    .from(healthSnapshots)
    .where(
      and(
        eq(healthSnapshots.metricKey, HOLDS_WITHOUT_WAIT_METRIC),
        gte(healthSnapshots.at, since),
        lte(healthSnapshots.at, now)
      )
    )
    .orderBy(asc(healthSnapshots.at));
  const times = [before.at, ...recent.map((r) => r.at), now].map((t) =>
    t.getTime()
  );
  for (let i = 1; i < times.length; i++) {
    if (times[i]! - times[i - 1]! > maxGapMs) {
      return {
        off: false,
        code: "gap",
        reason: `${HOLDS_WITHOUT_WAIT_METRIC} was not read for more than ${HOLD_RESUME_OFF_MAX_GAP_HOURS} hours in the last ${HOLD_RESUME_OFF_CLEAN_DAYS} days (a gap is not a 0)`,
      };
    }
  }
  const notZero = recent.filter((r) => r.value !== 0).length;
  if (notZero > 0) {
    return {
      off: false,
      code: "not_zero",
      reason: `${notZero} reading(s) of ${HOLDS_WITHOUT_WAIT_METRIC} in ${HOLD_RESUME_OFF_CLEAN_DAYS} days were not 0`,
    };
  }
  return {
    off: true,
    code: "clean",
    reason: `no paused thing lacked a Wait for ${HOLD_RESUME_OFF_CLEAN_DAYS} days`,
  };
}

let switchCache: { until: number; value: HoldResumeSwitch } | null = null;

/** The switch, kept {@link SWITCH_CACHE_MS} per process (a job reads it). */
async function cachedHoldResumeSwitch(now: Date): Promise<HoldResumeSwitch> {
  if (switchCache && switchCache.until > Date.now()) return switchCache.value;
  const setting = await readHoldResumeEvaluation();
  const value = await holdResumeSwitch(now, setting);
  switchCache = { until: Date.now() + SWITCH_CACHE_MS, value };
  if (holdResumeOffAsked(setting)) {
    if (value.off) {
      logger.info(
        { reason: value.reason },
        "hold-resume evaluation is OFF: the Waits resume holds"
      );
    } else {
      logger.warn(
        { reason: value.reason },
        "hold-resume evaluation was asked off and stays ON"
      );
    }
  }
  return value;
}

/** Tests only: forget the cached switch. */
export function resetHoldResumeSwitchForTests(): void {
  switchCache = null;
}

export async function handleHoldResume(
  data: HoldResumeJobData = {},
  now: Date = new Date()
): Promise<{ resumed: number; skipped: number }> {
  // W-off: once switched off (and only once its rule is met), the Waits
  // resume every hold bound to one; this job resumes only the holds that
  // have NO Wait (below), so none is stranded.
  const evaluationOff =
    data.waitless === true || (await cachedHoldResumeSwitch(now)).off;
  const moved = data.awaiting;
  const devFact = data.devFact ? parseHoldDevRef(data.devFact) : null;
  // The job's clock, read at each claim: `now` moved on by the time this job
  // has run. A sweep that grades several gates (seconds per judge call) never
  // takes a claim already run out, which would let a Wait's own job grade
  // the same gate in parallel (review of #1952).
  const startedMs = Date.now();
  const clock = () => new Date(now.getTime() + (Date.now() - startedMs));
  let held: Array<{
    h: CurrentHold;
    reason: string;
    ai?: true;
  }>;
  let sweepFailure: unknown = null;
  if (moved) {
    held = (await listHolds(db, { awaiting: moved }, now))
      // A WAIT (`proposal:<id>`, `answer:…`) is resumed only by the wait
      // check, which re-reads the owner floor: a proposal's own transition
      // names the same ref, and sends that check instead.
      .filter(
        (h) => !isWaitHold(h.hold.until) && holdWokenBy(h.hold.until, moved)
      )
      .map((h) => ({
        h,
        reason: `What it waited on (${moved.subjectType}:${moved.subjectId}) moved to ${moved.to}.`,
      }));
  } else if (data.waits) {
    held = (
      await waitHoldsMet(
        await listHolds(db, { awaitingWaitRefs: true }, now),
        data.waits
      )
    ).map(({ h, moves, ended }) => ({ h, reason: waitReason(moves, ended) }));
  } else if (data.pausedOn) {
    const ref = parseHoldMovesRef(data.pausedOn);
    held = ref
      ? await subjectHoldsMet(await listHolds(db, { awaiting: ref }, now))
      : [];
  } else if (data.devFact) {
    const i = data.devFact.indexOf(":");
    held = devFact
      ? (
          await devHoldsMet(
            await listHolds(
              db,
              {
                awaiting: {
                  subjectType: data.devFact.slice(0, i),
                  subjectId: data.devFact.slice(i + 1),
                },
              },
              now
            )
          )
        ).map(({ h, moves, ai }) => ({
          h,
          reason: devFactReason(moves),
          ...(ai ? { ai } : {}),
        }))
      : [];
  } else {
    const [dated, dev, waits, things] = await Promise.allSettled([
      listHolds(db, { resumeDueBy: now }, now),
      listHolds(db, { awaitingDevFacts: true }, now).then(devHoldsMet),
      listHolds(db, { awaitingWaitRefs: true }, now).then((held) =>
        waitHoldsMet(held)
      ),
      // The safety net under the reactor's one send per move: a hold on a
      // thing whose move was never seen is decided on the log here.
      listHolds(db, { awaitingSubjects: true }, now).then(subjectHoldsMet),
    ]);
    if (things.status === "rejected") {
      // Never "nothing to resume": the job fails once the others ran, so
      // pg-boss records it and runs it again.
      sweepFailure = things.reason;
      logger.error(
        { err: things.reason },
        "hold on a move: read failed — the sweep fails and runs again"
      );
    }
    if (waits.status === "rejected") {
      logger.warn(
        { err: waits.reason },
        "wait hold read failed — retried on the next tick"
      );
    }
    // The date holds never wait on the dev half: a failed dev-fact read is
    // logged and retried on the next tick, and the due dates still resume.
    if (dev.status === "rejected") {
      logger.warn(
        { err: dev.reason },
        "dev-fact hold read failed — retried on the next tick"
      );
    }
    if (dated.status === "rejected") throw dated.reason;
    held = [
      ...dated.value.map((h) => ({
        h,
        reason: `Its hold ran until ${(h.hold.until as { date: string }).date}.`,
      })),
      ...(dev.status === "fulfilled" ? dev.value : []).map(
        ({ h, moves, ai }) => ({
          h,
          reason: devFactReason(moves),
          ...(ai ? { ai } : {}),
        })
      ),
      ...(waits.status === "fulfilled" ? waits.value : []).map(
        ({ h, moves, ended }) => ({ h, reason: waitReason(moves, ended) })
      ),
      ...(things.status === "fulfilled" ? things.value : []),
    ];
  }
  // A hold that carries no `waitId` (recorded before W2 and backfilled, or
  // bound late) may still be served by a Wait: found by the evaluator's own
  // match, one indexed read for all of them.
  const servedBy = await waitingResumeWaitsOf(
    db,
    held.filter(({ h }) => !h.hold.waitId).map(({ h }) => h)
  );
  const waitOf = (h: CurrentHold): string | null =>
    h.hold.waitId ?? servedBy.get(h.transitionId)?.id ?? null;
  if (evaluationOff) {
    // A hold with NO live Wait (its bind was refused or failed, or it lost
    // it) has nothing else to resume it: hold-resume keeps it until the next
    // reading turns the switch back on. Every other hold is its Wait's.
    held = held.filter(({ h }) => waitOf(h) == null);
  }
  const woken = Boolean(moved || data.devFact || data.waits || data.pausedOn);
  let resumed = 0;
  let failure: unknown = null;
  let aiStillHeld = false;
  for (const { h, reason, ai } of held) {
    try {
      // A check gate's own hold is never un-paused here: only its check
      // passing releases it (a stale session's included: it is left as is).
      if (isCheckGateHold(h)) {
        // ONE runner (W-off-a): the hold's Wait grades it too
        // (`regrade_gate`), so the judge runs only for whoever claims that
        // Wait; another claim still running leaves it to its holder. The
        // claim holds until the AI service's cache could have caught up (the
        // retry's delay), counted from the claim itself. The Wait is the
        // hold's `waitId`, or the one found for a hold that carries none; a
        // hold with no Wait at all is graded as before.
        const waitId = waitOf(h);
        if (waitId) {
          const claimAt = clock();
          const claim = await claimWait(
            db,
            {
              id: waitId,
              until: new Date(claimAt.getTime() + AI_HOLD_RETRY_AFTER_S * 1000),
            },
            claimAt
          );
          if (claim.status === "leased") continue;
          // The Wait ended after this job listed the hold (it passed, the
          // gate was re-held, or a door ended it): the listed hold may be
          // stale. Grade only when that very hold still stands; else the
          // judge (a paid call) would grade whatever gate the session is at
          // now (review of #1952).
          if (claim.status !== "claimed") {
            const [still] = await listHolds(
              db,
              {
                subjects: [
                  {
                    subjectType: h.subjectType,
                    subjectId: h.subjectId,
                    facetId: h.facetId,
                  },
                ],
              },
              claimAt
            );
            if (still?.transitionId !== h.transitionId) continue;
          }
        }
        const graded = await regradeCheckGateHold(h);
        if (graded === "passed") resumed++;
        if (graded === "held" && ai) aiStillHeld = true;
        continue;
      }
      if (await resumeHold(h, reason)) resumed++;
    } catch (err) {
      failure = err;
      logger.warn(
        { err, subjectType: h.subjectType, subjectId: h.subjectId },
        woken
          ? "hold resume failed — the job is retried"
          : "hold resume failed — retried on the next tick"
      );
    }
  }
  // AI is back by the pull but the judge still could not run: the AI
  // service's entitlement cache lags a top-up. Graded again once it caught up.
  if (aiStillHeld) await wakeAiHolds(AI_HOLD_RETRY_AFTER_S);
  // A move happens once: a failed wake is retried by pg-boss (what already
  // resumed is no longer held, so a retry never moves it twice). The
  // sweep needs no retry: the next tick finds the hold still due.
  if (woken && failure) throw failure;
  if (held.length > 0) {
    logger.info(
      {
        resumed,
        skipped: held.length - resumed,
        by: moved
          ? "move"
          : data.devFact
            ? "dev_fact"
            : data.waits
              ? "wait"
              : data.pausedOn
                ? "paused_on"
                : "sweep",
      },
      "Resumed held things"
    );
  }
  if (sweepFailure) throw sweepFailure;
  return { resumed, skipped: held.length - resumed };
}

/**
 * What the api's check gate does when the hold its AI judge left comes due
 * (AI is back, or its retry date came; `regradeAiHeldGate`, api
 * `focus-sessions/ai-held-gate.ts`): it grades the stage again, and a pass
 * moves on. `not_gate` = the session no longer stands paused at that gate
 * (closed, staled, moved): nothing is done. A hold on `ai:available` that is
 * not a check gate's (an agent's own pause) resumes like any hold. `@synap/api` depends on this package, so apps/api
 * fills the slot at boot (`registerAiHeldGateRegrader`, as
 * `registerHoldResumeFollowUp`).
 */
export type AiHeldGateRegrader = (held: {
  sessionId: string;
  userId: string;
  /** What the hold that came due waited on: the same wait still held is kept. */
  until: CurrentHold["hold"]["until"];
}) => Promise<"not_gate" | "passed" | "held">;

let aiHeldGateRegrader: AiHeldGateRegrader | null = null;

export function registerAiHeldGateRegrader(fn: AiHeldGateRegrader): void {
  aiHeldGateRegrader = fn;
}

/** The hold a session's check gate records (`check:<stage>`): the one rule, shared with its Wait. */
function isCheckGateHold(h: CurrentHold): boolean {
  return isCheckGateHoldOf(h.subjectType, h.hold);
}

/**
 * Grade a check gate's hold again through the api's slot (above): THE call
 * hold-resume and a check gate's Wait (`regrade_gate`, workers/waits.ts)
 * share. Each claims the hold's Wait first (`claimWait`), so the dual-run
 * runs the judge once.
 */
export async function regradeCheckGateHold(
  h: CurrentHold
): Promise<"not_gate" | "passed" | "held"> {
  if (!aiHeldGateRegrader) {
    // Never fall back to a bare resume: that would walk a check gate whose
    // check never passed. The hold stays; the next sweep tries again.
    logger.warn(
      { sessionId: h.subjectId },
      "AI held gate regrader not registered — apps/api must call registerAiHeldGateRegrader() at boot"
    );
    return "held";
  }
  return aiHeldGateRegrader({
    sessionId: h.subjectId,
    userId: h.userId,
    until: h.hold.until,
  });
}

function devFactReason(moves: string): string {
  return `What it waited on (${moves}) is in.`;
}

function waitReason(moves: string, ended?: boolean): string {
  if (ended) return `What it waited on (${moves}) ended without an answer.`;
  return parseHoldWaitRef(moves)?.kind === "answer"
    ? `The person answered what it waited on (${moves}).`
    : `What it waited on (${moves}) was decided.`;
}

function isWaitHold(until: CurrentHold["hold"]["until"]): boolean {
  return (
    until != null && "moves" in until && parseHoldWaitRef(until.moves) != null
  );
}

/** Move one held thing back to the status its pause began from; false when it did not move. */
async function resumeHold(h: CurrentHold, reason: string): Promise<boolean> {
  const done = await resumeHeldThing(db, h, reason);
  await done.afterCommit();
  return done.moved;
}

/** A database or an open transaction: the resume nests in the caller's. */
type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * THE RESUME of a held thing (status-flow W4), shared by hold-resume and a
 * hold's Wait (Waits plan W2, `workers/waits.ts`): back to the status its
 * pause began from, as the SYSTEM, through the subject's own write (a
 * compare-and-set from the paused status it stands in, so a thing someone
 * moved meanwhile is left as it is). Runs in `executor` (a Wait's fire runs
 * it in the transaction that also fires the Wait); what must happen only once
 * the move committed (its delivery, the api's follow-up, a goal's emit, a
 * parent run's settle) is returned as `afterCommit`, never run here.
 *
 * `cause`: the move that caused this resume (a Wait firing: `by: "wait"`),
 * stamped on the resume's transition so the chain's depth carries.
 */
export async function resumeHeldThing(
  executor: Executor,
  h: CurrentHold,
  reason: string,
  opts: { cause?: TransitionCause | null } = {}
): Promise<{ moved: boolean; afterCommit: () => Promise<void> }> {
  const { cause } = opts;
  const none = { moved: false, afterCommit: async () => {} };
  const to = h.hold.resumeTo;
  // A pause recorded before anyone knew where it came from has nowhere to go.
  if (!to) return none;
  // The doors take the pod's database; a transaction is one at run time (a
  // nested call opens a savepoint).
  const tx = executor as typeof db;
  switch (h.subjectType) {
    case "entity": {
      const resolved = await resolveStatusMoveTarget(tx, {
        entityId: h.subjectId,
        facetId: h.facetId,
        workspaceId: h.workspaceId,
      });
      if (!resolved.ok) return none;
      const result = await applyStatusMove(tx, {
        target: resolved.target,
        expectedFrom: h.status,
        to,
        actor: { kind: "system", userId: h.userId },
        strict: true,
        reason,
        lensWorkspaceId: h.workspaceId,
        ...(cause ? { cause } : {}),
      });
      if (result.status !== "moved") return none;
      return {
        moved: true,
        afterCommit: async () => {
          await dispatchLifecycleTransition(result.transition.transitionId);
        },
      };
    }
    case "track": {
      // The goal's door emits its own receipt once its transaction ends: in a
      // Wait's fire that is before the outer commit (said in workers/waits.ts).
      // The fact's id and time, shared by that receipt (the repository's
      // echo) and the owed fact below: the delivery adopts the echo as the
      // fact's ONE `events` row instead of appending a second (as #1967).
      const statusFact = { id: randomUUID(), at: new Date() };
      const row = await new TrackRepository(
        tx,
        new EventRepository(sql)
      ).transitionStatus(
        h.subjectId,
        {
          from: h.status as ProjectTrackStatus,
          to: to as ProjectTrackStatus,
          // A resumed goal is held by nothing (as `applyTrackStatus`).
          dropMetadataKey: CHECK_GATE_METADATA_KEY,
          actor: { kind: "system" },
          reason,
          ...(cause ? { cause } : {}),
        },
        h.userId,
        statusFact
      );
      if (!row) return none;
      // The goal loop reads a goal's status moves off this fact. Owed IN the
      // move's transaction (durable-events E2, FULL; the Wait's fire's own
      // when a Wait resumes it), so it commits with the move or not at all,
      // then delivered once the move committed: its `events` row, then every
      // reactor, once (a lost dispatch is the sweeper's).
      const owed = await oweEvent(tx, {
        id: statusFact.id,
        at: statusFact.at,
        subjectType: "track",
        action: "update",
        subjectId: row.id,
        userId: h.userId,
        workspaceId: h.workspaceId,
        data: {
          trackId: row.id,
          projectId: row.projectId,
          fromStatus: h.status,
          toStatus: to,
        },
        ...(cause ? { cause } : {}),
        delivery: "full",
      });
      return {
        moved: true,
        afterCommit: async () => {
          try {
            await followUp(h, to);
          } finally {
            await dispatchOwed(owed);
          }
        },
      };
    }
    case "focus_session": {
      const { rows, transitions } = await setSessionStatus(tx, {
        sessionId: h.subjectId,
        from: h.status as SessionStatus,
        to: to as SessionStatus,
        actor: { kind: "system" },
        reason,
        // Resuming is activity: the idle clock starts again.
        set: { updatedAt: new Date() },
        ...(cause ? { cause } : {}),
      });
      return {
        moved: rows.length > 0,
        afterCommit: async () => {
          for (const t of transitions) {
            await dispatchLifecycleTransition(t.transitionId);
          }
          if (rows.length > 0) await followUp(h, to);
        },
      };
    }
    case "playbook_run": {
      // A run's own door. A run's pause resumes to where it was (live, as a
      // rule); a run that a pause leaves into a verdict settles its parent
      // like every terminal writer (tripwire playbook-run-terminal-settles-parent).
      const { rows, transitions } = await setRunStatus(tx, {
        runId: h.subjectId,
        from: h.status as PlaybookRunStatus,
        to: to as PlaybookRunStatus,
        actor: { kind: "system" },
        reason,
        ...(cause ? { cause } : {}),
      });
      return {
        moved: rows.length > 0,
        afterCommit: async () => {
          for (const t of transitions) {
            await dispatchLifecycleTransition(t.transitionId);
          }
          if (
            transitions.some(
              (t) => t.category === "done" || t.category === "lost"
            )
          ) {
            await settleParentAutomationRunFromChild({
              playbookRunId: h.subjectId,
            });
          }
        },
      };
    }
    // A proposal, a slot or a link never pauses: nothing of theirs is held.
    case "proposal":
    case "slot":
    case "link":
      return none;
  }
}

/**
 * What the api's own doors do after the same move (a goal's judgement
 * notices, `refreshGoalJudgements`; a stale session's runs back to running,
 * as `reviveStaleSession`; a step's tools checked again). The holder a hold
 * asked to wake is woken by the hold's wake Wait (`wake_session`), never by
 * this slot. `@synap/api` depends on `@synap/jobs`, so it fills this slot at
 * boot (apps/api), the pattern of `registerSessionCloser`.
 */
export type HoldResumeFollowUp = (resumed: {
  subjectType: CurrentHold["subjectType"];
  subjectId: string;
  userId: string;
  from: string;
  to: string;
}) => Promise<void>;

let holdResumeFollowUp: HoldResumeFollowUp | null = null;

export function registerHoldResumeFollowUp(fn: HoldResumeFollowUp): void {
  holdResumeFollowUp = fn;
}

async function followUp(h: CurrentHold, to: string): Promise<void> {
  if (!holdResumeFollowUp) {
    logger.warn(
      { subjectType: h.subjectType, subjectId: h.subjectId },
      "hold resume follow-up not registered — apps/api must call registerHoldResumeFollowUp() at boot"
    );
    return;
  }
  await holdResumeFollowUp({
    subjectType: h.subjectType,
    subjectId: h.subjectId,
    userId: h.userId,
    from: h.status,
    to,
  });
}

/**
 * Every transition is a move a hold may be waiting on: sent to the queue
 * (off the emit path), where the job reads the holds that wait on it.
 */
export const holdResumeReactor: Reactor = {
  id: "hold-resume",
  // An OBSERVATION a pause may wait on (`until.moves` = `pr:` / `main:` /
  // `job:`, its `waitRef`), too (plan c9b5b7ac D5a).
  observations: true,
  match: (payload) =>
    payload.observationType
      ? Boolean(payload.observationContext?.waitRef)
      : payload.action === "transition",
  async handler(payload, { boss }) {
    // The holds that name the observed fact: re-checked now, rather than at
    // the hourly sweep.
    const waitRef = payload.observationContext?.waitRef;
    if (payload.observationType) {
      if (!waitRef) return;
      await boss.send(
        HOLD_RESUME_QUEUE,
        { devFact: waitRef } satisfies HoldResumeJobData,
        holdResumeOnce(payload.eventId && `hold-resume:${payload.eventId}`)
      );
      return;
    }
    const d = payload.data ?? {};
    if (typeof d.to !== "string" || typeof d.category !== "string") return;
    // A pause that waits on an answer or a proposal: checked NOW, so one that
    // landed before the wait began resumes it at once (the Inngest trap).
    const until = (d.hold as { until?: unknown } | null | undefined)?.until;
    const movesRef =
      until && typeof until === "object" && "moves" in until
        ? String((until as { moves: unknown }).moves)
        : null;
    const waitsOn = movesRef ? parseHoldWaitRef(movesRef) : null;
    const pausedOn = movesRef ? parseHoldMovesRef(movesRef) : null;
    // A session ENDED: the holds that wait on one of its slots
    // (`answer:<id>/…`) are checked now — an end without the answer is over.
    if (
      payload.subjectType === "focus_session" &&
      (d.category === "done" || d.category === "lost")
    ) {
      await boss.send(
        HOLD_RESUME_QUEUE,
        {
          waits: { sessionId: payload.subjectId },
        } satisfies HoldResumeJobData,
        holdResumeOnce(
          payload.eventId && `hold-resume:ended:${payload.eventId}`
        )
      );
    }
    // A proposal moved: the holds that wait on it as a WAIT (`proposal:<id>`)
    // are checked now, through the owner-floored wait read, whatever moved it
    // (an expiry, a withdrawal, an approval).
    if (payload.subjectType === "proposal") {
      await boss.send(
        HOLD_RESUME_QUEUE,
        {
          waits: { proposalId: payload.subjectId },
        } satisfies HoldResumeJobData,
        holdResumeOnce(
          payload.eventId && `hold-resume:proposal:${payload.eventId}`
        )
      );
    }
    if (d.category === "paused" && waitsOn) {
      await boss.send(
        HOLD_RESUME_QUEUE,
        {
          waits:
            waitsOn.kind === "answer"
              ? { sessionId: waitsOn.sessionId }
              : { proposalId: waitsOn.proposalId },
        } satisfies HoldResumeJobData,
        holdResumeOnce(payload.eventId && `hold-resume:wait:${payload.eventId}`)
      );
    }
    // A pause that waits on a THING's move: decided now on that thing's
    // recorded moves, so a thing that already moved or ended before the pause
    // (or while its delivery was lost) releases it at once.
    if (d.category === "paused" && pausedOn) {
      await boss.send(
        HOLD_RESUME_QUEUE,
        {
          pausedOn: `${pausedOn.subjectType}:${pausedOn.subjectId}`,
        } satisfies HoldResumeJobData,
        holdResumeOnce(
          payload.eventId && `hold-resume:paused-on:${payload.eventId}`
        )
      );
    }
    await boss.send(
      HOLD_RESUME_QUEUE,
      {
        awaiting: {
          subjectType: payload.subjectType,
          subjectId: payload.subjectId,
          to: d.to,
          category: d.category,
        },
      } satisfies HoldResumeJobData,
      // A redelivered transition is one wake, not two.
      holdResumeOnce(payload.eventId && `hold-resume:${payload.eventId}`)
    );
  },
};

let registered = false;

/**
 * Register the reactor. Called by apps/api's side-effect-reactors starter, in
 * EVERY process role: the reactor runs where the move is appended, and an
 * API-only process appends moves too. Idempotent.
 */
export function registerHoldResumeReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(holdResumeReactor);
}
