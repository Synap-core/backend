/**
 * HOLDS WRITE WAITS (Waits plan W2, decision W1 "hybrid"): a hold stays the
 * pause's description (`on`, `ref`, `reason`, recorded in the transition that
 * entered the pause), and its CONDITION becomes `waits` rows. A hold with an
 * `until` makes TWO Waits (lead decision, 10 Dec 2026: the review must never
 * end the resume, so a PR merging after the 14-day review still resumes):
 *
 *  1. THE RESUME WAIT: `until` = the hold's `until` (the one grammar,
 *     `waitUntilOf`); `then: resume` (a session's CHECK GATE hold,
 *     `check:<stage>`, is re-graded, never only un-paused: `regrade_gate`).
 *     No `reviewBy` lapse: a safety lapse {@link HOLD_RESUME_SAFETY_LAPSE_DAYS}
 *     after `since`, whose `onLapse` says "still waiting" and ends it (no Wait
 *     without a lapse);
 *  2. THE REVIEW WAIT, when the hold has a `reviewBy`: `until
 *     date:<reviewBy>`, `then: notify` (`signal: review_due`). It fires once,
 *     at review time; the resume Wait goes on waiting.
 *  3. THE WAKE WAIT, when a session's hold asked to wake its agent (`wake`,
 *     wave "One wake door"): `until focus_session:<id>` reaches `active`,
 *     `then: wake_session` (the api's handler calls `wakeSessionHolder` under
 *     the key `hold-resume-wake:<transition that recorded the hold>`). Its own
 *     origin ({@link HOLD_WAKE_WAIT_ORIGIN}): it fires when the pause has
 *     ENDED, which a hold's Wait reads as `left_pause`. The same safety lapse
 *     as the resume Wait, nothing on its lapse. Durable: a crash after the
 *     resume commits leaves it waiting, and the next fact or the safety net
 *     fires it (the resume follow-up's wake was at most once).
 *
 * All: `since` = the hold's `since` (the look-back reads facts against it),
 * `origin` = `hold` (the wake Wait: `hold_wake`), owner = the move's person; a
 * role's pause is its own (`subject_part` = `facet:<id>`). A hold with NO
 * `until` makes no Wait at all: nothing resumes it, and its review stays the
 * status watcher's (which reads `reviewBy` off the hold, as today), so a
 * reaper's `stale` writes no row.
 *
 * {@link bindHoldWaits} runs inside every pause door's transaction, just
 * before the transitions are owed (`applyStatusMove`, `setSessionStatus`,
 * `setRunStatus`, `TrackRepository.transitionStatus`), and stamps both ids on
 * the hold (`RecordedHold.waitId`, `reviewWaitId`): the pause and its Waits
 * commit together, or neither does. A hold carried by a `paused → paused`
 * move keeps its Waits.
 *
 * What a Wait does NOT need from the doors: leaving the pause. The evaluator
 * (`@synap/jobs` `workers/waits.ts`) reads the subject's CURRENT hold before
 * it acts ({@link holdStillWaits}); a pause that ended, or a hold replaced by
 * another, ends the Wait `superseded` / `cancelled` there, and the minute
 * tick's safety net looks at every waiting Wait. So a move out of a pause
 * reads and writes nothing here.
 *
 * Writes go through the one door (`waits-service.ts`, tripwire
 * `wait-one-door`); this module only reads `waits` and calls the door.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createLogger } from "@synap-core/core";
import type {
  AnyTransitionPayload,
  RecordedHold,
  TransitionCause,
  TransitionSubjectType,
} from "@synap-core/types/lifecycle";
import { isUuid } from "@synap-core/types/property-render";
import {
  isWaitOnlySubjectType,
  repairHoldUntil,
  waitUntilOf,
  type WaitEffect,
  type WaitRecord,
} from "@synap-core/types/waits";
import type * as schema from "../../schema/index.js";
import { waits } from "../../schema/waits.js";
import { entities } from "../../schema/entities.js";
import { entityFacets } from "../../schema/entity-facets.js";
import { focusSessions } from "../../schema/focus-sessions.js";
import { playbookRuns } from "../../schema/playbook-runs.js";
import { projectTracks } from "../../schema/project-tracks.js";
import { listHolds, type CurrentHold } from "../lifecycle/holds.js";
import {
  cancelWait,
  createWait,
  waitRecordOf,
  type CreateWaitInput,
} from "./waits-service.js";

const logger = createLogger({ module: "hold-waits" });

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const DAY_MS = 86_400_000;

/** The `origin` of every Wait a hold makes, but its wake. */
export const HOLD_WAIT_ORIGIN = "hold";

