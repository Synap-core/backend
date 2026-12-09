/**
 * Kratos `identity.updated` sync: POST /api/webhooks/kratos/.
 *
 * Kratos posts the updated identity; the pod copies it into its `users` row
 * (`syncUserFromKratos`), then fans the change out.
 *
 * A failure answers 500 (decision E7 of the durable-events plan 0cd0e3bc,
 * founder-validated in 04c6d6df: never answer 2xx from a catch). This route
 * used to answer 200 from its catch so that "authentication succeeds even if
 * the webhook fails", which told Kratos the sync had landed and left the
 * pod's copy of the identity stale with nothing to retry it. The sign-in and
 * settings gates that may block a person are separate routes
 * (`kratos-registration-gate.ts`, `kratos-cloud-trust.ts`); this one only
 * copies data, so a 5xx costs a retry, never a sign-in. The sync is an
 * upsert: a redelivery writes the same row again.
 *
 * Not wired in `generate_kratos_config` (`synap`) today: no hook calls it.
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
  /** Fan the change out (fire-and-forget by contract). */
  emitUpdated: (identityId: string) => Promise<void>;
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

    await deps
      .emitUpdated(identityId)
      .catch((err) =>
        logger.warn({ err, identityId }, "emitSideEffects failed (non-fatal)")
      );

    logger.info(
      { identityId },
      "Successfully processed identity.updated event"
    );
    return c.json({ success: true });
  });

  return router;
}
