/**
 * The transition OUTBOX's state machine (0324, review D8), a store of the one
 * outbox engine (`services/outbox/engine.ts`). Storage only — the
 * dispatcher that appends the log row and runs the fan-out is
 * `dispatchLifecycleTransition` (@synap/events), which this package cannot
 * reach.
 *
 *   insert (inside the CAS tx) → claim (a lease) → settle:
 *     complete ⇒ `emitted_at`, never claimed again;
 *     incomplete ⇒ progress kept (`event_id`, `delivered`), lease turned into
 *     a backoff, the sweeper's `listDueTransitions` picks it up when it lapses.
 *
 * Exactly once per transitionId: the claim is a conditional UPDATE, so two
 * dispatchers never hold one row; the log row's id IS the transitionId; each
 * delivered fan-out key is recorded and skipped on a retry.
 */
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../../schema/index.js";
import {
  lifecycleTransitionOutbox,
  type LifecycleTransitionOutboxRow,
} from "../../schema/lifecycle-transition-outbox.js";
import type { AnyTransitionPayload } from "@synap-core/types/lifecycle";
import {
  claimOutboxRow,
  defineOutboxStore,
  listDueOutboxRows,
  OUTBOX_LEASE_SECONDS,
  OUTBOX_MAX_BACKOFF_SECONDS,
  OUTBOX_SWEEP_GRACE_SECONDS,
  settleOutboxRow,
} from "../outbox/engine.js";

type Db = PostgresJsDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** How long one dispatcher holds a row before another may take it. */
export const TRANSITION_OUTBOX_LEASE_SECONDS = OUTBOX_LEASE_SECONDS;
/** Retry backoff ceiling (2^attempts seconds, capped). */
export const TRANSITION_OUTBOX_MAX_BACKOFF_SECONDS = OUTBOX_MAX_BACKOFF_SECONDS;
/** The sweeper leaves fresh rows to the inline dispatch that follows the move. */
export const TRANSITION_OUTBOX_SWEEP_GRACE_SECONDS = OUTBOX_SWEEP_GRACE_SECONDS;

/**
 * This outbox as a store of the one engine (services/outbox/engine.ts). No
 * attempt ceiling (a row is retried hourly forever: holds live here, it is
 * never dropped) and least-tried first.
 */
export const TRANSITION_OUTBOX = defineOutboxStore({
  name: "lifecycle_transition_outbox",
  table: lifecycleTransitionOutbox,
  id: "transitionId",
  attempts: "attempts",
  claimedUntil: "claimedUntil",
  settledAt: "emittedAt",
  owedAt: "createdAt",
  lastError: "lastError",
  maxAttempts: null,
  order: "least-tried-first",
});

export interface ClaimedTransition {
  transition: AnyTransitionPayload;
  emitContext: Record<string, unknown>;
  eventId: string | null;
  delivered: string[];
  attempts: number;
}

/**
 * Owe the transitions' events — call inside the CAS transaction. Any subject
 * (entity, goal, session); a bulk move owes one row per moved thing.
 */
export async function insertTransitionOutbox(
  tx: Db | Tx,
  transitions: AnyTransitionPayload | readonly AnyTransitionPayload[],
  emitContext: Record<string, unknown> = {}
): Promise<void> {
  const list = ([] as AnyTransitionPayload[]).concat(transitions);
  if (list.length === 0) return;
  await tx.insert(lifecycleTransitionOutbox).values(
    list.map((transition) => ({
      transitionId: transition.transitionId,
      transition,
      emitContext,
    }))
  );
}

/** Take the row for one dispatch, or `null` (done, or held by another). */
export async function claimTransitionOutbox(
  db: Db,
  transitionId: string
): Promise<ClaimedTransition | null> {
  const row = await claimOutboxRow(TRANSITION_OUTBOX, db, transitionId);
  return row ? toClaimed(row) : null;
}

function toClaimed(row: LifecycleTransitionOutboxRow): ClaimedTransition {
  return {
    transition: withSubject(row.transition as AnyTransitionPayload),
    emitContext: (row.emitContext ?? {}) as Record<string, unknown>,
    eventId: row.eventId,
    delivered: row.delivered ?? [],
    attempts: row.attempts,
  };
}

/**
 * A row owed before transitions named their subject (W1) is an entity move:
 * `subjectType` / `subjectId` are filled from `entityId` on the way out.
 */
function withSubject(t: AnyTransitionPayload): AnyTransitionPayload {
  if (t.subjectType) return t;
  const legacy = t as Omit<AnyTransitionPayload, "subjectType"> & {
    entityId: string;
  };
  return {
    ...legacy,
    subjectType: "entity",
    subjectId: legacy.entityId,
  } as AnyTransitionPayload;
}

/** Record a dispatch's outcome; an incomplete one backs off, keeping progress. */
export async function settleTransitionOutbox(
  db: Db,
  transitionId: string,
  outcome: {
    eventId: string | null;
    delivered: string[];
    complete: boolean;
    error?: string | null;
  }
): Promise<void> {
  await settleOutboxRow(TRANSITION_OUTBOX, db, transitionId, {
    complete: outcome.complete,
    // A complete delivery clears the last error.
    error: outcome.complete ? null : outcome.error,
    progress: { eventId: outcome.eventId, delivered: outcome.delivered },
  });
}

/**
 * Pending rows whose lease or backoff has lapsed: the least-tried first, then
 * the oldest. A row that keeps failing is retried at most hourly (the capped
 * backoff, its `last_error` kept) and queues BEHIND every row tried fewer
 * times, so no number of poison rows can fill the sweep ahead of a new move
 * (finding 5226a61b: oldest-first let 400 failing rows take every slot).
 */
export async function listDueTransitions(
  db: Db,
  limit = 100
): Promise<string[]> {
  return listDueOutboxRows(TRANSITION_OUTBOX, db, limit);
}