/**
 * The `origin` of a hold's WAKE Wait (see the header): judged by its effect,
 * never against the hold, since it fires once the pause is over.
 */
export const HOLD_WAKE_WAIT_ORIGIN = "hold_wake";

/** The key a hold's wake runs under: one resume of one pause, one wake. */
export function holdWakeKey(holdTransitionId: string): string {
  return `hold-resume-wake:${holdTransitionId}`;
}

/** Does this hold ask to wake the agent working its session (`hold.wake`)? */
function holdWakes(
  subjectType: string,
  hold: Pick<RecordedHold, "wake">
): boolean {
  return subjectType === "focus_session" && hold.wake === true;
}

/**
 * How long a resume Wait waits before it says "still waiting" and ends: a
 * DEFAULT (lead decision, 10 Dec 2026), listed in the PR for the founder to
 * change. Only the Wait ends; the pause and its hold stand.
 */
export const HOLD_RESUME_SAFETY_LAPSE_DAYS = 90;

/** What the review Wait does at `reviewBy` (plan decision W4). */
export const HOLD_REVIEW_SIGNAL: WaitEffect = {
  kind: "notify",
  params: { signal: "review_due" },
};

/** What the resume Wait does at its safety lapse. */
export const HOLD_STILL_WAITING_SIGNAL: WaitEffect = {
  kind: "notify",
  params: { signal: "still_waiting" },
};

/** The hold a session's check gate records (`check:<stage>`, api stage-gate.ts). */
export function isCheckGateHold(
  subjectType: string,
  hold: Pick<RecordedHold, "ref">
): boolean {
  return subjectType === "focus_session" && /^check:/.test(hold.ref ?? "");
}

/** A held thing, as a Wait names it. */
export interface HoldWaitSubject {
  subjectType: TransitionSubjectType;
  subjectId: string;
  /** A role's lifecycle lives on its facet: its pause is its own Wait. */
  facetId?: string | null;
  /** The person the pause's move was attributed to (the Wait's owner). */
  userId: string;
  workspaceId: string | null;
  cause?: TransitionCause | null;
  /** The transition that recorded the hold: its wake's key. */
  holdTransitionId?: string | null;
}

/** A role's pause waits as a part of its entity (`subject_part`). */
export function holdWaitPart(
  facetId: string | null | undefined
): string | null {
  return facetId ? `facet:${facetId}` : null;
}

/** The Waits one hold makes (see the header). */
export interface HoldWaitInputs {
  resume: CreateWaitInput;
  review: CreateWaitInput | null;
  /** A session's hold with `wake` (and the transition that recorded it). */
  wake: CreateWaitInput | null;
}

const validDate = (iso: string | null | undefined): Date | null => {
  if (!iso) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at;
};

/**
 * The Waits a hold makes, or null when it makes none (no `until`). Pure: the
 * one mapping the doors, the backfill and the evaluator's match share.
 *
 * A hold stored in a spelling the Wait's rule refuses is REPAIRED here
 * (W-off-c): its `until` re-spelled (`repairHoldUntil`: what it waits for
 * kept, a `to` that does not apply dropped...), a workspace id that is not a
 * uuid left out. So the doors, the backfill (which then binds a hold that
 * failed before) and the standing match all read the same Wait. A hold with
 * no repair still makes its input, which the door refuses (`invalid`):
 * counted by the health metric `work.holds_without_wait`.
 */
