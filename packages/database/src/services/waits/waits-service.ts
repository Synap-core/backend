/**
 * THE ONE WRITE DOOR OF `waits` (Waits plan W1; tripwire `wait-one-door`).
 *
 *  - {@link createWait}: one INSERT … ON CONFLICT DO NOTHING RETURNING on the
 *    waiting-row unique index (`uq_waits_waiting`: subject, part, until, effect kind): two racing doors make ONE
 *    Wait; the loser reads it back (`exists`). The `until` is judged by THE
 *    one rule and stored in its one spelling (`waitUntilOf`).
 *  - {@link fireWait} / {@link lapseWait} / {@link cancelWait} /
 *    {@link supersedeWait}: ONE compare-and-set from `waiting`
 *    ({@link settleWait}); a Wait ends once, whoever comes second gets
 *    `conflict` with the state that won, and nothing is written.
 *  - {@link claimWait} / {@link deferWait} / {@link releaseWaitClaim}: a
 *    waiting Wait's `until_at` moves (an effect that runs outside a
 *    transaction claims it; a "not yet" re-checks it later; a claim that ran
 *    out on an unmet fact is released). It does not end: no event.
 *
 * Every change OWES its durable `wait.*` fact (`WAIT_EVENT_TYPES`) in the
 * SAME transaction as the row: a Wait's history cannot be lost after its
 * change commits, nor written for a change that rolled back. The fact goes
 * through the outbox door (`oweEvent`, delivery "log": the catalog keeps
 * `wait.*` logged), INJECTED like the message facts' door: @synap/events
 * registers `WAIT_FACT_DOOR` at module load ({@link registerWaitFactDoor}),
 * because this package cannot import it. Its delivery appends the ONE
 * `events` row through the shared repository (its hooks see it), under the
 * id this door returns as `eventId`. It is NOT delivered inline: the door
 * often runs inside its caller's transaction (a savepoint), which may still
 * be open, so the outbox sweeper delivers it within a minute or two (as
 * `setSessionStatus` leaves its transitions). With NO door registered (a
 * process that never imports @synap/events), the change appends its `events`
 * row directly in the same transaction, as before the door.
 *
 * Nothing calls this door yet (W1): W2 moves holds onto it.
 */
import { randomUUID } from "node:crypto";
import { createLogger } from "@synap-core/core";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import { isUuid } from "@synap-core/types/property-render";
import {
  UNTIL_DATE_PREFIX,
  WAIT_EVENT_SUBJECT_TYPE,
  WAIT_SUBJECT_TYPES,
  WAIT_EVENT_TYPES,
  isWaitEffect,
  waitUntilNeedsZone,
  waitUntilOf,
  waitUntilProblem,
  type WaitEffect,
  type WaitEndState,
  type WaitRecord,
  type WaitState,
  type WaitSubjectType,
  type WaitUntilInput,
} from "@synap-core/types/waits";
import type * as schema from "../../schema/index.js";
import { events } from "../../schema/events.js";
import { waits, type WaitRow } from "../../schema/waits.js";
import { personTimeZone } from "../../utils/person-time-zone.js";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** A database or an open transaction: the door nests in the caller's. */
export type WaitsExecutor = Db | Tx;

/** A Wait as a door asks for it. */
export interface CreateWaitInput {
  userId: string;
  workspaceId?: string | null;
  subjectType: WaitSubjectType;
  subjectId: string;
  subjectPart?: string | null;
  until: WaitUntilInput;
  then: WaitEffect;
  lapsesAt?: Date | null;
  onLapse?: WaitEffect | null;
  /** Since when it waits; default now. */
  since?: Date;
  cause?: TransitionCause | null;
  /** The door that makes it (`hold`, `ask`, `link`...). */
  origin: string;
  /** The owner's IANA zone, for a calendar-day `date:` (plan decision W5). */
  timeZone?: string | null;
}

export type CreateWaitResult =
  | { status: "created"; wait: WaitRecord; eventId: string }
  | { status: "exists"; wait: WaitRecord }
  | { status: "invalid"; message: string };

const ORIGIN_MAX = 80;
const CREATE_ATTEMPTS = 3;
const PART_MAX = 500;

