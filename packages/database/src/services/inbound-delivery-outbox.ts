/**
 * The inbound delivery OUTBOX's state machine (0372, pipeline-health W1).
 * Storage only — the dispatcher that fans the automation event out is
 * `dispatchInboundDelivery` (@synap/events), which this package cannot reach.
 * A store of the one outbox engine (`outbox/engine.ts`), as the lifecycle
 * transition outbox (transition-outbox.ts) is:
 *
 *   record (in the door, before its 200) → claim (a lease) → settle:
 *     complete ⇒ `dispatched_at` (the door owes nothing more: the event
 *     reached the queue, or there was nothing to fire and `last_error` says
 *     why), never claimed again;
 *     incomplete ⇒ `delivered` kept, the lease turned into a backoff, and the
 *     sweeper's `listDueInboundDeliveries` picks the row up when it lapses.
 *
 * Exactly once per sender delivery: `(subscription_id, delivery_id)` is a
 * unique index, so a redelivery is recorded once (`duplicate: true`), and the
 * claim is a conditional UPDATE, so two dispatchers never hold one row.
 */
import { and, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import {
  inboundDeliveries,
  type InboundArrival,
  type InboundDeliveryRow,
} from "../schema/inbound-deliveries.js";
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

/**
 * A row still undelivered after this many attempts is left for a person
 * (with ~1 h backoffs, about half a day of retries); its `last_error` says why.
 */
export const INBOUND_DELIVERY_MAX_ATTEMPTS = 20;
/** Delivered rows are kept this long (GitHub keeps its own log 3 days). */
export const INBOUND_DELIVERY_RETENTION_DAYS = 14;

/**
 * This outbox as a store of the one engine (services/outbox/engine.ts): the
 * sweeper stops after `INBOUND_DELIVERY_MAX_ATTEMPTS`, oldest first; the
 * lease, backoff ceiling and sweep grace are the engine's defaults.
 */
export const INBOUND_DELIVERY_OUTBOX = defineOutboxStore({
  name: "inbound_deliveries",
  table: inboundDeliveries,
  id: "id",
  attempts: "attempts",
  claimedUntil: "claimedUntil",
  settledAt: "dispatchedAt",
  owedAt: "receivedAt",
  lastError: "lastError",
  maxAttempts: INBOUND_DELIVERY_MAX_ATTEMPTS,
  order: "oldest-first",
});

/**
 * The doors that store into `inbound_deliveries` with no inbound source (0500):
 * `n8n` (the n8n inbox), `github-app` (the code-host events the Control Plane
 * forwards from the Synap GitHub App, `POST /api/code-host/events`), and the
 * provider webhooks of `routers/webhooks-inbound.ts`: `calcom`,
 * `unipile`, `fireflies`, `postiz`, `mailgun`;
 * and `channel-gateway` (a linked chat app's messages, apps/api).
 */
export const INBOUND_DELIVERY_SOURCES = [
  "n8n",
  "github-app",
  "calcom",
  "unipile",
  "fireflies",
  "postiz",
  "mailgun",
  "channel-gateway",
] as const;
export type InboundDeliverySource = (typeof INBOUND_DELIVERY_SOURCES)[number];

/**
 * Where a delivery came in: an inbound source (`subscriptionId`), or a door
 * with no source (`source`, 0500). Exactly one.
 */
export type RecordInboundDeliveryInput = (
  | { subscriptionId: string; source?: never }
  | { source: InboundDeliverySource; subscriptionId?: never }
) & {
  userId: string;
  workspaceId: string | null;
  deliveryId?: string | null;
  event?: string | null;
  payload: unknown;
};

/**
 * Store one delivery. `duplicate: true` = the sender already delivered this id
 * to this subscription (or, for a door with no source, to this person through
 * this door): `id` is the first row, and nothing new was stored.
 */
export async function recordInboundDelivery(
  db: Db,
  input: RecordInboundDeliveryInput
): Promise<{ id: string; duplicate: boolean }> {
  const deliveryId = input.deliveryId ?? null;
  const source: InboundDeliverySource | null = input.source ?? null;
  const subscriptionId: string | null = input.subscriptionId ?? null;
  if ((source === null) === (subscriptionId === null)) {
    throw new Error(
      "an inbound delivery names its subscription or its source, exactly one"
    );
  }
  const insert = db.insert(inboundDeliveries).values({
    subscriptionId,
    source,
    userId: input.userId,
    workspaceId: input.workspaceId,
    deliveryId,
    event: input.event ?? null,
    payload: input.payload ?? null,
  });
  // The conflict target is the partial unique index of the row's origin.
  const [row] = await (
    source !== null
      ? insert.onConflictDoNothing({
          target: [
            inboundDeliveries.source,
            inboundDeliveries.userId,
            inboundDeliveries.deliveryId,
          ],
          where: sql`${inboundDeliveries.subscriptionId} IS NULL AND ${inboundDeliveries.deliveryId} IS NOT NULL`,
        })
      : insert.onConflictDoNothing({
          target: [
            inboundDeliveries.subscriptionId,
            inboundDeliveries.deliveryId,
          ],
          where: isNotNull(inboundDeliveries.deliveryId),
        })
  ).returning({ id: inboundDeliveries.id });
  if (row) return { id: row.id, duplicate: false };
  // Only a delivery id can conflict, so it is set here.
  const [first] = await db
    .select({ id: inboundDeliveries.id })
    .from(inboundDeliveries)
    .where(
      and(
        source !== null
          ? and(
              isNull(inboundDeliveries.subscriptionId),
              eq(inboundDeliveries.source, source),
              eq(inboundDeliveries.userId, input.userId)
            )
          : eq(inboundDeliveries.subscriptionId, subscriptionId as string),
        eq(inboundDeliveries.deliveryId, deliveryId as string)
      )
    )
    .limit(1);
  if (!first) {
    throw new Error(
      `inbound delivery ${deliveryId} conflicted but no row holds it`
    );
  }
  return { id: first.id, duplicate: true };
}

/** Take the row for one dispatch, or `null` (done, or held by another). */
export async function claimInboundDelivery(
  db: Db,
  id: string
): Promise<InboundDeliveryRow | null> {
  return claimOutboxRow(INBOUND_DELIVERY_OUTBOX, db, id);
}

/** Record a dispatch's outcome; an incomplete one backs off, keeping progress. */
export async function settleInboundDelivery(
  db: Db,
  id: string,
  outcome: {
    delivered: string[];
    complete: boolean;
    error?: string | null;
    /** What a service's typed act made of it (0577); kept across a retry. */
    arrival?: InboundArrival | null;
  }
): Promise<void> {
  await settleOutboxRow(INBOUND_DELIVERY_OUTBOX, db, id, {
    complete: outcome.complete,
    // A complete settle may still say why nothing fired (no space).
    error: outcome.error,
    progress: {
      delivered: outcome.delivered,
      ...(outcome.arrival !== undefined ? { arrival: outcome.arrival } : {}),
    },
  });
}

/** Undelivered rows whose lease or backoff has lapsed, oldest first. */
export async function listDueInboundDeliveries(
  db: Db,
  limit = 100
): Promise<string[]> {
  return listDueOutboxRows(INBOUND_DELIVERY_OUTBOX, db, limit);
}

/** The inbound door's backlog (pod health's delivery read). */
export async function readInboundDeliveryBacklog(
  db: Db,
  cap: number
): Promise<OutboxBacklog> {
  return readOutboxBacklog(INBOUND_DELIVERY_OUTBOX, db, {
    cap,
    typeColumn: "event",
  });
}

/** Put given-up rows back for the sweeper (`putBackGivenUp`). */
export async function putBackGivenUpInboundDeliveries(
  db: Db,
  cap: number
): Promise<number> {
  return putBackGivenUp(INBOUND_DELIVERY_OUTBOX, db, cap);
}

/** Drop delivered rows past retention; an undelivered row is never dropped. */
export async function pruneInboundDeliveries(db: Db): Promise<number> {
  const rows = await db
    .delete(inboundDeliveries)
    .where(
      and(
        isNotNull(inboundDeliveries.dispatchedAt),
        lt(
          inboundDeliveries.dispatchedAt,
          sql`now() - make_interval(days => ${INBOUND_DELIVERY_RETENTION_DAYS})`
        )
      )
    )
    .returning({ id: inboundDeliveries.id });
  return rows.length;
}
