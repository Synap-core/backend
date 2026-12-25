/**
 * WHAT AN INBOUND WEBHOOK SOURCE RECEIVED (0372): the read behind the source
 * page's "what came in". One row per authenticated delivery
 * (`inbound_deliveries`), newest first, keyset-paged.
 *
 * LEAN by design: never the payload (a body an outside service sent is read
 * nowhere but by the automation it fires), only what answers "what happened
 * to it": the event, when it arrived, and ONE state derived here, once, from
 * the outbox columns (`dispatchInboundDelivery`, @synap/events):
 *
 *   delivered        dispatched, and the event was handed to the rule matcher
 *   retrying         owed: the fan-out did not reach the queue, the sweeper
 *                    retries at `nextTryAt` (attempts < the cap)
 *   failed           owed and past the cap: left for a person, `lastError`
 *                    says why
 *   nothing_reacted  dispatched, but nothing was handed on (a source with no
 *                    space fires nothing; `lastError` says so)
 *
 * What the row cannot say is whether a RULE matched: the matcher decides that
 * after this outbox settles, and the run it starts carries the delivery id.
 * "delivered" is therefore "handed to your rules", never "a rule ran".
 *
 * Takes a (source, space) pair the router has already admitted as a pod
 * admin: the owner floor of the table (registry.ts, the subscription's owner)
 * is applied as the source's own `userId`, so a delivery of another owner is
 * never matched, and the source must live in the space asked about.
 */
import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  desc,
  drizzleSql,
  inboundDeliveries,
  webhookSubscriptions,
  INBOUND_DELIVERY_MAX_ATTEMPTS,
  type InboundArrival,
} from "@synap/database";
import { AUTOMATION_MATCHER_REACTOR_ID } from "@synap/events";

export const INBOUND_DELIVERIES_MAX_LIMIT = 50;
export const INBOUND_DELIVERIES_DEFAULT_LIMIT = 20;

export type InboundDeliveryState =
  "delivered" | "retrying" | "failed" | "nothing_reacted";

const CURSOR_AT_RE =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|[+-](\d{2})(?::?(\d{2}))?)$/;

/**
 * Is `at` a real `timestamptz` text? The shape alone let `2026-13-45 99:99:99Z`
 * through to the `::timestamptz` cast, where Postgres refused it as a 500: the
 * door answers 400 instead (a cursor it never wrote).
 */
export function isRealCursorAt(at: string): boolean {
  const m = CURSOR_AT_RE.exec(at);
  if (!m) return false;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (
    day.getUTCFullYear() !== y ||
    day.getUTCMonth() !== mo - 1 ||
    day.getUTCDate() !== d
  )
    return false;
  if (h > 23 || mi > 59 || s > 59) return false;
  if (m[8] !== undefined && (Number(m[8]) > 15 || Number(m[9] ?? 0) > 59))
    return false;
  return true;
}

/** The keyset of the last row read: its arrival (full precision) and id. */
export interface InboundDeliveriesCursor {
  at: string;
  id: string;
}

export interface InboundDeliveryItem {
  id: string;
  /** The sender's event type (`push`), or null when it sent none. */
  event: string | null;
  deliveryId: string | null;
  receivedAt: Date;
  state: InboundDeliveryState;
  attempts: number;
  lastError: string | null;
  /**
   * What it became, for a source that belongs to a service (0577): a typed
   * fact (type, subject, link), "not used yet", or a failure. Null = a plain
   * source, or the act has not run.
   */
  arrival: InboundArrival | null;
  /** When the sweeper tries again; only while `retrying`. */
  nextTryAt: Date | null;
}

/** The one derivation of a delivery's state from its outbox columns. */
export function inboundDeliveryState(row: {
  dispatchedAt: Date | null;
  attempts: number;
  handedToRules: boolean;
}): InboundDeliveryState {
  if (!row.dispatchedAt) {
    return row.attempts >= INBOUND_DELIVERY_MAX_ATTEMPTS
      ? "failed"
      : "retrying";
  }
  return row.handedToRules ? "delivered" : "nothing_reacted";
}

export async function listInboundDeliveries(input: {
  id: string;
  workspaceId: string;
  limit?: number;
  cursor?: InboundDeliveriesCursor;
}): Promise<{
  rows: InboundDeliveryItem[];
  nextCursor: InboundDeliveriesCursor | null;
}> {
  const limit = Math.min(
    Math.max(input.limit ?? INBOUND_DELIVERIES_DEFAULT_LIMIT, 1),
    INBOUND_DELIVERIES_MAX_LIMIT
  );
  const [source] = await db
    .select({ userId: webhookSubscriptions.userId })
    .from(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.id, input.id),
        eq(webhookSubscriptions.workspaceId, input.workspaceId),
        eq(webhookSubscriptions.direction, "inbound")
      )
    )
    .limit(1);
  if (!source) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This source is not here.",
    });
  }

  const rows = await db
    .select({
      id: inboundDeliveries.id,
      event: inboundDeliveries.event,
      deliveryId: inboundDeliveries.deliveryId,
      receivedAt: inboundDeliveries.receivedAt,
      // The cursor keeps the microseconds a JS Date drops.
      receivedAtText: drizzleSql<string>`${inboundDeliveries.receivedAt}::text`,
      dispatchedAt: inboundDeliveries.dispatchedAt,
      attempts: inboundDeliveries.attempts,
      lastError: inboundDeliveries.lastError,
      arrival: inboundDeliveries.arrival,
      claimedUntil: inboundDeliveries.claimedUntil,
      handedToRules: drizzleSql<boolean>`${inboundDeliveries.delivered} @> ARRAY[${AUTOMATION_MATCHER_REACTOR_ID}]::text[]`,
    })
    .from(inboundDeliveries)
    .where(
      and(
        eq(inboundDeliveries.subscriptionId, input.id),
        eq(inboundDeliveries.userId, source.userId),
        input.cursor
          ? drizzleSql`(${inboundDeliveries.receivedAt}, ${inboundDeliveries.id}) < (${input.cursor.at}::timestamptz, ${input.cursor.id}::uuid)`
          : undefined
      )
    )
    .orderBy(desc(inboundDeliveries.receivedAt), desc(inboundDeliveries.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page.map((r) => {
      const state = inboundDeliveryState(r);
      return {
        id: r.id,
        event: r.event,
        deliveryId: r.deliveryId,
        receivedAt: r.receivedAt,
        state,
        attempts: r.attempts,
        lastError: r.lastError,
        arrival: r.arrival ?? null,
        nextTryAt: state === "retrying" ? r.claimedUntil : null,
      };
    }),
    nextCursor:
      rows.length > limit && last
        ? { at: last.receivedAtText, id: last.id }
        : null,
  };
}