/** What is wrong with a create, or null (no database read). */
export function createWaitProblem(input: CreateWaitInput): string | null {
  if (!input.userId) return "A Wait needs its owner (userId).";
  if (input.workspaceId != null && !isUuid(input.workspaceId)) {
    return "wait.workspaceId, when given, must be a uuid.";
  }
  if (!(WAIT_SUBJECT_TYPES as readonly string[]).includes(input.subjectType)) {
    return `wait.subjectType must be one of ${WAIT_SUBJECT_TYPES.join(" | ")}.`;
  }
  if (!input.subjectId?.trim()) return "wait.subjectId is required.";
  if (input.subjectPart != null && !input.subjectPart.trim()) {
    return "wait.subjectPart, when given, must not be blank.";
  }
  if ((input.subjectPart?.length ?? 0) > PART_MAX) {
    return `wait.subjectPart is at most ${PART_MAX} characters.`;
  }
  const origin = input.origin?.trim() ?? "";
  if (!origin || origin.length > ORIGIN_MAX) {
    return `wait.origin names the door that makes it (1 to ${ORIGIN_MAX} characters).`;
  }
  const until = waitUntilProblem(input.until);
  if (until) return until;
  if (!isWaitEffect(input.then)) {
    return "wait.then must be one effect: { kind, target?, params? } with a known kind.";
  }
  if (input.onLapse != null && !isWaitEffect(input.onLapse)) {
    return "wait.onLapse must be one effect: { kind, target?, params? } with a known kind.";
  }
  if (input.onLapse != null && input.lapsesAt == null) {
    return "wait.onLapse needs wait.lapsesAt: say when it lapses.";
  }
  for (const [name, at] of [
    ["lapsesAt", input.lapsesAt],
    ["since", input.since],
  ] as const) {
    if (at != null && Number.isNaN(at.getTime())) {
      return `wait.${name} must be a date.`;
    }
  }
  return null;
}

