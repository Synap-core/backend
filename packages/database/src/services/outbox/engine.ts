/**
 * THE outbox ENGINE (durable-events plan 0cd0e3bc, E1): the one claim,
 * settle, backoff and due-list every outbox table runs on. Storage only; each
 * store's dispatcher lives in @synap/events, which this package cannot reach.
 *
 *   owe (the caller's transaction) → claim (a lease) → settle:
 *     complete ⇒ the store's `settledAt` stamp, never claimed again;
 *     incomplete ⇒ the caller's progress kept, the lease turned into a
 *     backoff (2^attempts seconds, capped), and the sweeper's due-list picks
 *     the row up when it lapses.
 *
 * A STORE names its table and the columns the engine moves (`OutboxStore`).
 * Today: the lifecycle transition outbox (`transition-outbox.ts`, 0324) and
 * the inbound delivery outbox (`inbound-delivery-outbox.ts`, 0372). How a
 * row is owed (its insert, its dedupe) and what a dispatch records as
 * progress stay with the store; the lease, the backoff and the due order are
 * here, once. Tripwire: `one-outbox-engine.tripwire.test.ts`
 * (@synap-core/types, lifecycle/).
 *
 * Exactly once per row: the claim is a conditional UPDATE, so two
 * dispatchers never hold one row.
 */