export function holdWaitInputs(
  subject: HoldWaitSubject,
  hold: RecordedHold
): HoldWaitInputs | null {
  if (!hold.until) return null;
  const until = repairHoldUntil(hold.until, { dateRef: true }) ?? hold.until;
  const since = new Date(hold.since);
  const base = {
    userId: subject.userId,
    workspaceId:
      subject.workspaceId && isUuid(subject.workspaceId)
        ? subject.workspaceId
        : null,
    subjectType: subject.subjectType,
    subjectId: subject.subjectId,
    subjectPart: holdWaitPart(subject.facetId),
    since,
    cause: subject.cause ?? null,
    origin: HOLD_WAIT_ORIGIN,
  };
  const reviewBy = validDate(hold.reviewBy);
  const safetyLapse = new Date(
    since.getTime() + HOLD_RESUME_SAFETY_LAPSE_DAYS * DAY_MS
  );
  return {
    resume: {
      ...base,
      until,
      then: {
        kind: isCheckGateHold(subject.subjectType, hold)
          ? "regrade_gate"
          : "resume",
      },
      lapsesAt: safetyLapse,
      onLapse: HOLD_STILL_WAITING_SIGNAL,
    },
    review: reviewBy
      ? {
          ...base,
          until: { date: reviewBy.toISOString() },
          then: HOLD_REVIEW_SIGNAL,
          lapsesAt: null,
          onLapse: null,
        }
      : null,
    wake:
      subject.holdTransitionId && holdWakes(subject.subjectType, hold)
        ? {
            ...base,
            origin: HOLD_WAKE_WAIT_ORIGIN,
            until: {
              moves: `focus_session:${subject.subjectId}`,
              to: "active",
            },
            then: {
              kind: "wake_session",
              params: {
                idempotencyKey: holdWakeKey(subject.holdTransitionId),
                // What the woken agent is told it waited on, and what the
                // handler reads to say what ended a dev hold.
                hold: {
                  on: hold.on,
                  ref: hold.ref ?? null,
                  reason: hold.reason ?? null,
                  until,
                  since: hold.since,
                },
              },
            },
            lapsesAt: safetyLapse,
            onLapse: null,
          }
        : null,
  };
}

const sameTime = (a: Date | null, b: Date | null | undefined) =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);

/**
 * Is this Wait the one this input makes (same until, effect, since, lapse,
 * and operation key: a re-hold keeps `since` and `until` but is another
 * pause's wake)?
 */
function waitIsInput(wait: WaitRecord, input: CreateWaitInput): boolean {
  const until = waitUntilOf(input.until);
  return (
    until != null &&
    wait.untilRef === until.ref &&
    wait.untilTo === until.to &&
    wait.then.kind === input.then.kind &&
    wait.then.params?.idempotencyKey === input.then.params?.idempotencyKey &&
    sameTime(wait.since, input.since) &&
    sameTime(wait.lapsesAt, input.lapsesAt)
  );
}

/**
 * Where a hold's Wait stands against the subject's CURRENT hold (read by the
 * caller with `listHolds`): `same` = the pause it was made for still stands
 * (its id is on the hold, or, for a hold recorded before W2, it is one of the
 * Waits that hold makes: same `until`, effect and `since`); `replaced` = the
 * thing is paused on ANOTHER hold; `gone` = the thing is no longer paused.
 */
export function holdStillWaits(
  current: Pick<CurrentHold, "hold" | "subjectType"> | null | undefined,
  wait: Pick<
    WaitRecord,
    "id" | "untilRef" | "untilTo" | "since" | "then" | "subjectType"
  >
): "same" | "replaced" | "gone" {
  if (!current) return "gone";
  const hold = current.hold;
  if (hold.waitId || hold.reviewWaitId) {
    return hold.waitId === wait.id || hold.reviewWaitId === wait.id
      ? "same"
      : "replaced";
  }
  const made = holdWaitInputs(
    {
      subjectType: current.subjectType,
      subjectId: "",
      userId: "",
      workspaceId: null,
    },
    hold
  );
  const inputs = made ? [made.resume, made.review] : [];
  return inputs.some((input) => {
    if (!input || input.then.kind !== wait.then.kind) return false;
    const until = waitUntilOf(input.until);
    return (
      until != null &&
      until.ref === wait.untilRef &&
      until.to === wait.untilTo &&
      sameTime(wait.since, input.since)
    );
  })
    ? "same"
    : "replaced";
}

/** The subject's current hold, the one a hold's Wait is judged against. */
export async function currentHoldOf(
  db: Db | Tx,
  wait: Pick<WaitRecord, "subjectType" | "subjectId" | "subjectPart">
): Promise<CurrentHold | null> {
  // What only waits (an automation, an observation) is never paused on a hold.
  if (isWaitOnlySubjectType(wait.subjectType)) return null;
  const facetId = wait.subjectPart?.startsWith("facet:")
    ? wait.subjectPart.slice("facet:".length)
    : null;
  const [h] = await listHolds(db, {
    subjects: [
      { subjectType: wait.subjectType, subjectId: wait.subjectId, facetId },
    ],
  });
  return h ?? null;
}

