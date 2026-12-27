/**
 * The EVENT OUTBOX's storage (0502, durable-events plan 0cd0e3bc, E2): the
 * third store of the one outbox engine (`outbox/engine.ts`). Storage only —
 * the door (`oweEvent`, which checks the type against the fact catalog) and
 * the dispatcher (`dispatchOwed`) live in @synap/events, which this package
 * cannot reach.
 *
 *   owe (the caller's transaction) → claim (a lease, in its subject's turn)
 *   → settle: complete ⇒ `emitted_at`; incomplete ⇒ backoff, and parked at
 *   the 12th failed try (`parked_at`, counted by `reactions.parked_events`).
 *
 * Order per subject (decision E4): a row is claimed or listed only when no
 * earlier row (`seq`) of its `subject_key` is still owed and unparked. A
 * parked row stops holding its subject back.
 */
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  sql,
} from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import {
  eventOutbox,
  type EventOutboxRow,
  type OwedEventPayload,
} from "../schema/event-outbox.js";
import { events } from "../schema/events.js";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import { windowMs } from "@synap-core/types/time";
import {
  claimOutboxRow,
  defineOutboxStore,
  listDueOutboxRows,
  putBackGivenUp,
  readOutboxBacklog,
  settleOutboxRow,
  type OutboxBacklog,
} from "./outbox/engine.js";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** A row that fails this many tries is parked (decision E4). */
export const EVENT_OUTBOX_MAX_ATTEMPTS = 12;
/** Delivered rows are kept this long (decision E5). */
export const EVENT_OUTBOX_RETENTION_DAYS = 7;

/**
 * Its turn: no earlier row of the same subject is still owed. Raw SQL so the
 * outer row is named by its table, never captured by the inner alias.
 */
const IN_SUBJECT_TURN = sql.raw(
  `NOT EXISTS (SELECT 1 FROM "event_outbox" "earlier" WHERE "earlier"."subject_key" = "event_outbox"."subject_key" AND "earlier"."seq" < "event_outbox"."seq" AND "earlier"."emitted_at" IS NULL AND "earlier"."parked_at" IS NULL)`
);

/** The event outbox as a store of the one engine. */
export const EVENT_OUTBOX = defineOutboxStore({
  name: "event_outbox",
  table: eventOutbox,
  id: "id",
  attempts: "attempts",
  claimedUntil: "claimedUntil",
  settledAt: "emittedAt",
  owedAt: "createdAt",
  lastError: "lastError",
  maxAttempts: EVENT_OUTBOX_MAX_ATTEMPTS,
  parkedAt: "parkedAt",
  inTurn: IN_SUBJECT_TURN,
  order: "least-tried-first",
});

/** One fact to owe, as the door hands it to storage. */
export interface EventOutboxInsert {
  id: string;
  type: string;
  subjectKey: string;
  payload: OwedEventPayload;
  userId: string;
  workspaceId: string | null;
  cause: TransitionCause | null;
  dedupeKey: string | null;
  createdAt: Date;
  /** Held: no dispatcher takes the row before this ({@link releaseOwedEvent}). */
  claimedUntil?: Date;
}

/** What owing one fact gave: its id, and whether a producer key already held one. */
export interface OwedEventRow {
  id: string;
  createdAt: Date;
  /** The dedupe key was already owed: `id` is the first row's, nothing new. */
  duplicate: boolean;
}

/** The most rows one batched outbox INSERT carries (bind-parameter headroom). */
const OUTBOX_INSERT_CHUNK = 500;

/**
 * The run of rows from `start` that can share one INSERT: each has its own id
 * (so the result maps back), no dedupe key, and a subject no earlier row of
 * the run has.
 */
function keylessDistinctRun(
  rows: readonly EventOutboxInsert[],
  start: number
): EventOutboxInsert[] {
  const run: EventOutboxInsert[] = [];
  const subjects = new Set<string>();
  for (let i = start; i < rows.length; i++) {
    const row = rows[i];
    if (row.dedupeKey != null || !row.id || subjects.has(row.subjectKey)) break;
    subjects.add(row.subjectKey);
    run.push(row);
  }
  return run;
}