/** One `waits` row as the door returns it. */
export function waitRecordOf(row: WaitRow): WaitRecord {
  return {
    id: row.id,
    userId: row.userId,
    workspaceId: row.workspaceId ?? null,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    subjectPart: row.subjectPart ?? null,
    untilRef: row.untilRef,
    untilTo: row.untilTo ?? null,
    untilAt: row.untilAt ?? null,
    then: row.then,
    lapsesAt: row.lapsesAt ?? null,
    onLapse: row.onLapse ?? null,
    since: row.since,
    state: row.state as WaitState,
    settledAt: row.settledAt ?? null,
    settledEventId: row.settledEventId ?? null,
    outcomeCode: row.outcomeCode ?? null,
    cause: row.cause ?? null,
    origin: row.origin,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * One Wait change as the fact door owes it: its history row's fields, the
 * change it records and the id its `events` row is appended under.
 */
export interface WaitFact {
  /** The fact's id: its `events` row's id (the door's `eventId`). */
  id: string;
  change: keyof typeof WAIT_EVENT_TYPES;
  waitId: string;
  userId: string;
  workspaceId: string | null;
  /** The history row's data (`WaitChangedPayload`). */
  data: Record<string, unknown>;
  /** When it happened: the `events` row's timestamp. */
  at: Date;
  /** The move or run that made it. */
  cause: TransitionCause | null;
}

/** A transaction of the one database: a Wait fact is owed INSIDE one. */
export type WaitFactTx = Tx;

/** The outbox door, injected by @synap/events (`WAIT_FACT_DOOR`). */
export interface WaitFactDoor {
  /** Owe the fact in `tx` (one `event_outbox` row, delivery "log"). Throws on failure. */
  owe(tx: WaitFactTx, fact: WaitFact): Promise<unknown>;
}

let waitFactDoor: WaitFactDoor | null = null;

/**
 * THE DUE-TIME SCHEDULER (push plan step 7): called once for every Wait this
 * door creates, so the Wait's date (`untilAt`) and its lapse (`lapsesAt`) each
 * get their one job at their time. Wired at boot by @synap/jobs
 * (`registerWaitsReactor`), in every process role: this package cannot import
 * the queue. Best-effort: a throw is logged here, the sweeper is the net.
 */
export type WaitScheduler = (wait: WaitRecord, now: Date) => Promise<void>;
let waitScheduler: WaitScheduler | null = null;

export function registerWaitScheduler(next: WaitScheduler | null): void {
  waitScheduler = next;
}

const logger = createLogger({ module: "waits-service" });

/** The direct-append fallback is said once per process, never per change. */
let warnedDirectFallback = false;

function warnDirectFallbackOnce(change: keyof typeof WAIT_EVENT_TYPES): void {
  if (warnedDirectFallback) return;
  warnedDirectFallback = true;
  logger.warn(
    { change },
    "no Wait fact door registered (@synap/events never loaded): Wait history is appended to events directly, not owed through the outbox"
  );
}

/** Wired at module load by @synap/events (`owed-events.ts`). Last registration wins. */
export function registerWaitFactDoor(next: WaitFactDoor | null): void {
  waitFactDoor = next;
}

/** The `events` row of a Wait change, without its type (one literal per call below). */
function waitEventRow(wait: WaitRecord, at: Date, id: string) {
  return {
    id,
    timestamp: at,
    subjectType: WAIT_EVENT_SUBJECT_TYPE,
    subjectId: wait.id,
    userId: wait.userId,
    source: "system" as const,
    workspaceId: wait.workspaceId,
    data: {
      waitId: wait.id,
      subjectType: wait.subjectType,
      subjectId: wait.subjectId,
      subjectPart: wait.subjectPart,
      untilRef: wait.untilRef,
      untilTo: wait.untilTo,
      state: wait.state,
      outcomeCode: wait.outcomeCode,
      settledEventId: wait.settledEventId,
      origin: wait.origin,
      ...(wait.cause ? { cause: wait.cause } : {}),
    },
  };
}

/**
 * Record one Wait change in the history, in the caller's transaction: owed
 * through the registered fact door, else (no door) appended directly. A
 * failed owe throws, and rolls the change back with it. Without a door, ONE
 * literal type per insert (`WAIT_EVENT_TYPES.<change>`), not a variable: the
 * tripwire `emitted-types-catalogued` (@synap/api) reads each type from its
 * call site and requires it in the fact catalog (`wait.created` ... `wait.superseded`).
 */
async function appendWaitEvent(
  tx: Tx,
  change: keyof typeof WAIT_EVENT_TYPES,
  wait: WaitRecord,
  at: Date
): Promise<string> {
  const id = randomUUID();
  const row = waitEventRow(wait, at, id);
  if (waitFactDoor) {
    await waitFactDoor.owe(tx, {
      id,
      change,
      waitId: wait.id,
      userId: row.userId,
      workspaceId: row.workspaceId,
      data: row.data,
      at,
      cause: wait.cause,
    });
    return id;
  }
  warnDirectFallbackOnce(change);
  switch (change) {
    case "created":
      await tx
        .insert(events)
        .values({ ...row, type: WAIT_EVENT_TYPES.created });
      break;
    case "fired":
      await tx.insert(events).values({ ...row, type: WAIT_EVENT_TYPES.fired });
      break;
    case "lapsed":
      await tx.insert(events).values({ ...row, type: WAIT_EVENT_TYPES.lapsed });
      break;
    case "cancelled":
      await tx
        .insert(events)
        .values({ ...row, type: WAIT_EVENT_TYPES.cancelled });
      break;
    case "superseded":
      await tx
        .insert(events)
        .values({ ...row, type: WAIT_EVENT_TYPES.superseded });
      break;
    default: {
      const never_: never = change;
      throw new Error(`appendWaitEvent: unknown change ${String(never_)}`);
    }
  }
  return id;
}

/**
 * The owner's zone when reading `until` needs it (THE ONE DATE RULE,
 * `waitUntilNeedsZone`: a whole day, or a time with no offset), else
 * undefined (an instant with its offset or a fact needs none; nothing is
 * read).
 */
async function calendarDayZoneOf(
  db: WaitsExecutor,
  input: Pick<CreateWaitInput, "until" | "userId">
): Promise<string | undefined> {
  if (!waitUntilNeedsZone(input.until)) return undefined;
  return personTimeZone(db, input.userId);
}

/** NULL-safe equality (`IS NOT DISTINCT FROM`), as the unique index compares. */
function sameAs(column: AnyPgColumn, value: string | null) {
  return value == null ? isNull(column) : eq(column, value);
}

/**
 * Make a Wait, or return the one already waiting on the same subject, part
 * until and effect kind (`exists`: nothing is written). Refused (`invalid`, nothing
 * written) when its shape is wrong.
 */
export async function createWait(
  db: WaitsExecutor,
  input: CreateWaitInput,
  now: Date = new Date()
): Promise<CreateWaitResult> {
  const problem = createWaitProblem(input);
  if (problem) return { status: "invalid", message: problem };
  // A calendar day is due at its START in the OWNER's zone (plan decision
  // W5): a door that names no zone gets the owner's, read here, so the due
  // time (`untilAt`) and the evaluator (which reads the same zone) agree.
  const timeZone =
    input.timeZone !== undefined
      ? input.timeZone
      : await calendarDayZoneOf(db, input);
  const until = waitUntilOf(input.until, { timeZone });
  if (!until) {
    return { status: "invalid", message: "wait.until names nothing." };
  }
  const part = input.subjectPart?.trim() || null;
  const subjectId = input.subjectId.trim();
  // `db.transaction` opens one; a caller's `tx.transaction` a savepoint (the
  // same call at run time; TS cannot call a union of two generic signatures).
  const result = await (db as Db).transaction(async (tx) => {
    // READ COMMITTED (the pod's default): each statement sees what committed
    // before it. A conflict whose winner ended before our read-back leaves
    // nothing to read: the next pass inserts. Bounded; only a pathological
    // stream of Waits starting and ending on one key runs it out.
    for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt++) {
      const [row] = await tx
        .insert(waits)
        .values({
          // The door names the row itself (as it names its event): a table
          // stood up without its column defaults (a test's) still takes it.
          id: randomUUID(),
          userId: input.userId,
          workspaceId: input.workspaceId ?? null,
          subjectType: input.subjectType,
          subjectId,
          subjectPart: part,
          untilRef: until.ref,
          untilTo: until.to,
          untilAt: until.at,
          then: input.then,
          lapsesAt: input.lapsesAt ?? null,
          onLapse: input.onLapse ?? null,
          since: input.since ?? now,
          state: "waiting",
          cause: input.cause ?? null,
          origin: input.origin.trim(),
          createdAt: now,
          updatedAt: now,
        })
        // No target: the key includes the effect kind, an EXPRESSION of
        // `uq_waits_waiting` that ON CONFLICT cannot name through drizzle;
        // the only unique constraint besides the random primary key.
        .onConflictDoNothing()
        .returning();
      if (row) {
        const wait = waitRecordOf(row);
        const eventId = await appendWaitEvent(tx, "created", wait, now);
        return { status: "created" as const, wait, eventId };
      }
      const [existing] = await tx
        .select()
        .from(waits)
        .where(
          and(
            eq(waits.subjectType, input.subjectType),
            eq(waits.subjectId, subjectId),
            sameAs(waits.subjectPart, part),
            eq(waits.untilRef, until.ref),
            sameAs(waits.untilTo, until.to),
            sql`${waits.then}->>'kind' = ${input.then.kind}`,
            eq(waits.state, "waiting")
          )
        )
        .limit(1);
      if (existing) {
        return { status: "exists" as const, wait: waitRecordOf(existing) };
      }
    }
    throw new Error(
      "createWait: the waiting Wait it conflicted with kept ending before it could be read; retry."
    );
  });
  // Its dates are time-driven: one job each, at their time. The send goes on
  // pg-boss's own connection, NOT in the caller's transaction (which may still
  // be open here, `db` can be a caller's tx). That is safe both ways: a job
  // whose Wait never committed finds no Wait and ends; a job due before the
  // commit is lost to that no-op and the sweeper's tick (its look-ahead and its
  // due read) queues and fires it. One already due is judged by its producer
  // (a bound news wake), or the sweeper.
  if (result.status === "created" && waitScheduler) {
    try {
      await waitScheduler(result.wait, now);
    } catch (err) {
      logger.warn(
        { err, waitId: result.wait.id },
        "wait due-time job not scheduled — the sweeper fires it"
      );
    }
  }
  return result;
}

/**
 * THE CLAIM of a waiting Wait whose effect runs OUTSIDE a transaction (a
 * check gate's re-grade calls the AI judge; W-off-a): one compare-and-set, on
 * the row, that no second runner wins. Still `waiting`, and no claim still
 * running: `until_at` is null or has come (a `date:` Wait's own date has, once
 * due). The winner moves `until_at` to `until`: no other claim wins before it,
 * and the sweeper's tick sends the Wait again then (a runner that died leaves it
 * to the next). The Wait stays waiting; nothing ended, so no event.
 * `leased` = another runner holds it until `until`.
 */
export type ClaimWaitResult =
  | { status: "claimed"; wait: WaitRecord }
  | { status: "leased"; until: Date }
  | { status: "conflict"; state: WaitState }
  | { status: "not_found" };

export async function claimWait(
  db: WaitsExecutor,
  input: { id: string; until: Date },
  now: Date = new Date()
): Promise<ClaimWaitResult> {
  const t = db as Db;
  const [row] = await t
    .update(waits)
    .set({ untilAt: input.until, updatedAt: now })
    .where(
      and(
        eq(waits.id, input.id),
        eq(waits.state, "waiting"),
        sql`(${waits.untilAt} IS NULL OR ${waits.untilAt} <= ${now})`
      )
    )
    .returning();
  if (row) return { status: "claimed", wait: waitRecordOf(row) };
  const [current] = await t
    .select({ state: waits.state, untilAt: waits.untilAt })
    .from(waits)
    .where(eq(waits.id, input.id))
    .limit(1);
  if (!current) return { status: "not_found" };
  return current.state === "waiting" && current.untilAt
    ? { status: "leased", until: current.untilAt }
    : { status: "conflict", state: current.state as WaitState };
}

/**
 * A waiting Wait is judged again from `until` (its effect said "not yet":
 * the AI judge still refused). Compare-and-set on `waiting` only: the runner
 * that holds the claim moves its own `until_at`. The sweeper's tick (and the
 * caller's delayed job) sends it then.
 */
export async function deferWait(
  db: WaitsExecutor,
  input: { id: string; until: Date },
  now: Date = new Date()
): Promise<{ status: "deferred" } | { status: "ended" }> {
  const [row] = await (db as Db)
    .update(waits)
    .set({ untilAt: input.until, updatedAt: now })
    .where(and(eq(waits.id, input.id), eq(waits.state, "waiting")))
    .returning({ id: waits.id });
  return row ? { status: "deferred" } : { status: "ended" };
}

/**
 * A waiting `date:` Wait is MOVED to a new date, in place (a standing watch
 * that is pushed back each time it is fed: a host's silence Wait). Its
 * `until_ref` and `until_at` take the new date, and `then` (its effect and
 * params) the one given; `since` restarts at `now`. Compare-and-set on
 * `waiting` and a `date:` ref. The Wait does not end and nothing is owed (no
 * history row per move: one Wait, not one row per beat). The due-time job of
 * the new date is scheduled; the old date's job, when it runs, finds the Wait
 * not yet due and leaves it waiting (the evaluator judges the stored date).
 */
export async function redateWait(
  db: WaitsExecutor,
  input: { id: string; at: Date; then?: WaitEffect },
  now: Date = new Date()
): Promise<{ status: "redated"; wait: WaitRecord } | { status: "ended" }> {
  const until = waitUntilOf({ date: input.at.toISOString() });
  if (!until?.at || !until.ref.startsWith(UNTIL_DATE_PREFIX)) {
    throw new Error("redateWait: the date must be an instant.");
  }
  if (input.then && !isWaitEffect(input.then)) {
    throw new Error("redateWait: then must be one effect with a known kind.");
  }
  const [row] = await (db as Db)
    .update(waits)
    .set({
      untilRef: until.ref,
      untilAt: until.at,
      ...(input.then ? { then: input.then } : {}),
      since: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(waits.id, input.id),
        eq(waits.state, "waiting"),
        sql`${waits.untilRef} LIKE ${`${UNTIL_DATE_PREFIX}%`}`
      )
    )
    .returning();
  if (!row) return { status: "ended" };
  const wait = waitRecordOf(row);
  if (waitScheduler) {
    try {
      await waitScheduler(wait, now);
    } catch (err) {
      logger.warn(
        { err, waitId: wait.id },
        "wait due-time job not scheduled — the sweeper fires it"
      );
    }
  }
  return { status: "redated", wait };
}

/**
 * A claim that ran out on a Wait that waits on a FACT (not a `date:` ref) is
 * released: its `until_at` goes back to null, so the sweeper's tick stops
 * sending it every tick and the fact (or the 5-minute safety net) sends
 * it again. Compare-and-set on the very `until_at` read (`claimedUntil`) and
 * on `waiting`: a newer claim, or a Wait that ended, is left as it is. A
 * `date:` Wait keeps its due time.
 */
export async function releaseWaitClaim(
  db: WaitsExecutor,
  input: { id: string; claimedUntil: Date },
  now: Date = new Date()
): Promise<{ status: "released" } | { status: "kept" }> {
  const [row] = await (db as Db)
    .update(waits)
    .set({ untilAt: null, updatedAt: now })
    .where(
      and(
        eq(waits.id, input.id),
        eq(waits.state, "waiting"),
        eq(waits.untilAt, input.claimedUntil),
        sql`${waits.untilRef} NOT LIKE ${`${UNTIL_DATE_PREFIX}%`}`,
        sql`${waits.untilAt} <= ${now}`
      )
    )
    .returning({ id: waits.id });
  return row ? { status: "released" } : { status: "kept" };
}

/** How a Wait ends, as its door is told. */
export interface SettleWaitInput {
  id: string;
  to: WaitEndState;
  /** Why it ended, a stable code (`met`, `lapsed`, `owner_stopped`...). */
  outcomeCode: string;
  /** The recorded fact (`events` id) that ended it, when one did. */
  settledEventId?: string | null;
  /**
   * Only the owner may end it this way (a person's "Stop waiting now", plan
   * X6): the compare-and-set also requires this owner.
   */
  ownerId?: string;
}

export type SettleWaitResult =
  | { status: "settled"; wait: WaitRecord; eventId: string }
  | { status: "conflict"; state: WaitState }
  | { status: "not_found" };

/**
 * THE END OF A WAIT: one compare-and-set from `waiting`. The winner writes
 * the end and its event; a Wait already ended answers `conflict` with the
 * state that won (nothing written); one that does not exist (or is not the
 * given owner's) answers `not_found`.
 */
export async function settleWait(
  db: WaitsExecutor,
  input: SettleWaitInput,
  now: Date = new Date()
): Promise<SettleWaitResult> {
  return (db as Db).transaction(async (tx) => {
    const owner = input.ownerId ? eq(waits.userId, input.ownerId) : undefined;
    const [row] = await tx
      .update(waits)
      .set({
        state: input.to,
        settledAt: now,
        settledEventId: input.settledEventId ?? null,
        outcomeCode: input.outcomeCode,
        updatedAt: now,
      })
      .where(and(eq(waits.id, input.id), eq(waits.state, "waiting"), owner))
      .returning();
    if (row) {
      const wait = waitRecordOf(row);
      const eventId = await appendWaitEvent(tx, input.to, wait, now);
      return { status: "settled" as const, wait, eventId };
    }
    const [current] = await tx
      .select({ state: waits.state })
      .from(waits)
      .where(and(eq(waits.id, input.id), owner))
      .limit(1);
    return current
      ? { status: "conflict" as const, state: current.state as WaitState }
      : { status: "not_found" as const };
  });
}

type EndInput = Omit<SettleWaitInput, "to" | "outcomeCode"> & {
  outcomeCode?: string;
};

/** What it waited for came: it fires (its `then` is the caller's to run). */
export function fireWait(db: WaitsExecutor, input: EndInput, now?: Date) {
  return settleWait(
    db,
    { ...input, to: "fired", outcomeCode: input.outcomeCode ?? "met" },
    now
  );
}

/** `lapsesAt` came first: it lapses (its `onLapse` is the caller's to run). */
export function lapseWait(db: WaitsExecutor, input: EndInput, now?: Date) {
  return settleWait(
    db,
    { ...input, to: "lapsed", outcomeCode: input.outcomeCode ?? "lapsed" },
    now
  );
}

/** Its owner, or the door that made it, stops waiting. */
export function cancelWait(db: WaitsExecutor, input: EndInput, now?: Date) {
  return settleWait(
    db,
    {
      ...input,
      to: "cancelled",
      outcomeCode: input.outcomeCode ?? "cancelled",
    },
    now
  );
}

/** A person moved the subject first (plan W9: a visible line, no notice). */
export function supersedeWait(db: WaitsExecutor, input: EndInput, now?: Date) {
  return settleWait(
    db,
    {
      ...input,
      to: "superseded",
      outcomeCode: input.outcomeCode ?? "moved_first",
    },
    now
  );
}
