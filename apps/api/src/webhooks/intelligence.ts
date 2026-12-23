/**
 * Webhook Routes - Intelligence Service Callbacks
 *
 * Handles callbacks from intelligence services (e.g., analysis results).
 */

import { timingSafeEqual } from "crypto";
import { Hono } from "hono";
import { createLogger } from "@synap-core/core";
import { db, inboxItems, eq } from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { z } from "zod";

function safeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

const logger = createLogger({ module: "intelligence-webhooks" });

export const intelligenceWebhookRouter = new Hono();

// Callback payload schema
const AnalysisCallbackSchema = z.object({
  requestId: z.string().min(1).max(256),
  itemId: z.string().min(1).max(256),
  analysis: z
    .object({
      priority: z.enum(["urgent", "high", "normal", "low"]).optional(),
      tags: z.array(z.string()).optional(),
      category: z.string().optional(),
      summary: z.string().optional(),
    })
    .passthrough(),
});

/**
 * Intelligence Service Callback
 *
 * POST /webhooks/intelligence/callback
 *
 * Called by intelligence services to return analysis results. The result is
 * OWED as `inbox_item.analyzed` (keyed on the item and the request), so a
 * retried callback records one fact; a 5xx asks the service to retry.
 */
intelligenceWebhookRouter.post("/callback", async (c) => {
  // Auth: Bearer token check. The key is REQUIRED — never fail open.
  const expectedToken = process.env.INTELLIGENCE_SERVICE_API_KEY;
  if (!expectedToken) {
    logger.error(
      "INTELLIGENCE_SERVICE_API_KEY not set — rejecting intelligence callback"
    );
    return c.json({ error: "Server misconfigured" }, 500);
  }
  const authHeader = c.req.header("Authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!safeCompare(token, expectedToken)) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  try {
    const body = await c.req.json();
    const { requestId, itemId, analysis } = AnalysisCallbackSchema.parse(body);

    logger.info({ requestId, itemId }, "Received intelligence callback");

    const inboxItem = await db.query.inboxItems.findFirst({
      where: eq(inboxItems.id, itemId),
      columns: { userId: true },
    });

    // An item this pod does not hold: nothing to record, and nobody to
    // record it for.
    if (!inboxItem) {
      return c.json({ error: "Unknown inbox item" }, 404);
    }

    // OWED, keyed on the analysis request (durable events E-δ1): the
    // service's retry of the same callback records ONE fact, and a fact
    // that cannot be owed answers 5xx (below) so the service retries,
    // instead of a 200 for a fact that was lost.
    const owed = await db.transaction((tx) =>
      oweEvent(tx, {
        subjectType: "inbox_item",
        action: "analyzed",
        subjectId: itemId,
        userId: inboxItem.userId,
        data: { requestId, analysis },
        source: "intelligence",
        dedupeKey: `inbox_item.analyzed:${itemId}:${requestId}`,
        delivery: "full",
      })
    );
    await dispatchOwed(owed);

    logger.info({ requestId, itemId }, "Intelligence callback processed");

    return c.json({
      success: true,
      ...(owed.duplicate ? { duplicate: true } : {}),
    });
  } catch (error: any) {
    logger.error({ error }, "Intelligence callback handler error");

    if (error.name === "ZodError") {
      return c.json({ error: "Invalid payload", details: error.errors }, 400);
    }

    return c.json(
      { error: "Internal server error", message: error.message },
      500
    );
  }
});

/**
 * Health check
 */
intelligenceWebhookRouter.get("/health", (c) => {
  return c.json({ status: "ok", service: "intelligence-webhooks" });
});