/**
 * Owe the facts — call inside the caller's transaction, in the order they
 * happened (`seq` follows the insert order). A fact whose `dedupeKey` is
 * already owed is not owed twice: its first row comes back as `duplicate`.
 */
export async function insertEventOutbox(
  tx: Db | Tx,
  rows: readonly EventOutboxInsert[]
): Promise<OwedEventRow[]> {
  const out: OwedEventRow[] = [];
  // One INSERT per row: `seq` is the owe order, and a dedupe conflict must
  // name the row it lost to. EXCEPT a run of keyless rows on distinct
  // subjects (a purge's de-index facts): nothing in it can conflict, and
  // `seq` orders a subject's own rows only (the claim waits on an earlier
  // row of the SAME subject_key), so the run is ONE insert, in chunks.
  for (let i = 0; i < rows.length;) {
    const run = keylessDistinctRun(rows, i);
    if (run.length > 1) {
      const byId = new Map<string, OwedEventRow>();
      for (let c = 0; c < run.length; c += OUTBOX_INSERT_CHUNK) {
        const inserted = await tx
          .insert(eventOutbox)
          .values(run.slice(c, c + OUTBOX_INSERT_CHUNK) as EventOutboxInsert[])
          .returning({ id: eventOutbox.id, createdAt: eventOutbox.createdAt });
        for (const r of inserted) byId.set(r.id, { ...r, duplicate: false });
      }
      for (const row of run) {
        const got = byId.get(row.id as string);
        if (!got) throw new Error(`event outbox: ${row.id} was not inserted`);
        out.push(got);
      }
      i += run.length;
      continue;
    }
    const row = rows[i++];
    const insert = tx.insert(eventOutbox).values(row);
    const returning = { id: eventOutbox.id, createdAt: eventOutbox.createdAt };
    // No key, nothing to dedupe on: a plain insert (the conflict target is
    // the partial unique index, named only when a key can meet it).
    const [inserted] = await (row.dedupeKey === null
      ? insert.returning(returning)
      : insert
          .onConflictDoNothing({
            target: eventOutbox.dedupeKey,
            where: isNotNull(eventOutbox.dedupeKey),
          })
          .returning(returning));
    if (inserted) {
      out.push({ ...inserted, duplicate: false });
      continue;
    }
    // Only a dedupe key can conflict, so it is set here.
    const [first] = await tx
      .select({ id: eventOutbox.id, createdAt: eventOutbox.createdAt })
      .from(eventOutbox)
      .where(sql`${eventOutbox.dedupeKey} = ${row.dedupeKey}`)
      .limit(1);
    if (!first) {
      throw new Error(
        `event outbox: ${row.dedupeKey} conflicted but no row holds it`
      );
    }
    out.push({ ...first, duplicate: true });
  }
  return out;
}

/**
 * Fold a projection signal into its minute's ONE trailing row (plan decision
 * E2, delivery `signal`): the first signal of the minute was owed and
 * delivered on its own (`insertEventOutbox`, its `dedupeKey`); every later
 * one lands here, on `row.dedupeKey` (the trailing key). The first fold
 * inserts the row held until `dueAt` (the minute's end: no inline dispatch
 * can claim it before, the sweeper delivers it after); each later fold
 * replaces its payload with the latest, while it is still owed and no
 * dispatcher has claimed it. Call inside the caller's transaction.
 */
export async function foldEventOutboxSignal(
  tx: Db | Tx,
  row: EventOutboxInsert & { dedupeKey: string },
  dueAt: Date
): Promise<OwedEventRow> {
  const returning = { id: eventOutbox.id, createdAt: eventOutbox.createdAt };
  const [folded] = await tx
    .insert(eventOutbox)
    .values({ ...row, claimedUntil: dueAt })
    .onConflictDoUpdate({
      target: eventOutbox.dedupeKey,
      targetWhere: isNotNull(eventOutbox.dedupeKey),
      set: {
        payload: sql`excluded.payload`,
        workspaceId: sql`excluded.workspace_id`,
        cause: sql`excluded.cause`,
      },
      // Already delivered, or already TAKEN by a dispatcher (a fold racing
      // the minute's end): the next minute's signal carries the state on.
      // `attempts`, not `claimed_until`: the held row's `claimed_until` is
      // its minute's end, so only a claim's `attempts + 1` says it was taken.
      // A payload changed under a claim would be marked delivered unsent.
      setWhere: and(isNull(eventOutbox.emittedAt), eq(eventOutbox.attempts, 0)),
    })
    .returning(returning);
  if (folded) {
    return { ...folded, duplicate: folded.id !== row.id };
  }
  const [held] = await tx
    .select(returning)
    .from(eventOutbox)
    .where(eq(eventOutbox.dedupeKey, row.dedupeKey))
    .limit(1);
  if (!held) {
    throw new Error(
      `event outbox: ${row.dedupeKey} conflicted but no row holds it`
    );
  }
  return { ...held, duplicate: true };
}

