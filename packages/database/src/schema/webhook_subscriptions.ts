import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  jsonb,
  integer,
} from "drizzle-orm/pg-core";
import { events } from "./events.js";
import { workspaces } from "./workspaces.js";
import { apiKeys } from "./api-keys.js";

/** The services an inbound source can belong to (0577). */
export const INBOUND_SOURCE_SERVICES = ["github"] as const;
export type InboundSourceService = (typeof INBOUND_SOURCE_SERVICES)[number];

export const WEBHOOK_DIRECTIONS = ["outbound", "inbound"] as const;
export type WebhookDirection = (typeof WEBHOOK_DIRECTIONS)[number];

export const webhookSubscriptions = pgTable("webhook_subscriptions", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: text("user_id").notNull(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, {
    onDelete: "cascade",
  }),
  /**
   * The API key that created this subscription (S2, 0335); null = created by
   * a human session (or the server). A key-bound subscription is delivered
   * only while that key is live, and only what its grant can read (D7) —
   * `@synap/jobs` webhook-worker `subscriptionKeyLive` + the key audience
   * resolver. Cascade: a deleted key takes its subscriptions with it (a NULL
   * here would widen the row to everything its owner can read).
   */
  apiKeyId: uuid("api_key_id").references(() => apiKeys.id, {
    onDelete: "cascade",
  }),
  name: text("name").notNull(),
  /**
   * Which way the row points (0362): `outbound` — the pod POSTs its events to
   * `url` (the two delivery producers select only these); `inbound` — an
   * outside service posts to the pod's door `/api/webhooks/inbound/:id`, the
   * row is never delivered to and has no `url` (a CHECK pins both). One
   * inbound source per (space, name).
   */
  direction: text("direction")
    .$type<WebhookDirection>()
    .notNull()
    .default("outbound"),
  /** Where an OUTBOUND row is delivered; NULL on an inbound source. */
  url: text("url"),
  eventTypes: text("event_types").array().notNull(),
  /**
   * The plain signing secret: an OUTBOUND row's (the worker signs its
   * deliveries with it), or an inbound source made before 0562. NULL on an
   * inbound source whose secret is in the vault (`secretRef`); a CHECK keeps
   * one of the two. Never returned by a list or an update door.
   */
  secret: text("secret"),
  /**
   * An INBOUND source's signing secret, as a `vault://<id>` reference into
   * its owner's (`userId`) vault (0562): written only by
   * `createInboundWebhookSource` / `rotateInboundWebhookSecret`, redeemed only
   * by the inbound door. Never returned by any door.
   */
  secretRef: text("secret_ref"),
  /**
   * The service an INBOUND source belongs to (0577): `github` = its
   * deliveries are typed by the map the GitHub package declares, as facts in
   * the source's space (`services/github/github-webhook-delivery.ts`). NULL =
   * a plain source (its deliveries only fire automations). Set only by the
   * pod-admin source doors.
   */
  service: text("service").$type<InboundSourceService>(),
  active: boolean("active").default(true).notNull(),
  retryConfig: jsonb("retry_config").default({ maxRetries: 3 }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  lastTriggeredAt: timestamp("last_triggered_at", { withTimezone: true }),
});

export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: uuid("id").defaultRandom().primaryKey(),
  subscriptionId: uuid("subscription_id")
    .notNull()
    .references(() => webhookSubscriptions.id, { onDelete: "cascade" }),
  eventId: uuid("event_id")
    .notNull()
    .references(() => events.id, { onDelete: "cascade" }),
  status: text("status").notNull(), // 'success' | 'failed' | 'pending'
  responseStatus: integer("response_status"),
  attempt: integer("attempt").default(1).notNull(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export type WebhookSubscription = typeof webhookSubscriptions.$inferSelect;
export type NewWebhookSubscription = typeof webhookSubscriptions.$inferInsert;

export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type NewWebhookDelivery = typeof webhookDeliveries.$inferInsert;

import { createInsertSchema, createSelectSchema } from "drizzle-zod";

/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const insertWebhookSubscriptionSchema =
  createInsertSchema(webhookSubscriptions);
/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const selectWebhookSubscriptionSchema =
  createSelectSchema(webhookSubscriptions);

/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const insertWebhookDeliverySchema =
  createInsertSchema(webhookDeliveries);
/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const selectWebhookDeliverySchema =
  createSelectSchema(webhookDeliveries);
