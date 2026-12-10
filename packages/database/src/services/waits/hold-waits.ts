/**
 * HOLDS WRITE WAITS (Waits plan W2, decision W1 "hybrid"): a hold stays the
 * pause's description (`on`, `ref`, `reason`, recorded in the transition that
 * entered the pause), and its CONDITION becomes one `waits` row: its `until`,
 * its resume and its `reviewBy`.
 *
 *  - `until` → the Wait's `until`, in the one grammar (`waitUntilOf`);
 *  - the resume → `then: { kind: "resume" }`; a session's CHECK GATE hold
 *    (`check:<stage>`) is never only un-paused, it is re-graded, so its Wait
 *    says `regrade_gate`;
 *  - `reviewBy` → `lapsesAt`, with a `notify` lapse (`signal: review_due`):
 *    the same review the status watcher raises off the hold today.
 *  - `since` = the hold's `since` (when the pause began: the look-back reads
 *    facts against it); `origin` = `hold`; the owner = the move's person.
 *
 * {@link bindHoldWaits} runs inside every pause door's transaction, just
 * before the transitions are owed (`applyStatusMove`, `setSessionStatus`,
 * `setRunStatus`, `TrackRepository.transitionStatus`), and stamps the Wait's
 * id on the hold (`RecordedHold.waitId`): the pause and its Wait commit
 * together, or neither does. A hold with no `until` makes no Wait (nothing
 * resumes it). A hold carried by a `paused → paused` move keeps its Wait.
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
import {
  waitUntilOf,
  type WaitEffect,
  type WaitRecord,
} from "@synap-core/types/waits";
import type * as schema from "../../schema/index.js";
import { waits } from "../../schema/waits.js";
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

/** The `origin` of every Wait a hold makes. */
export const HOLD_WAIT_ORIGIN = "hold";

/** What a hold's Wait does when its `reviewBy` passes (plan decision W4). */
export const HOLD_REVIEW_LAPSE: WaitEffect = {
  kind: "notify",
  params: { signal: "review_due" },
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
}

/** A role's pause waits as a part of its entity (`subject_part`). */
export function holdWaitPart(
  facetId: string | null | undefined
): string | null {
  return facetId ? `facet:${facetId}` : null;
}

/**
 * The Wait a hold makes, or null when it makes none (no `until`). Pure: the
 * one mapping the doors and the backfill share.
 */
export function holdWaitInput(
  subject: HoldWaitSubject,
  hold: RecordedHold
): CreateWaitInput | null {
  if (!hold.until) return null;
  const lapsesAt = hold.reviewBy ? new Date(hold.reviewBy) : null;
  return {
    userId: subject.userId,
    workspaceId: subject.workspaceId,
    subjectType: subject.subjectType,
    subjectId: subject.subjectId,
    subjectPart: holdWaitPart(subject.facetId),
    until: hold.until,
    then: {
      kind: isCheckGateHold(subject.subjectType, hold)
        ? "regrade_gate"
        : "resume",
    },
    lapsesAt: lapsesAt && !Number.isNaN(lapsesAt.getTime()) ? lapsesAt : null,
    onLapse:
      lapsesAt && !Number.isNaN(lapsesAt.getTime()) ? HOLD_REVIEW_LAPSE : null,
    since: new Date(hold.since),
    cause: subject.cause ?? null,
    origin: HOLD_WAIT_ORIGIN,
  };
}

const sameTime = (a: Date | null, b: Date | null | undefined) =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);

/** Is this waiting Wait the one this hold makes (same until, effect, since, lapse)? */
function waitIsHold(wait: WaitRecord, input: CreateWaitInput): boolean {
  const until = waitUntilOf(input.until);
  return (
    until != null &&
    wait.untilRef === until.ref &&
    wait.untilTo === until.to &&
    wait.then.kind === input.then.kind &&
    sameTime(wait.since, input.since) &&
    sameTime(wait.lapsesAt, input.lapsesAt)
  );
}

/**
 * Where a hold's Wait stands against the subject's CURRENT hold (read by the
 * caller with `listHolds`): `same` = the pause it was made for still stands
 * (its id is on the hold, or, for a hold recorded before W2, the same
 * `since` and `until`); `replaced` = the thing is paused on ANOTHER hold;
 * `gone` = the thing is no longer paused.
 */
export function holdStillWaits(
  current: Pick<CurrentHold, "hold"> | null | undefined,
  wait: Pick<WaitRecord, "id" | "untilRef" | "untilTo" | "since">
): "same" | "replaced" | "gone" {
  if (!current) return "gone";
  const hold = current.hold;
  if (hold.waitId) return hold.waitId === wait.id ? "same" : "replaced";
  const until = waitUntilOf(hold.until);
  return until != null &&
    until.ref === wait.untilRef &&
    until.to === wait.untilTo &&
    Date.parse(hold.since) === wait.since.getTime()
    ? "same"
    : "replaced";
}