/**
 * End the hold a row was owed with, so its door can dispatch it. `attempts`
 * is 0 only while it was never claimed: a hold that ran out and was taken by
 * a dispatcher is that dispatcher's lease, and is left alone.
 */
export async function releaseOwedEvent(db: Db, id: string): Promise<void> {
  await db
    .update(eventOutbox)
    .set({ claimedUntil: null })
    .where(
      and(
        eq(eventOutbox.id, id),
        isNull(eventOutbox.emittedAt),
        eq(eventOutbox.attempts, 0)
      )
    );
}

/** Take the row for one dispatch, or `null` (done, parked, held, or not its turn). */
export async function claimOwedEvent(
  db: Db,
  id: string
): Promise<EventOutboxRow | null> {
  return claimOutboxRow(EVENT_OUTBOX, db, id);
}

/**
 * Record a dispatch's outcome. Incomplete: backs off, keeping progress; the
 * 12th failed try parks the row (`parked: true`).
 *
 * Only while the caller still holds its claim (`claim`: the row its
 * `claimOwedEvent` returned): a dispatcher whose lease lapsed and was taken
 * by a later claim writes nothing (`settled: false`), so it can never null
 * the later `emitted_at` or drop what the later attempt `delivered`.
 */
export async function settleOwedEvent(
  db: Db,
  id: string,
  outcome: {
    eventId: string | null;
    delivered: string[];
    complete: boolean;
    error?: string | null;
  },
  claim: Pick<EventOutboxRow, "attempts">
): Promise<{ parked: boolean; settled: boolean }> {
  return settleOutboxRow(
    EVENT_OUTBOX,
    db,
    id,
    {
      complete: outcome.complete,
      error: outcome.complete ? null : outcome.error,
      progress: { eventId: outcome.eventId, delivered: outcome.delivered },
    },
    { attempts: claim.attempts }
  );
}

/** Owed rows whose backoff lapsed and whose turn has come, least-tried first. */
export async function listDueOwedEvents(
  db: Db,
  limit = 100
): Promise<string[]> {
  return listDueOutboxRows(EVENT_OUTBOX, db, limit);
}

/** The age a row must reach before the push dispatcher lists it, in ms. */
export const FRESH_OWED_MIN_AGE_MS = windowMs("freshOwedMinAge");

/** SQL: rows owed and never tried, not yet delivered, parked or leased. */
const untriedOwed = () =>
  and(
    isNull(eventOutbox.emittedAt),
    isNull(eventOutbox.parkedAt),
    eq(eventOutbox.attempts, 0),
    sql`(${eventOutbox.claimedUntil} IS NULL OR ${eventOutbox.claimedUntil} < now())`
  );

/**
 * The rows owed and NEVER yet tried, in their subject's turn, in owe order,
 * at most `limit`: what the push dispatcher (`event_outbox_owed` NOTIFY,
 * migration 0552) delivers. A row is listed only once it is `minAgeMs` old
 * (by the DATABASE clock): the door that owed it dispatches it inline, in
 * owe order, right after its commit (after flushing its held echoes), and
 * that normally wins; the listener firing 50 ms after the COMMIT would
 * otherwise claim a later fact first, or write a row the echo then hits the
 * unique key of. The claim still keeps a row from two dispatchers. A row
 * already tried is its backoff's, the sweeper's. A held signal's lease
 * (`claimed_until` in the future) keeps it out.
 */