import {
  and,
  asc,
  eq,
  getTableColumns,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { PgColumn, PgTable, PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../../schema/index.js";

type Db = PostgresJsDatabase<typeof schema>;

/** How long one dispatcher holds a row before another may take it. */
export const OUTBOX_LEASE_SECONDS = 120;
/** Retry backoff ceiling (2^attempts seconds, capped). */
export const OUTBOX_MAX_BACKOFF_SECONDS = 3600;
/** The sweeper leaves fresh rows to the inline dispatch that follows the owe. */
export const OUTBOX_SWEEP_GRACE_SECONDS = 30;
/**
 * The backoff exponent cap: `power(2, 1024)` is a float8 overflow, and every
 * lease adds an attempt (2^12 = 4096 is already past the ceiling).
 */
const BACKOFF_EXPONENT_CAP = 12;

type ColumnKey<T extends PgTable> = Extract<keyof T["$inferSelect"], string>;

/** One outbox table, as the engine sees it. */
export interface OutboxStore<T extends PgTable> {
  /** For logs and errors. */
  readonly name: string;
  readonly table: T;
  /** The row's key (the claim and the settle name a row by it). */
  readonly id: ColumnKey<T>;
  /** Claims so far (each claim adds one). */
  readonly attempts: ColumnKey<T>;
  /** A dispatcher's lease, then the retry backoff. NULL = due now. */
  readonly claimedUntil: ColumnKey<T>;
  /** Set = delivered, never claimed again. */
  readonly settledAt: ColumnKey<T>;
  /** When the row was owed (the sweep grace and the due order read it). */
  readonly owedAt: ColumnKey<T>;
  readonly lastError: ColumnKey<T>;
  readonly leaseSeconds: number;
  readonly maxBackoffSeconds: number;
  readonly sweepGraceSeconds: number;
  /**
   * Attempts after which the sweeper stops listing the row (a store with
   * `parkedAt` parks it instead); null = never.
   */
  readonly maxAttempts: number | null;
  /**
   * `least-tried-first`: a row that keeps failing queues BEHIND every row
   * tried fewer times, so no number of poison rows can fill the sweep ahead
   * of a new one (finding 5226a61b: oldest-first let 400 failing rows take
   * every slot). `oldest-first`: by `owedAt` alone.
   */
  readonly order: "least-tried-first" | "oldest-first";
  /**
   * Set = a row that fails its `maxAttempts`-th try is PARKED (stamped here):
   * never claimed or listed again until a person deals with it, and it no
   * longer holds back the rows owed after it (`inTurn`). Unset = the row
   * stays owed (the sweeper may still stop listing it at `maxAttempts`).
   */
  readonly parkedAt?: ColumnKey<T>;
  /**
   * Extra condition for a row to be claimed or listed: its turn has come
   * (the event outbox: no earlier row of the same subject still owed, so
   * one subject's facts are delivered in order). Unset = any row.
   */
  readonly inTurn?: SQL;
}

/** Declare a store; the defaults are the engine's constants. */
export function defineOutboxStore<T extends PgTable>(
  store: Omit<
    OutboxStore<T>,
    "leaseSeconds" | "maxBackoffSeconds" | "sweepGraceSeconds"
  > &
    Partial<
      Pick<
        OutboxStore<T>,
        "leaseSeconds" | "maxBackoffSeconds" | "sweepGraceSeconds"
      >
    >
): OutboxStore<T> {
  return {
    leaseSeconds: OUTBOX_LEASE_SECONDS,
    maxBackoffSeconds: OUTBOX_MAX_BACKOFF_SECONDS,
    sweepGraceSeconds: OUTBOX_SWEEP_GRACE_SECONDS,
    ...store,
  };
}

function col<T extends PgTable>(
  store: OutboxStore<T>,
  key: ColumnKey<T>
): PgColumn {
  const c = (getTableColumns(store.table) as Record<string, PgColumn>)[key];
  if (!c) throw new Error(`outbox ${store.name}: no column ${key}`);
  return c;
}

/**
 * Due now: not settled, not parked, no lease (or a lease or backoff that has
 * lapsed), and its turn has come.
 */
function claimable<T extends PgTable>(store: OutboxStore<T>): SQL {
  const claimedUntil = col(store, store.claimedUntil);
  return and(
    isNull(col(store, store.settledAt)),
    store.parkedAt ? isNull(col(store, store.parkedAt)) : undefined,
    or(isNull(claimedUntil), lt(claimedUntil, sql`now()`)),
    store.inTurn
  ) as SQL;
}

/**
 * The retry backoff after an incomplete settle: 2^attempts seconds, capped.
 * Cap BEFORE the cast: `power(2, 31)::int` overflows, the settle fails, and
 * the row comes back every lease instead of every hour (finding 5226a61b:
 * 400 such rows starved the sweep for 10 days). Cap the exponent too.
 */
function outboxBackoffSql<T extends PgTable>(store: OutboxStore<T>): SQL {
  return sql`now() + make_interval(secs => least(power(2, least(${col(store, store.attempts)}, ${sql.raw(String(BACKOFF_EXPONENT_CAP))})), ${store.maxBackoffSeconds})::int)`;
}

/** Take the row for one dispatch, or `null` (settled, or held by another). */
export async function claimOutboxRow<T extends PgTable>(
  store: OutboxStore<T>,
  db: Db,
  id: string
): Promise<T["$inferSelect"] | null> {
  const attempts = col(store, store.attempts);
  const set = {
    [store.attempts]: sql`${attempts} + 1`,
    [store.claimedUntil]: sql`now() + make_interval(secs => ${store.leaseSeconds})`,
  } as unknown as PgUpdateSetSource<T>;
  const rows = (await db
    .update(store.table)
    .set(set)
    .where(and(eq(col(store, store.id), id), claimable(store)))
    .returning()) as T["$inferSelect"][];
  return rows[0] ?? null;
}

/**
 * Record a dispatch's outcome. `progress` = the store's own columns a
 * dispatch advances (delivered keys, the log row's id); an incomplete settle
 * backs off, keeping that progress. `lastError` = `error`, else "incomplete"
 * for an incomplete settle (a complete one may still say why nothing fired).
 * A store with `parkedAt` parks a row whose incomplete settle ends its
 * `maxAttempts`-th try; `parked: true` then says so.
 *
 * THE LEASE (`lease`): the settle applies only while the row is still the
 * caller's claim, i.e. its `attempts` is the value the claim returned. Every
 * claim adds one, so a dispatcher whose lease lapsed and was taken by a later
 * claim matches nothing: it can neither clear the later settle's stamp nor
 * overwrite its progress (`settled: false`, nothing written). A lapsed lease
 * nobody took is still the caller's, and its settle lands. `attempts`, never
 * `claimed_until`: a timestamp read back into JS loses its microseconds and
 * would never compare equal. Without `lease` the settle is unconditional
 * (the stores that do not pass one yet).
 */
export async function settleOutboxRow<T extends PgTable>(
  store: OutboxStore<T>,
  db: Db,
  id: string,
  outcome: {
    complete: boolean;
    error?: string | null;
    progress?: Partial<T["$inferInsert"]>;
  },
  lease?: { attempts: number }
): Promise<{ parked: boolean; settled: boolean }> {
  const parks =
    !outcome.complete && store.parkedAt && store.maxAttempts !== null
      ? sql`CASE WHEN ${col(store, store.attempts)} >= ${store.maxAttempts} THEN now() END`
      : null;
  const set = {
    ...(outcome.progress ?? {}),
    [store.lastError]:
      outcome.error ?? (outcome.complete ? null : "incomplete"),
    [store.settledAt]: outcome.complete ? sql`now()` : null,
    [store.claimedUntil]: outcome.complete ? null : outboxBackoffSql(store),
    ...(parks && store.parkedAt ? { [store.parkedAt]: parks } : {}),
  } as unknown as PgUpdateSetSource<T>;
  const idCol = col(store, store.id);
  const query = db
    .update(store.table)
    .set(set)
    .where(
      lease
        ? and(eq(idCol, id), eq(col(store, store.attempts), lease.attempts))
        : eq(idCol, id)
    );
  if (!lease && (!parks || !store.parkedAt)) {
    await query;
    return { parked: false, settled: true };
  }
  const rows = (await query.returning({
    id: idCol,
    ...(store.parkedAt ? { parkedAt: col(store, store.parkedAt) } : {}),
  })) as Array<{ id: string; parkedAt?: Date | null }>;
  const row = rows[0];
  return {
    parked: Boolean(parks && row?.parkedAt != null),
    settled: row !== undefined,
  };
}

/**
 * Unsettled rows whose lease or backoff has lapsed and that are past the
 * sweep grace, in the store's order; at most `limit` ids.
 */
export async function listDueOutboxRows<T extends PgTable>(
  store: OutboxStore<T>,
  db: Db,
  limit = 100
): Promise<string[]> {
  const idCol = col(store, store.id);
  const owedAt = col(store, store.owedAt);
  const attempts = col(store, store.attempts);
  const rows = (await db
    .select({ id: idCol })
    .from(store.table as PgTable)
    .where(
      and(
        claimable(store),
        // A store that PARKS lists a row at its ceiling too: a last try that
        // never settled (a crash, a settle that threw) is claimed once more
        // and parked by that settle, never left unlisted and unparked, which
        // would hold its subject's later rows back forever (`inTurn`).
        store.maxAttempts === null || store.parkedAt
          ? undefined
          : lt(attempts, store.maxAttempts),
        lt(
          owedAt,
          sql`now() - make_interval(secs => ${store.sweepGraceSeconds})`
        )
      )
    )
    .orderBy(
      ...(store.order === "least-tried-first"
        ? [asc(attempts), asc(owedAt)]
        : [asc(owedAt)])
    )
    .limit(limit)) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}