/** The subject's current hold, the one a hold's Wait is judged against. */
export async function currentHoldOf(
  db: Db | Tx,
  wait: Pick<WaitRecord, "subjectType" | "subjectId" | "subjectPart">
): Promise<CurrentHold | null> {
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

type Bound =
  | { status: "bound"; waitId: string; created: boolean }
  | { status: "none" }
  | { status: "invalid"; message: string };

/**
 * Bind ONE hold to its Wait, inside the caller's transaction. `known` is the
 * subject's hold Waits in ANY state, read by the caller in one query:
 *  - the Wait this very hold already has (same until, effect, since and
 *    lapse; a `paused → paused` move carrying a hold recorded before W2, or
 *    a second backfill run) is kept, even when it already ended (a lapsed
 *    review is not raised twice);
 *  - a WAITING hold Wait of an earlier pause of the same thing no longer
 *    describes the pause: cancelled (`hold_replaced`);
 *  - else a new one is created.
 */
async function bindOne(
  tx: Db | Tx,
  subject: HoldWaitSubject,
  hold: RecordedHold,
  known: readonly WaitRecord[],
  now: Date
): Promise<Bound> {
  const input = holdWaitInput(subject, hold);
  if (!input) return { status: "none" };
  const part = holdWaitPart(subject.facetId);
  const mine = known.filter(
    (w) =>
      w.subjectType === subject.subjectType &&
      w.subjectId === subject.subjectId &&
      w.subjectPart === part
  );
  const same =
    mine.find((w) => w.state === "waiting" && waitIsHold(w, input)) ??
    mine.find((w) => waitIsHold(w, input));
  for (const w of mine) {
    if (w.id === same?.id || w.state !== "waiting") continue;
    await cancelWait(tx, { id: w.id, outcomeCode: "hold_replaced" }, now);
  }
  if (same) return { status: "bound", waitId: same.id, created: false };
  const made = await createWait(tx, input, now);
  switch (made.status) {
    case "created":
      return { status: "bound", waitId: made.wait.id, created: true };
    case "exists":
      // Another pause door made it between our read and our insert (the
      // subject's row lock makes that a bug, not a race): its Wait stands.
      return { status: "bound", waitId: made.wait.id, created: false };
    case "invalid":
      return { status: "invalid", message: made.message };
  }
}

/** The hold Waits of these things, in any state, in one read (the subject index). */
async function holdWaitsOf(
  tx: Db | Tx,
  subjects: ReadonlyArray<{ subjectType: string; subjectId: string }>
): Promise<WaitRecord[]> {
  if (subjects.length === 0) return [];
  const ids = [...new Set(subjects.map((s) => s.subjectId))];
  const rows = await (tx as Db)
    .select()
    .from(waits)
    .where(
      and(inArray(waits.subjectId, ids), eq(waits.origin, HOLD_WAIT_ORIGIN))
    );
  return rows.map(waitRecordOf);
}

/**
 * THE PAUSE DOORS' STEP (see the header): for every transition INTO a pause
 * that records a new hold with an `until`, bind its Wait and stamp its id on
 * the hold, in the caller's transaction, before the transitions are owed.
 * Every other transition is left as it is, and reads nothing.
 *
 * A Wait the door cannot store (`invalid`: a bug, since the hold rule judged
 * the same `until`) never refuses the person's pause: it is logged, and the
 * hold keeps no `waitId` (hold-resume still resumes it during the dual-run).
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
      },
      t.hold,
      known,
      new Date(t.recordedAt)
    );
    if (bound.status === "bound") {
      // A carried hold object is the one read off the log: copy, never
      // mutate what another reader holds.
      t.hold = { ...t.hold, waitId: bound.waitId };
    } else if (bound.status === "invalid") {
      logger.error(
        {
          subjectType: t.subjectType,
          subjectId: t.subjectId,
          transitionId: t.transitionId,
          message: bound.message,
        },
        "hold: its Wait could not be stored — the pause stands, hold-resume resumes it"
      );
    }
  }
}

export interface HoldWaitBackfillCounts {
  /** Current holds (paused things standing on their pause's hold). */
  liveHolds: number;
  /** …of which have an `until` (the ones a Wait carries). */
  withUntil: number;
  /** Waiting hold Waits before and after the run. */
  waitingBefore: number;
  waitingAfter: number;
  /** Waits this run made, and holds whose Wait already stood. */
  created: number;
  alreadyBound: number;
  /** Holds whose Wait could not be stored (logged, each). */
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
 * THE BACKFILL (Waits plan W2): every live hold with an `until` gets its Wait
 * (`origin` hold, `since` = `hold.since`, `lapsesAt` = `reviewBy`). Idempotent:
 * a hold whose Wait already stands is counted, not written again (the same
 * binding the doors use), so a second run creates nothing. The transition log
 * is not rewritten: a backfilled hold carries no `waitId` and is matched to
 * its Wait by `since` and `until` ({@link holdStillWaits}). Counted before and
 * after, and returned.
 */
export async function backfillHoldWaits(
  db: Db,
  now: Date = new Date()
): Promise<HoldWaitBackfillCounts> {
  const waitingBefore = await countWaitingHoldWaits(db);
  const live = await listHolds(db, { current: true }, now);
  const withUntil = live.filter((h) => h.hold.until != null);
  let created = 0;
  let alreadyBound = 0;
  let invalid = 0;
  for (const h of withUntil) {
    const bound = await db.transaction(async (tx) => {
      const known = await holdWaitsOf(tx, [h]);
      return bindOne(
        tx,
        {
          subjectType: h.subjectType,
          subjectId: h.subjectId,
          facetId: h.facetId,
          userId: h.userId,
          workspaceId: h.workspaceId,
        },
        h.hold,
        known,
        now
      );
    });
    if (bound.status === "bound") {
      if (bound.created) created++;
      else alreadyBound++;
    } else if (bound.status === "invalid") {
      invalid++;
      logger.error(
        {
          subjectType: h.subjectType,
          subjectId: h.subjectId,
          transitionId: h.transitionId,
          message: bound.message,
        },
        "hold backfill: its Wait could not be stored"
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
    invalid,
  };
  logger.info(counts, "hold backfill: live holds counted against their Waits");
  return counts;
}