interface Bound {
  /** The resume Wait's id and the review Wait's, when bound. */
  waitId: string | null;
  reviewWaitId: string | null;
  /** The wake Wait's id (not stamped on the hold: judged by its effect). */
  wake: string | null;
  created: number;
  /** Waits that already stood (any state: an ended review is not raised twice). */
  existed: number;
  invalid: string[];
}

/**
 * Bind ONE hold to its Waits, inside the caller's transaction. `known` is
 * the subject's hold Waits in ANY state, read by the caller in one query:
 *  - a Wait this very hold already has (same until, effect, since and lapse;
 *    a `paused → paused` move carrying a hold recorded before W2, or a second
 *    backfill run) is kept, even when it already ended;
 *  - a WAITING hold Wait of an earlier pause of the same thing no longer
 *    describes the pause: cancelled (`hold_replaced`);
 *  - else each is created.
 */
async function bindOne(
  tx: Db | Tx,
  subject: HoldWaitSubject,
  hold: RecordedHold,
  known: readonly WaitRecord[],
  now: Date
): Promise<Bound | null> {
  const made = holdWaitInputs(subject, hold);
  if (!made) return null;
  const part = holdWaitPart(subject.facetId);
  const mine = known.filter(
    (w) =>
      w.subjectType === subject.subjectType &&
      w.subjectId === subject.subjectId &&
      w.subjectPart === part
  );
  const bound: Bound = {
    waitId: null,
    reviewWaitId: null,
    wake: null,
    created: 0,
    existed: 0,
    invalid: [],
  };
  const kept = new Set<string>();
  const plan: Array<["waitId" | "reviewWaitId" | "wake", CreateWaitInput]> = [
    ["waitId", made.resume],
  ];
  if (made.review) plan.push(["reviewWaitId", made.review]);
  if (made.wake) plan.push(["wake", made.wake]);
  const same = new Map<string, WaitRecord>();
  for (const [key, input] of plan) {
    const hit =
      mine.find((w) => w.state === "waiting" && waitIsInput(w, input)) ??
      mine.find((w) => waitIsInput(w, input));
    if (hit) {
      same.set(key, hit);
      kept.add(hit.id);
    }
  }
  for (const w of mine) {
    if (kept.has(w.id) || w.state !== "waiting") continue;
    await cancelWait(tx, { id: w.id, outcomeCode: "hold_replaced" }, now);
  }
  for (const [key, input] of plan) {
    const hit = same.get(key);
    if (hit) {
      bound[key] = hit.id;
      bound.existed++;
      continue;
    }
    const r = await createWait(tx, input, now);
    switch (r.status) {
      case "created":
        bound[key] = r.wait.id;
        bound.created++;
        break;
      case "exists":
        // Another pause door made it between our read and our insert (the
        // subject's row lock makes that a bug, not a race): its Wait stands.
        bound[key] = r.wait.id;
        bound.existed++;
        break;
      case "invalid":
        bound.invalid.push(r.message);
        break;
    }
  }
  return bound;
}

/**
 * A hold a door already bound (its Waits' ids are on it) that asks to wake:
 * only its missing wake Wait is made (a pause bound before the wake Wait
 * existed). Its other Waits are never read again here, so a live resume Wait
 * is never cancelled by a re-bind. Null when the hold makes no wake Wait.
 */
async function bindWakeOnly(
  tx: Db | Tx,
  subject: HoldWaitSubject,
  hold: RecordedHold,
  known: readonly WaitRecord[],
  now: Date
): Promise<Bound | null> {
  const wake = holdWaitInputs(subject, hold)?.wake;
  if (!wake) return null;
  const bound: Bound = {
    waitId: hold.waitId ?? null,
    reviewWaitId: hold.reviewWaitId ?? null,
    wake: null,
    created: 0,
    existed: 0,
    invalid: [],
  };
  const hit = known.find(
    (w) =>
      w.origin === HOLD_WAKE_WAIT_ORIGIN &&
      w.subjectType === subject.subjectType &&
      w.subjectId === subject.subjectId &&
      waitIsInput(w, wake)
  );
  if (hit) {
    bound.wake = hit.id;
    bound.existed++;
    return bound;
  }
  const r = await createWait(tx, wake, now);
  if (r.status === "invalid") bound.invalid.push(r.message);
  else {
    bound.wake = r.wait.id;
    if (r.status === "created") bound.created++;
    else bound.existed++;
  }
  return bound;
}