export async function listFreshOwedEvents(
  db: Db,
  limit = 100,
  minAgeMs = FRESH_OWED_MIN_AGE_MS
): Promise<string[]> {
  const rows = await db
    .select({ id: eventOutbox.id })
    .from(eventOutbox)
    .where(
      and(
        untriedOwed(),
        sql`${eventOutbox.createdAt} <= now() - make_interval(secs => ${minAgeMs / 1000})`,
        IN_SUBJECT_TURN
      )
    )
    .orderBy(eventOutbox.seq)
    .limit(limit);
  return rows.map((r) => r.id);
}

/**
 * Milliseconds until the oldest owed, untried row that is still too young
 * for {@link listFreshOwedEvents} comes of age (database clock), or null
 * when none waits. The push listener re-arms on it, so the age floor delays
 * a row by that much and never leaves it to the sweeper.
 */
export async function freshOwedRipensInMs(
  db: Db,
  minAgeMs = FRESH_OWED_MIN_AGE_MS
): Promise<number | null> {
  const [row] = await db
    .select({
      ms: sql<
        string | number | null
      >`extract(epoch from (min(${eventOutbox.createdAt}) + make_interval(secs => ${minAgeMs / 1000}) - now())) * 1000`,
    })
    .from(eventOutbox)
    .where(
      and(
        untriedOwed(),
        sql`${eventOutbox.createdAt} > now() - make_interval(secs => ${minAgeMs / 1000})`
      )
    );
  return row?.ms == null ? null : Math.max(0, Number(row.ms));
}

/**
 * The rows of ONE subject and type still owed (not delivered, not parked),
 * owed in the last `withinMs`, in owe order: for a door whose fact was owed
 * by a statement that does not hand its id back (`transitionProposal`'s
 * review fact), so it can still deliver it inline after the commit. Read on
 * the subject's partial index, bounded in time.
 */
export async function listUndeliveredOwedOf(
  db: Db,
  subjectKey: string,
  type: string,
  withinMs = 10 * 60_000
): Promise<string[]> {
  const rows = await db
    .select({ id: eventOutbox.id })
    .from(eventOutbox)
    .where(
      and(
        eq(eventOutbox.subjectKey, subjectKey),
        eq(eventOutbox.type, type),
        isNull(eventOutbox.emittedAt),
        isNull(eventOutbox.parkedAt),
        sql`${eventOutbox.createdAt} > now() - make_interval(secs => ${withinMs / 1000})`
      )
    )
    .orderBy(eventOutbox.seq);
  return rows.map((r) => r.id);
}

/**
 * The data of a fact still owed (or parked), or `null` once its `events` row
 * holds it. For a fact's own reader that may ask before the delivery: read
 * this FIRST, then the log, so a delivery between the two hides nothing.
 */
export async function undeliveredOwedData(
  db: Db,
  id: string
): Promise<Record<string, unknown> | null> {
  const [row] = await db
    .select({ payload: eventOutbox.payload })
    .from(eventOutbox)
    .where(and(eq(eventOutbox.id, id), isNull(eventOutbox.emittedAt)))
    .limit(1);
  return row?.payload.data ?? null;
}

/** The rows of these ids in owe order (`seq`), for an inline dispatch. */
export async function orderOwedEvents(
  db: Db,
  ids: readonly string[]
): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: eventOutbox.id })
    .from(eventOutbox)
    .where(inArray(eventOutbox.id, [...ids]))
    .orderBy(eventOutbox.seq);
  return rows.map((r) => r.id);
}

/**
 * Is the fact's ONE `events` row already there (a door that logged it under
 * the owed id and time, or an earlier attempt)? The dispatcher then adopts
 * it instead of appending a duplicate the repository would log as a failed
 * append. Bounded by the row's own timestamp (`events` is a hypertable, and
 * its key is (id, timestamp)).
 */
export async function owedEventLogged(
  db: Db,
  id: string,
  at: Date
): Promise<boolean> {
  const rows = await db
    .select({ id: events.id })
    // read-guard: equality on the row's own timestamp prunes to one chunk
    .from(events)
    .where(and(eq(events.id, id), eq(events.timestamp, at)))
    .limit(1);
  return rows.length > 0;
}

