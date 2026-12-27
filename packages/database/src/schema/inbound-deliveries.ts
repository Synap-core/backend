/**
 * Inbound webhook DELIVERIES (0372, pipeline-health plan 12d8dab9 W1).
 *
 * One row per authenticated delivery to the generic inbound door
 * (`POST /api/webhooks/inbound/:subscriptionId`), or to a door with no
 * inbound source (`source`, 0500: the n8n inbox), written BEFORE the door
 * answers 200. The automation event is fanned out FROM the row
 * (`dispatchInboundDelivery`, @synap/events); a fan-out that does not reach
 * the queue leaves the row owed with a backoff and the sweeper delivers it.
 * `(subscriptionId, deliveryId)` is unique, so a sender's redelivery is
 * recorded once. `dispatchedAt` set = the door owes nothing more (the event
 * reached the queue, or nothing could fire and `lastError` says why).
 */
import {
  pgTable,
  uuid,
  text,
  jsonb,
  integer,
  boolean,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { webhookSubscriptions } from "./webhook_subscriptions.js";

/**
 * What a delivery of a source that belongs to a service BECAME (0577): the
 * typed arrival a page lists. `fact` = the typed fact recorded (type, subject,
 * a link to the thing); `not_used` = the service's map does not cover the
 * event, kept as received ("not used yet"); `failed` = the act could not be
 * done (`retry`: the row stays owed and the sweeper tries again, e.g. the
 * package that declares the map is not installed yet). NULL = the source
 * belongs to no service, or the act has not run.
 */
export type InboundArrival =
  | {
      kind: "fact";
      type: string;
      subjectType: string;
      subjectRef: string;
      link: string | null;
      /** True when the same fact was already recorded (another door, or a retry). */
      duplicate?: true;
    }
  | { kind: "not_used"; reason: string }
  | { kind: "failed"; reason: string; retry: boolean };

export const inboundDeliveries = pgTable(
  "inbound_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /**
     * The inbound source it was posted to (the generic door). NULL = a door
     * with no source, named by `source` (0500); exactly one of the two is set.
     */
    subscriptionId: uuid("subscription_id").references(
      () => webhookSubscriptions.id,
      { onDelete: "cascade" }
    ),
    /** The door, when there is no inbound source (`INBOUND_DELIVERY_SOURCES`, 0500). */
    source: text("source"),
    /** The subscription's owner: the event's actor, and the read floor. */
    userId: text("user_id").notNull(),
    /** The subscription's space when it was received (NULL = none: nothing can fire). */
    workspaceId: uuid("workspace_id"),
    /** The sender's id for this delivery (`X-GitHub-Delivery`, `X-Synap-Delivery-Id`). */
    deliveryId: text("delivery_id"),
    /** The sender's header-borne event type (`X-GitHub-Event`). */
    event: text("event"),
    /** The body: parsed JSON, or the raw text when it is not JSON. */
    payload: jsonb("payload").notNull(),
    /** What it became, for a source that belongs to a service (0577). */
    arrival: jsonb("arrival").$type<InboundArrival>(),
    /** Reactors already delivered, so a retry never re-sends one. */
    delivered: text("delivered").array().notNull().default([]),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    /** A dispatcher's lease, then the retry backoff. NULL = due now. */
    claimedUntil: timestamp("claimed_until", {
      mode: "date",
      withTimezone: true,
    }),
    dispatchedAt: timestamp("dispatched_at", {
      mode: "date",
      withTimezone: true,
    }),
    receivedAt: timestamp("received_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    deliveryUq: uniqueIndex("inbound_deliveries_delivery_uq")
      .on(table.subscriptionId, table.deliveryId)
      .where(sql`${table.deliveryId} IS NOT NULL`),
    sourceDeliveryUq: uniqueIndex("inbound_deliveries_source_delivery_uq")
      .on(table.source, table.userId, table.deliveryId)
      .where(
        sql`${table.subscriptionId} IS NULL AND ${table.deliveryId} IS NOT NULL`
      ),
    pendingIdx: index("inbound_deliveries_pending_idx")
      .on(table.receivedAt)
      .where(sql`${table.dispatchedAt} IS NULL`),
    userIdx: index("inbound_deliveries_user_idx").on(
      table.userId,
      table.receivedAt.desc()
    ),
  })
);

export type InboundDeliveryRow = typeof inboundDeliveries.$inferSelect;

/**
 * Observation KEYS (0372): one row per observed fact, so the same fact posted
 * by two producers (or twice by one) is recorded once. `events` is a
 * hypertable and cannot carry this unique index itself. `eventId` NULL = a
 * claim whose event write is in flight.
 */
export const observationKeys = pgTable("observation_keys", {
  key: text("key").primaryKey(),
  eventId: uuid("event_id"),
  claimedAt: timestamp("claimed_at", { mode: "date", withTimezone: true })
    .defaultNow()
    .notNull(),
  /**
   * 0555: how far the pod trusts the claim (`system` > `keyed` > `asserted`),
   * derived in the pod, never read from a payload. A stronger copy replaces a
   * weaker claim (`supersedeObservationKey`). Existing rows are `keyed`.
   */
  trust: text("trust").notNull().default("keyed"),
  /** 0555: who holds the claim. NULL on a row older than 0555 (unknown). */
  principalUserId: text("principal_user_id"),
  principalAgentUserId: text("principal_agent_user_id"),
  /**
   * 0555: TRUE only on a row that existed when 0555 ran (the number-only merge
   * keys of 0372 to 0554), set by the migration, never by a writer. The
   * legacy-key lookup reads it, so a post-0555 claim (an untimed merge post
   * included) can never pre-claim a timed merge. A supersede keeps it.
   */
  legacyKey: boolean("legacy_key").notNull().default(false),
});

/**
 * 0555: the copies of a fact the key did not take as its own, kept as
 * CORROBORATION and never dropped: a weaker claim a stronger copy replaced,
 * and a copy another principal posted. `eventId` is the events row that
 * carries the copy (the displaced claim's, or the other person's own).
 */
export const observationKeyCopies = pgTable("observation_key_copies", {
  id: uuid("id").primaryKey().defaultRandom(),
  key: text("key").notNull(),
  eventId: uuid("event_id"),
  userId: text("user_id").notNull(),
  agentUserId: text("agent_user_id"),
  trust: text("trust").notNull(),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
    .defaultNow()
    .notNull(),
});