/**
 * The hold Waits of these things (the wake Wait included, so a new pause
 * cancels the old pause's), in any state, in one read (the subject index).
 */
async function holdWaitsOf(
  tx: Db | Tx,
  subjects: ReadonlyArray<{
    subjectType: TransitionSubjectType;
    subjectId: string;
  }>
): Promise<WaitRecord[]> {
  if (subjects.length === 0) return [];
  const types = [...new Set(subjects.map((s) => s.subjectType))];
  const ids = [...new Set(subjects.map((s) => s.subjectId))];
  // Both columns of `idx_waits_subject` (type first), so a pause's read is an
  // index read inside the person's transaction, never a scan.
  const rows = await (tx as Db)
    .select()
    .from(waits)
    .where(
      and(
        inArray(waits.subjectType, types),
        inArray(waits.subjectId, ids),
        inArray(waits.origin, [HOLD_WAIT_ORIGIN, HOLD_WAKE_WAIT_ORIGIN])
      )
    );
  return rows
    .map(waitRecordOf)
    .filter((w) =>
      subjects.some(
        (s) => s.subjectType === w.subjectType && s.subjectId === w.subjectId
      )
    );
}

/**
 * Lock the held thing's own row (`SELECT … FOR UPDATE`) in the caller's
 * transaction: the row every status door writes, so nothing moves the thing,
 * or re-holds it, until the caller commits. What the caller then reads of its
 * hold is what stands. A proposal or a slot never pauses: nothing to lock.
 */
export async function lockHeldSubject(
  tx: Db | Tx,
  subject: {
    subjectType: TransitionSubjectType;
    subjectId: string;
    facetId?: string | null;
  }
): Promise<void> {
  const t = tx as Db;
  switch (subject.subjectType) {
    case "entity":
      if (subject.facetId) {
        await t
          .select({ id: entityFacets.id })
          .from(entityFacets)
          .where(eq(entityFacets.id, subject.facetId))
          .for("update");
      } else {
        await t
          .select({ id: entities.id })
          .from(entities)
          .where(eq(entities.id, subject.subjectId))
          .for("update");
      }
      return;
    case "focus_session":
      await t
        .select({ id: focusSessions.id })
        .from(focusSessions)
        .where(eq(focusSessions.id, subject.subjectId))
        .for("update");
      return;
    case "track":
      await t
        .select({ id: projectTracks.id })
        .from(projectTracks)
        .where(eq(projectTracks.id, subject.subjectId))
        .for("update");
      return;
    case "playbook_run":
      await t
        .select({ id: playbookRuns.id })
        .from(playbookRuns)
        .where(eq(playbookRuns.id, subject.subjectId))
        .for("update");
      return;
    // A proposal, a slot or a link (links plan L3) never pauses.
    case "proposal":
    case "slot":
    case "link":
      return;
  }
}

/**
 * THE PAUSE DOORS' STEP (see the header): for every transition INTO a pause
 * that records a new hold with an `until`, bind its Waits and stamp their ids
 * on the hold, in the caller's transaction, before the transitions are owed.
 * Every other transition is left as it is, and reads nothing.
 *
 * A Wait the door cannot store (`invalid`: a bug, since the hold rule judged
 * the same `until`) never refuses the person's pause: it is logged, and the
 * hold keeps no id for it (hold-resume still resumes it during the dual-run).
 */
