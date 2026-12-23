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
 * stored. No byte of the body is read before the token is good: the door
 * needs no sign-in, so a body read first would let anyone outside make the
 * pod hold up to 26 MB a request (security review 23 Dec, finding E).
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

/**
 * GitHub caps a webhook payload at 25 MB; the CP forwards it whole. The same
 * 26 MB is this door's line in `LARGER_BODY_LIMITS_MB`
 * (apps/api/src/middleware/security.ts), so the pod-wide 10 MB does not refuse
 * a large delivery first.
 */
const MAX_BODY_BYTES = 26 * 1024 * 1024;

/**
 * The body's bytes, counted as they arrive: null once more than `max` of them
 * arrived or were declared. Hono's `bodyLimit` is not used here: it reads a
 * body that declares no length whole before the handler runs, which is
 * before the token is checked.
 */
async function readCapped(req: Request, max: number): Promise<Buffer | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) return null;
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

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

export const codeHostEventsRouter = new Hono();

codeHostEventsRouter.post(
  "/events",
  async (c) => {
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
    // The exact bytes the CP hashed, before any parse: read only now.
    const bytes = await readCapped(c.req.raw, MAX_BODY_BYTES);
    if (!bytes) return c.json({ error: "Payload too large" }, 413);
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
