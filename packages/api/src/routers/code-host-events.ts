/**
 * POST /api/code-host/events — the pod's door for the code-host events its
 * Control Plane forwards (design fa4dc38b, slice BE4). The Synap GitHub App's
 * webhook arrives at the CP, which checks GitHub's signature and forwards each
 * delivery only to pods holding a verified connection to its installation
 * (control-plane-api `jobs/code-host-event-forward.ts`, the contract's other
 * half).
 *
 *   Authorization: Bearer <CP ES256 JWT>  aud = this pod's PUBLIC_URL,
 *     type `code_host_event`, single-use jti, claims deliveryId,
 *     installationId, bodySha256 (hex SHA-256 of the exact body bytes)
 *   body { deliveryId, event, action, installationId, payload }
 *
 * The token goes through the ONE issuer door (`verifyCpJwtWithTrust`: the
 * approved CP issuer with the Control Plane scopes, ES256, audience, purpose,
 * durable jti), then the body is bound to it: its hash and its delivery and
 * installation ids must be the signed ones. Any failure is 401 and nothing is
 * stored.
 *
 * The delivery is stored in `inbound_deliveries` (`source = 'github-app'`,
 * one row per delivery id) BEFORE the answer, then acted on FROM the row by
 * the inbound dispatcher (`actOnCodeHostDelivery`); what that attempt cannot
 * finish stays owed for the sweeper. A delivery id already held answers 200
 * and acts on nothing.
 *
 * WHO IT IS FOR: the pod keeps no record of which person holds which
 * installation (the CP holds it; `services/github/code-host.ts` reads it per
 * person), and the CP's token names none. So a delivery is the pod OWNER's
 * (`resolvePodOwnerUserId`); the installation id is kept on the stored row.
 *
 * Answers (the CP's reading): 200 stored (or already held); 401 token
 * refused or body not the signed one; 400 a signed body that is not the
 * contract; 413 too large; 500 PUBLIC_URL unset; 503 retry (no owner yet,
 * the store failed).
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { config, createLogger } from "@synap-core/core";
import { db, recordInboundDelivery } from "@synap/database";
import {
  CODE_HOST_EVENTS_SOURCE,
  dispatchInboundDelivery,
} from "@synap/events";

import {
  controlPlaneIssuerScopes,
  podAudience,
  verifyCpJwtWithTrust,
} from "../utils/jwks-client.js";
import { resolvePodOwnerUserId } from "../services/capabilities/pod-owner.js";
import { CodeHostDeliveryBodySchema } from "../services/github/code-host-delivery.js";

const logger = createLogger({ module: "code-host-events" });

/** The token purpose the CP signs for this door. */
export const CODE_HOST_EVENT_TOKEN_TYPE = "code_host_event";

/** GitHub caps a webhook payload at 25 MB; the CP forwards it whole. */
const MAX_BODY_BYTES = 26 * 1024 * 1024;

const ClaimsSchema = z.object({
  deliveryId: z.string().min(1),
  installationId: z.string().min(1),
  bodySha256: z.string().regex(/^[0-9a-f]{64}$/),
});

function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

export const codeHostEventsRouter = new Hono<{
  Variables: { claims: z.infer<typeof ClaimsSchema> };
}>();

codeHostEventsRouter.post(
  "/events",
  // The token is checked BEFORE the size limit reads the body: a caller with
  // no valid token never makes the pod read (up to 26 MB of) a body. The
  // token's jti is a one-time receipt, so it is verified exactly once, here;
  // the handler reads the claims this middleware set.
  async (c, next) => {
    const token = c.req
      .header("authorization")
      ?.match(/^Bearer\s+(.+)$/i)?.[1]
      ?.trim();
    if (!token) return c.json({ error: "Missing Bearer token" }, 401);

    const audience = podAudience();
    if (!audience) {
      logger.error("code-host events refused: PUBLIC_URL not configured");
      return c.json(
        { error: "PUBLIC_URL not configured; request refused" },
        500
      );
    }

    const payload = await verifyCpJwtWithTrust<Record<string, unknown>>(token, {
      pinnedIssuer: config.server.controlPlaneUrl,
      audience,
      requiredScope: controlPlaneIssuerScopes(),
      expectedType: CODE_HOST_EVENT_TOKEN_TYPE,
    });
    const claims = ClaimsSchema.safeParse(payload);
    if (!payload || !claims.success) {
      return c.json({ error: "Invalid or expired token" }, 401);
    }
    c.set("claims", claims.data);
    return next();
  },
  bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: "Payload too large" }, 413),
  }),
  async (c) => {
    const claims = { data: c.get("claims") };
    // The exact bytes the CP hashed, before any parse.
    const bytes = Buffer.from(await c.req.arrayBuffer());
    const bodySha256 = createHash("sha256").update(bytes).digest("hex");
    if (!sameHex(bodySha256, claims.data.bodySha256)) {
      logger.warn(
        { deliveryId: claims.data.deliveryId },
        "code-host events refused: the body is not the signed one"
      );
      return c.json({ error: "Body does not match the token" }, 401);
    }

    let json: unknown;
    try {
      json = JSON.parse(bytes.toString("utf8"));
    } catch {
      return c.json({ error: "Body is not JSON" }, 400);
    }
    const body = CodeHostDeliveryBodySchema.safeParse(json);
    if (!body.success) {
      return c.json({ error: "Body is not a code-host delivery" }, 400);
    }
    if (
      body.data.deliveryId !== claims.data.deliveryId ||
      body.data.installationId !== claims.data.installationId
    ) {
      return c.json({ error: "Body does not match the token" }, 401);
    }

    let stored: { id: string; duplicate: boolean };
    try {
      const ownerId = await resolvePodOwnerUserId();
      if (!ownerId) {
        return c.json({ error: "This pod has no owner yet" }, 503);
      }
      stored = await recordInboundDelivery(db, {
        source: CODE_HOST_EVENTS_SOURCE,
        userId: ownerId,
        workspaceId: null,
        deliveryId: body.data.deliveryId,
        event: body.data.event,
        payload: body.data,
      });
    } catch (err) {
      logger.error(
        { err, deliveryId: body.data.deliveryId },
        "code-host events: the delivery could not be stored"
      );
      return c.json({ error: "The delivery could not be stored" }, 503);
    }
    if (stored.duplicate) {
      return c.json({ received: true, duplicate: true }, 200);
    }

    // The inline attempt; never throws. What it cannot finish stays owed on
    // the row for the sweeper.
    await dispatchInboundDelivery(stored.id);
    return c.json({ received: true }, 200);
  }
);