export async function bindHoldWaits(
  tx: Db | Tx,
  transitions: AnyTransitionPayload | readonly AnyTransitionPayload[]
): Promise<void> {
  const list = ([] as AnyTransitionPayload[]).concat(transitions);
  const pauses = list.filter(
    (t): t is AnyTransitionPayload & { hold: RecordedHold } =>
      t.category === "paused" &&
      t.hold != null &&
      t.hold.until != null &&
      !t.hold.waitId
  );
  if (pauses.length === 0) return;
  const known = await holdWaitsOf(tx, pauses);
  for (const t of pauses) {
    const bound = await bindOne(
      tx,
      {
        subjectType: t.subjectType,
        subjectId: t.subjectId,
        facetId: "facetId" in t ? t.facetId : null,
        userId: t.userId,
        workspaceId: t.workspaceId ?? null,
        cause: t.cause ?? null,
        holdTransitionId: t.transitionId,
      },
      t.hold,
      known,
      new Date(t.recordedAt)
    );
    if (!bound) continue;
    // A carried hold object is the one read off the log: copy, never mutate
    // what another reader holds.
    t.hold = {
      ...t.hold,
      ...(bound.waitId ? { waitId: bound.waitId } : {}),
      ...(bound.reviewWaitId ? { reviewWaitId: bound.reviewWaitId } : {}),
    };
    if (bound.invalid.length > 0) {
      // Counted, so the holds a Wait does not carry are visible before
      // hold-resume is switched off (PR "Before hold-resume is switched off").
      logger.error(
        {
          event: "hold_wait_invalid",
          count: bound.invalid.length,
          subjectType: t.subjectType,
          subjectId: t.subjectId,
          transitionId: t.transitionId,
          messages: bound.invalid,
        },
        "hold: a Wait could not be stored — the pause stands, hold-resume resumes it"
      );
    }
  }
}

/** The live holds no Wait can resume (W-off-c; health `work.holds_without_wait`). */
export interface HoldsWithoutWaits {
  /** Current holds with an `until` (the ones that make Waits). */
  withUntil: number;
  /**
   * No resume Wait of this hold at all: its bind was refused (`invalid`, the
   * `hold_wait_invalid` log line), or the backfill has not run since. Only
   * hold-resume resumes these: hold-resume is switched off once this is 0.
   */
  unbound: CurrentHold[];
  /**
   * Its resume Wait ENDED while the hold stands: its safety lapse came
   * (`still_waiting`) or a chain cap stopped it (`chain_depth`). Terminal by
   * decision (the owner was told); counted apart.
   */
  ended: CurrentHold[];
}

/**
 * Every live hold with an `until`, judged against its Waits (one read for
 * all, the subject index): the ones with a WAITING resume Wait are fine, the
 * rest are {@link HoldsWithoutWaits}. A Wait is the hold's by the evaluator's
 * own rule ({@link holdStillWaits}).
 */
export async function holdsWithoutWaits(
  db: Db,
  now: Date = new Date()
): Promise<HoldsWithoutWaits> {
  const live = (await listHolds(db, { current: true }, now)).filter(
    (h) => h.hold.until != null
  );
  const known = await holdWaitsOf(db, live);
  const unbound: CurrentHold[] = [];
  const ended: CurrentHold[] = [];
  for (const h of live) {
    const resume = resumeWaitsOfHold(h, known);
    if (resume.some((w) => w.state === "waiting")) continue;
    (resume.length > 0 ? ended : unbound).push(h);
  }
  return { withUntil: live.length, unbound, ended };
}

/** A hold's resume Waits (any state) among `known`, by the evaluator's own rule. */
function resumeWaitsOfHold(
  h: CurrentHold,
  known: readonly WaitRecord[]
): WaitRecord[] {
  const part = holdWaitPart(h.facetId);
  return known.filter(
    (w) =>
      w.subjectType === h.subjectType &&
      w.subjectId === h.subjectId &&
      w.subjectPart === part &&
      w.origin === HOLD_WAIT_ORIGIN &&
      w.then.kind !== HOLD_REVIEW_SIGNAL.kind &&
      holdStillWaits(h, w) === "same"
  );
}

/**
 * Each hold's WAITING resume Wait, by transition id, in one read (the
 * subject index), matched by the evaluator's own rule ({@link
 * holdStillWaits}): a hold that carries no `waitId` (recorded before W2 and
 * backfilled, or bound late) is found by `since` and `until`. A hold with
 * none waiting is absent. hold-resume reads it so a Wait-served hold is
 * never resumed or graded beside its Wait unclaimed (W-off).
 */
export async function waitingResumeWaitsOf(
  db: Db | Tx,
  holds: readonly CurrentHold[]
): Promise<Map<string, WaitRecord>> {
  const out = new Map<string, WaitRecord>();
  if (holds.length === 0) return out;
  const known = await holdWaitsOf(db, holds);
  for (const h of holds) {
    const waiting = resumeWaitsOfHold(h, known).find(
      (w) => w.state === "waiting"
    );
    if (waiting) out.set(h.transitionId, waiting);
  }
  return out;
}

