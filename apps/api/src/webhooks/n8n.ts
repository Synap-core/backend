/**
 * Webhook Routes - N8N Integration
 *
 * Handles incoming webhooks from N8N for inbox item ingestion.
 * Uses webhook secret authentication instead of user auth.
 */

import { timingSafeEqual } from "crypto";
import { Hono } from "hono";
import { createLogger } from "@synap-core/core";
import {
  db,
  eq,
  getWorkspaceMembership,
  recordInboundDelivery,
  users,
} from "@synap/database";
import {
  dispatchInboundDelivery,
  inboundFailureText,
  N8N_INBOX_SOURCE,
} from "@synap/events";
import { z } from "zod";

const logger = createLogger({ module: "n8n-webhooks" });

export const n8nWebhookRouter = new Hono();

// Webhook authentication middleware
const webhookAuth = async (c: any, next: () => Promise<void>) => {
  const secret = c.req.header("X-Webhook-Secret");
  const expectedSecret = process.env.N8N_WEBHOOK_SECRET;

  if (!expectedSecret) {
    logger.warn("N8N_WEBHOOK_SECRET not configured");
    return c.json({ error: "Webhook authentication not configured" }, 500);
  }

  if (
    !secret ||
    secret.length !== expectedSecret.length ||
    !timingSafeEqual(Buffer.from(secret), Buffer.from(expectedSecret))
  ) {
    logger.warn("Invalid webhook secret");
    return c.json({ error: "Unauthorized" }, 401);
  }

  await next();
};

// Validation schema for inbox items
const InboxItemSchema = z.object({
  provider: z.string(),
  account: z.string(),
  externalId: z.string(),
  type: z.string(),
  title: z.string(),
  preview: z.string().optional(),
  timestamp: z.coerce.date(),
  deepLink: z.string().optional(),
  data: z.record(z.string(), z.unknown()),
});

/**
 * N8N Inbox Ingestion Webhook
 *
 * POST /webhooks/n8n/inbox
 * Headers: X-Webhook-Secret, X-User-Id, X-Workspace-Id
 * Body: { items: InboxItem[] }
 *
 * STORE BEFORE ACKNOWLEDGING (decision E7 of the durable-events plan 0cd0e3bc,
 * founder-validated 04c6d6df; E8 "n8n persists its item"). Each valid item is
 * written to `inbound_deliveries` (`source = 'n8n'`, 0500) before the answer,
 * and its `inbox_item.received` event is fanned out FROM the stored row
 * (`dispatchInboundDelivery`): what does not reach the queue now stays owed
 * and the sweeper delivers it. This door used to answer 200 even when the
 * queue was down, with the item living only inside the job.
 *
 * Answers: 403 when the named person is not a member of the named space;
 * 500 when an item could not be stored (n8n retries; an item already
 * stored is recognised by `provider:account:externalId` and stored once);
 * else 400 when an item was invalid (the valid ones are stored); else 200.
 */
n8nWebhookRouter.post("/inbox", webhookAuth, async (c) => {
  const userId = c.req.header("X-User-Id");
  const workspaceId = c.req.header("X-Workspace-Id");

  if (!userId) return c.json({ error: "X-User-Id header required" }, 400);
  if (!workspaceId)
    return c.json({ error: "X-Workspace-Id header required" }, 400);
  if (!z.string().uuid().safeParse(workspaceId).success) {
    return c.json({ error: "X-Workspace-Id must be a UUID" }, 400);
  }
  // The headers only CLAIM a person and a space: the shared secret says the
  // caller is n8n, not whose data it holds. So the person must exist and be a
  // member of the space. One answer for both, so it names no account.
  let member: boolean;
  try {
    const person = await db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: { id: true },
    });
    member =
      person != null &&
      (await getWorkspaceMembership(db, workspaceId, userId)) != null;
  } catch (error) {
    logger.error(
      { error: inboundFailureText(error) },
      "N8N inbox: membership could not be read"
    );
    return c.json({ error: "Membership could not be checked" }, 500);
  }
  if (!member) {
    logger.warn({ workspaceId }, "N8N inbox: not a member of the space");
    return c.json({ error: "Forbidden" }, 403);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) {
    return c.json({ error: "items must be an array" }, 400);
  }

  logger.info(
    { userId, workspaceId, count: items.length },
    "Processing N8N inbox webhook"
  );

  const results = {
    stored: 0,
    deduped: 0,
    rejected: 0,
    notStored: 0,
    errors: [] as string[],
  };
  const toDispatch: string[] = [];

  for (const item of items) {
    const parsed = InboxItemSchema.safeParse(item);
    if (!parsed.success) {
      results.rejected++;
      results.errors.push(parsed.error.message);
      continue;
    }
    const validated = parsed.data;
    // TODO: derive userId/workspaceId from a per-tenant DB-scoped secret instead of trusting headers
    try {
      const stored = await recordInboundDelivery(db, {
        source: N8N_INBOX_SOURCE,
        userId,
        workspaceId,
        deliveryId: n8nDeliveryId(validated, workspaceId),
        event: "inbox_item",
        payload: validated,
      });
      if (stored.duplicate) {
        results.deduped++;
      } else {
        results.stored++;
        toDispatch.push(stored.id);
      }
    } catch (error) {
      logger.error(
        { error: inboundFailureText(error), externalId: validated.externalId },
        "N8N inbox item not stored"
      );
      results.notStored++;
      results.errors.push("store failed");
    }
  }

  // The inline attempt; never throws. What it cannot deliver stays owed on
  // the row for the sweeper.
  for (const id of toDispatch) await dispatchInboundDelivery(id);

  logger.info(results, "N8N inbox webhook processing complete");

  if (results.notStored > 0) {
    return c.json({ success: false, ...results }, 500);
  }
  if (results.rejected > 0) {
    return c.json({ success: false, ...results }, 400);
  }
  return c.json({ success: true, ...results });
});

/**
 * The sender's id for one item: unique per person AND space through this
 * door. An item n8n sends again to the same space is stored (and fired) once;
 * the same item posted to two spaces is two deliveries and fires in both, as
 * it did before the store.
 */
export function n8nDeliveryId(
  item: { provider: string; account: string; externalId: string },
  workspaceId: string
): string {
  return `${item.provider}:${item.account}:${workspaceId}:${item.externalId}`;
}

/**
 * Health check for webhooks
 */
n8nWebhookRouter.get("/health", (c) => {
  return c.json({ status: "ok", service: "n8n-webhooks" });
});