/** Drop delivered rows past retention; an owed or parked row is never dropped. */
export async function pruneOwedEvents(db: Db): Promise<number> {
  const rows = await db
    .delete(eventOutbox)
    .where(
      and(
        isNotNull(eventOutbox.emittedAt),
        lt(
          eventOutbox.emittedAt,
          sql`now() - make_interval(days => ${EVENT_OUTBOX_RETENTION_DAYS})`
        )
      )
    )
    .returning({ id: eventOutbox.id });
  return rows.length;
}

/** The event outbox's backlog (pod health's delivery read). */
export async function readEventOutboxBacklog(
  db: Db,
  cap: number
): Promise<OutboxBacklog> {
  return readOutboxBacklog(EVENT_OUTBOX, db, { cap, typeColumn: "type" });
}

/** Put given-up rows back for the sweeper (`putBackGivenUp`). */
export async function putBackParkedEvents(
  db: Db,
  cap: number
): Promise<number> {
  return putBackGivenUp(EVENT_OUTBOX, db, cap);
}

/** How many rows are parked, and the oldest one's time (the health metric). */
export async function countParkedEvents(
  db: Db
): Promise<{ parked: number; oldest: Date | null }> {
  const [row] = await db
    .select({
      parked: sql<number>`count(*)::int`,
      oldest: sql<Date | null>`min(${eventOutbox.parkedAt})`,
    })
    .from(eventOutbox)
    .where(isNotNull(eventOutbox.parkedAt));
  return {
    parked: Number(row?.parked ?? 0),
    oldest: row?.oldest ? new Date(row.oldest) : null,
  };
}

/** One type's parks on the UTC day of its newest park. */
export interface ParkedEventTypeSummary {
  type: string;
  /** The UTC day (`YYYY-MM-DD`) of the type's newest park: the card's day. */
  day: string;
  /** Rows of the type parked on that UTC day. */
  count: number;
  /** The newest parked row's `<subjectType>:<subjectId>`. */
  lastSubjectKey: string;
  /** Its last delivery error (what the 12th try said), or null. */
  lastError: string | null;
}

/**
 * Per type in `types`, its NEWEST row parked at or after `since`, and how
 * many rows of the type parked on that row's UTC day (the parked-events
 * signal, plan E2). The day comes from the rows, never from the caller's
 * clock: a row parked at 23:59:58 and signalled at 00:00:02 counts on its
 * own day. A type with no park since `since` is left out. Bounds are bound
 * as text: a Date bind crashes postgres.js 3.4.8 on the pod image.
 */
export async function summarizeParkedEventTypes(
  db: Db,
  types: readonly string[],
  since: Date
): Promise<ParkedEventTypeSummary[]> {
  if (types.length === 0) return [];
  const sinceIso = since.toISOString();
  const out: ParkedEventTypeSummary[] = [];
  for (const type of [...new Set(types)]) {
    const [last] = await db
      .select({
        subjectKey: eventOutbox.subjectKey,
        lastError: eventOutbox.lastError,
        parkedAt: eventOutbox.parkedAt,
      })
      .from(eventOutbox)
      .where(
        and(
          eq(eventOutbox.type, type),
          isNotNull(eventOutbox.parkedAt),
          sql`${eventOutbox.parkedAt} >= ${sinceIso}::timestamptz`
        )
      )
      .orderBy(desc(eventOutbox.parkedAt))
      .limit(1);
    if (!last?.parkedAt) continue;
    const day = new Date(last.parkedAt).toISOString().slice(0, 10);
    const dayStart = `${day}T00:00:00.000Z`;
    const [counted] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(eventOutbox)
      .where(
        and(
          eq(eventOutbox.type, type),
          isNotNull(eventOutbox.parkedAt),
          sql`${eventOutbox.parkedAt} >= ${dayStart}::timestamptz`,
          sql`${eventOutbox.parkedAt} < ${dayStart}::timestamptz + interval '1 day'`
        )
      );
    out.push({
      type,
      day,
      count: Number(counted?.n ?? 0),
      lastSubjectKey: last.subjectKey,
      lastError: last.lastError ?? null,
    });
  }
  return out;
}