export interface HoldWaitBackfillCounts {
  /** Current holds (paused things standing on their pause's hold). */
  liveHolds: number;
  /** …of which have an `until` (the ones that make Waits). */
  withUntil: number;
  /** Waiting hold Waits before and after the run. */
  waitingBefore: number;
  waitingAfter: number;
  /** Waits this run made, and Waits that already stood (any state). */
  created: number;
  alreadyBound: number;
  /** Holds a door re-held, moved or bound since the list was read (left alone). */
  movedMeanwhile: number;
  /** Waits that could not be stored (logged, each). */
  invalid: number;
}

async function countWaitingHoldWaits(db: Db): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(waits)
    .where(and(eq(waits.state, "waiting"), eq(waits.origin, HOLD_WAIT_ORIGIN)));
  return Number(row?.n ?? 0);
}

/**
 * THE BACKFILL (Waits plan W2): every live hold with an `until` gets its
 * Waits (`origin` hold, `since` = `hold.since`: the resume Wait with its
 * safety lapse, and the review Wait at `reviewBy` when it has one; a review
 * date already past fires at the next tick). Idempotent: a Wait that already
 * stands is counted, not written again (the same binding the doors use), so
 * a second run creates nothing. The transition log is not rewritten: a
 * backfilled hold carries no ids and is matched to its Waits by `since` and
 * `until` ({@link holdStillWaits}). Counted before and after, and returned.
 */
export async function backfillHoldWaits(
  db: Db,
  now: Date = new Date(),
  /** Test seam: runs between the list read and the first bind. */
  opts: { afterList?: () => Promise<void> } = {}
): Promise<HoldWaitBackfillCounts> {
  const waitingBefore = await countWaitingHoldWaits(db);
  const live = await listHolds(db, { current: true }, now);
  const withUntil = live.filter((h) => h.hold.until != null);
  let created = 0;
  let alreadyBound = 0;
  let invalid = 0;
  await opts.afterList?.();
  let moved = 0;
  for (const h of withUntil) {
    const bound = await db.transaction(async (tx) => {
      // The list above is a snapshot: a pause door may have re-held or moved
      // the thing since. Under the thing's own lock, the hold that stands now
      // is read again; one that is not the listed one, or that a door already
      // bound, is left alone (binding a stale hold would cancel the live
      // hold's Waits). A bound hold that asks to wake gains only the wake
      // Wait a pause bound before the wake Wait existed lacks (its resume no
      // longer wakes by itself); its own Waits are left as they are.
      await lockHeldSubject(tx, h);
      const [standing] = await listHolds(tx, { subjects: [h] }, now);
      if (
        !standing ||
        standing.transitionId !== h.transitionId ||
        ((standing.hold.waitId || standing.hold.reviewWaitId) &&
          !holdWakes(standing.subjectType, standing.hold))
      ) {
        return "moved" as const;
      }
      const known = await holdWaitsOf(tx, [h]);
      const subject: HoldWaitSubject = {
        subjectType: h.subjectType,
        subjectId: h.subjectId,
        facetId: h.facetId,
        userId: h.userId,
        workspaceId: h.workspaceId,
        holdTransitionId: h.transitionId,
      };
      return standing.hold.waitId || standing.hold.reviewWaitId
        ? bindWakeOnly(tx, subject, standing.hold, known, now)
        : bindOne(tx, subject, h.hold, known, now);
    });
    if (bound === "moved") {
      moved++;
      continue;
    }
    if (!bound) continue;
    created += bound.created;
    alreadyBound += bound.existed;
    invalid += bound.invalid.length;
    for (const message of bound.invalid) {
      logger.error(
        {
          subjectType: h.subjectType,
          subjectId: h.subjectId,
          transitionId: h.transitionId,
          message,
        },
        "hold backfill: a Wait could not be stored"
      );
    }
  }
  const counts: HoldWaitBackfillCounts = {
    liveHolds: live.length,
    withUntil: withUntil.length,
    waitingBefore,
    waitingAfter: await countWaitingHoldWaits(db),
    created,
    alreadyBound,
    movedMeanwhile: moved,
    invalid,
  };
  logger.info(counts, "hold backfill: live holds counted against their Waits");
  return counts;
}
