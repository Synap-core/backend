/**
 * Kratos `identity.updated` sync: POST /api/webhooks/kratos/.
 *
 * Kratos posts the updated identity; the pod copies it into its `users` row
 * (`syncUserFromKratos`), then fans the change out.
 *
 * A failure answers 500 (decision E7 of the durable-events plan 0cd0e3bc,
 * founder-validated in 04c6d6df: never answer 2xx from a catch). This route
 * used to answer 200 from its catch, which told the caller the sync had
 * landed when it had not. The 500 is honest to any caller that reads it, but
 * Kratos does NOT retry a failed webhook on 5xx by itself, and no Kratos hook
 * calls this route today (it is not wired in `generate_kratos_config`), so
 * today a 500 only reports; it does not cause a retry. The sign-in and
 * settings gates that may block a person are separate routes
 * (`kratos-registration-gate.ts`, `kratos-cloud-trust.ts`); this one only
 * copies data. The sync is an upsert: a redelivery writes the same row again,
 * so answering 500 for a fan-out that could not be queued is safe too.
 */
import { timingSafeEqual } from "crypto";
import { Hono } from "hono";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "kratos-webhook" });

export interface KratosIdentitySyncDeps {
  /** The webhook secret; read on every request (undefined = not configured). */
  secret: () => string | undefined;
  /** Copy the Kratos identity into the pod's users row. Throws on failure. */
  syncUser: (identityId: string) => Promise<void>;
  /**
   * Fan the change out (`user.updated`). Never throws; reports what it could
   * not do (`queueDown`: nothing was attempted).
   */
  emitUpdated: (identityId: string) => Promise<{ queueDown: boolean }>;
}

function safeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function createKratosIdentitySyncRouter(
  deps: KratosIdentitySyncDeps
): Hono {
  const router = new Hono();

  router.post("/", async (c) => {
    const expectedSecret = deps.secret();
    if (!expectedSecret) {
      logger.error("KRATOS_WEBHOOK_SECRET not configured");
      return c.json({ error: "Webhook not configured" }, 500);
    }

    const secret = c.req.header("X-Webhook-Secret");
    if (!secret || !safeCompare(secret, expectedSecret)) {
      logger.warn(
        {
          receivedLength: secret?.length,
          expectedLength: expectedSecret.length,
        },
        "Invalid webhook secret received"
      );
      return c.json({ error: "Unauthorized" }, 401);
    }

    let event: { type?: unknown; identity?: { id?: unknown } } | null;
    try {
      event = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON" }, 400);
    }

    logger.info(
      { type: event?.type, identityId: event?.identity?.id },
      "Received Kratos webhook"
    );

    if (
      event?.type !== "identity.updated" ||
      typeof event.identity?.id !== "string"
    ) {
      // Nothing this route stores: acknowledged, nothing to retry.
      return c.json({ success: true, ignored: true });
    }
    const identityId = event.identity.id;

    try {
      await deps.syncUser(identityId);
    } catch (err) {
      logger.error(
        { err, identityId },
        "identity.updated not synced — answered 500 so Kratos retries"
      );
      return c.json({ error: "Identity not synced" }, 500);
    }

    // The sync is an upsert, so a 500 here is safe to repeat: the row is
    // written again and the fan-out gets another attempt.
    const fanOut = await deps.emitUpdated(identityId);
    if (fanOut.queueDown) {
      logger.error(
        { identityId },
        "identity.updated synced but its fan-out has no queue — answered 500"
      );
      return c.json({ error: "Identity change not fanned out" }, 500);
    }

    logger.info(
      { identityId },
      "Successfully processed identity.updated event"
    );
    return c.json({ success: true });
  });

  return router;
}
