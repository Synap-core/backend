/**
 * Provision Routes
 *
 * Operational Pod provisioning routes.
 *
 * Federation identity, membership, and issuer-link flows live under
 * `/api/federation`. Legacy identity routes remain as explicit 410 responses
 * only, so an older client cannot silently re-enable the retired architecture.
 *
 * Routes:
 *   POST /api/provision/register-intelligence — Intelligence service registration
 *   POST /api/provision/reset-intelligence    — Clear stale intelligence registration
 *   GET  /api/provision/status                — Liveness for anyone; details for the CP or a pod admin
 *   POST /api/provision/pod-apps-status       — Apps approved for the whole pod (CP)
 *   POST /api/provision/pod-app-renew         — The pod's manager renews one (CP)
 *
 * The pod's Control Plane link (CP url, issuer, pod id) and plan are read
 * through `readControlPlaneLink` / `readControlPlaneEntitlement`
 * (`@synap/database` utils/control-plane-link.ts), never from a workspace.
 *
 * Retired compatibility endpoints:
 *   /connect          → no generic replacement (optional operations are local)
 *   /disconnect       → none: the link is the operator's enrollment record
 *   /authorize-issuer → /api/federation/identity-links
 *   /seed-trust      → /api/federation/identity-links
 *   /seed-admin      → Pod-local setup, then /api/federation/access-grants
 *   /activate-member → /api/federation/access-grants
 */

import { Hono, type Context } from "hono";
import { probeIntelligenceService } from "./provision-intelligence-probe.js";
import { handHubKeyToIntelligence } from "./provision-hub-key-handover.js";
import { isHubKeyLive, mintIsHubKey } from "./provision-hub-key-mint.js";
import { z } from "zod";
import { createHash } from "crypto";
import { createLogger } from "@synap-core/core";
import { getSession } from "@synap/auth";
import {
  encryptServiceKey,
  describeServingIntelligence,
  envIntelligenceEndpoint,
  getSyncGenerationState,
  podAppsStatusForManager,
  podAudience,
  podResourcesStatus,
  renewPodAppForManager,
  type PodAppRenewalRefusal,
  resolveServiceKey,
  verifyTrustedIssuerJwt,
} from "@synap/api";
import {
  CONTROL_PLANE_ISSUER_SCOPES,
  getDb,
  eq,
  readControlPlaneEntitlement,
  readControlPlaneEntitlementSync,
  readControlPlaneLink,
  readPodOwnerAccess,
  TrustedIssuerService,
  type ControlPlaneLink,
} from "@synap/database";
import { workspaces, intelligenceServices } from "@synap/database/schema";

import { courierStatus } from "@synap/auth";
import {
  buildPodUpdatesStatus,
  isUpdateChannel,
  readHostAutoUpdate,
  readLastUpdate,
} from "../pod-updates/index.js";
import {
  podUpdatesDeps,
  readPodUpdateSettingsRaw,
} from "./pod-updates-deps.js";
import { applyPodUpdateSettings } from "./pod-updates.js";
import {
  audit,
  findAccountByIdentity,
  isPodAdmin,
} from "./account-recovery-deps.js";
import { isDirectLoopbackCall } from "../middleware/rate-limit-classes.js";

/** The id (and serviceId) of the CP-provisioned intelligence service row. */
const SYNAP_HUB_SERVICE_ID = "synap-hub";

const logger = createLogger({ module: "provision" });

export const provisionRouter = new Hono();

/**
 * This pod's Control Plane link for a CP-JWT-gated route, or a 500 response
 * when it cannot be read (a failed read is never "not provisioned").
 */
async function linkOrFailure(
  c: Context,
  route: string
): Promise<{ link: ControlPlaneLink | null } | { response: Response }> {
  try {
    return { link: await readControlPlaneLink() };
  } catch (err) {
    logger.error({ err }, `${route}: could not read the Control Plane link`);
    return {
      response: c.json(
        { error: "Could not read this pod's Control Plane link" },
        500
      ),
    };
  }
}

/**
 * Which issuer a CP-JWT-gated route accepts, from this pod's link: the issuer
 * it records, or, with none recorded or no link yet, the issuer this pod
 * approved as its Control Plane (known by its full scope set, as on the other
 * CP-only doors). A recorded issuer needs no scope: the link already names it.
 * Setup calls these doors before the link is written: by then the owner's
 * bootstrap has approved the issuer with the full set (`approveBootstrapIssuer`).
 */
function controlPlaneIssuer(link: ControlPlaneLink | null): {
  pinnedIssuer?: string;
  requiredScope?: readonly string[];
} {
  return link?.issuer
    ? { pinnedIssuer: link.issuer }
    : { requiredScope: CONTROL_PLANE_ISSUER_SCOPES };
}

function retiredProvisioningEndpoint(c: Context, successor?: string) {
  c.header("Deprecation", "true");
  if (successor) {
    c.header("Link", `<${successor}>; rel="successor-version"`);
  }
  return c.json(
    {
      error: successor
        ? "This legacy provisioning endpoint has been retired."
        : "This Control-Plane-specific provisioning endpoint has been retired.",
      ...(successor ? { successor } : {}),
    },
    410
  );
}

// ─── Retired: POST /api/provision/authorize-issuer ─────────────────────────

provisionRouter.post("/authorize-issuer", (c) =>
  retiredProvisioningEndpoint(c, "/api/federation/identity-links")
);

// ─── Retired: POST /api/provision/seed-trust ────────────────────────────────

provisionRouter.post("/seed-trust", (c) =>
  retiredProvisioningEndpoint(c, "/api/federation/identity-links")
);

// ─── Retired: POST /api/provision/connect ────────────────────────────────────
//
// A Pod must not persist a provider's Pod ID, URL, user identity, or trust
// relationship as a prerequisite for user access. Initial ownership is the
// generic, owner-authorized `/api/federation/bootstrap` flow; later user access
// uses the generic trusted-issuer federation endpoints. Optional operational
// integrations are configured independently of authentication and membership.

provisionRouter.post("/connect", (c) => retiredProvisioningEndpoint(c));

// ─── POST /api/provision/register-intelligence ───────────────────────────────
//
// Called by the Intelligence Service after it has created its own API key.
// The IS forwards the CP-signed provision JWT (obtained from the CP request body)
// as a Bearer token — this proves CP authorized this IS to register here.
//
// Auth: Bearer <provisionJwt> (ES256 CP JWT, same JWKS chain as /connect)
// Body: { serviceApiKey, serviceUrl, capabilities? }
//
// Security:
//   - JWT must be valid CP-signed ES256 token with type "provision"
//   - payload.intelligenceHubUrl must match body.serviceUrl (prevents rogue IS)
//   - JWT exp = 10 min, standard expiry verification via the trusted issuer
//     verifier
//
// Returns: { success: true }

provisionRouter.post("/register-intelligence", async (c) => {
  // Extract Bearer token
  const authHeader = c.req.header("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return c.json({ error: "Missing or invalid Authorization header" }, 401);
  }
  const token = authHeader.slice(7);

  const linked = await linkOrFailure(c, "register-intelligence");
  if ("response" in linked) return linked.response;
  const issuer = controlPlaneIssuer(linked.link);

  const podPublicUrl = podAudience();
  if (!podPublicUrl) {
    logger.error(
      "register-intelligence refused: PUBLIC_URL not configured — audience check is mandatory"
    );
    return c.json({ error: "PUBLIC_URL not configured; request refused" }, 500);
  }

  const payload = await verifyTrustedIssuerJwt<{
    type: string;
    podId: string;
    controlPlaneUrl: string;
    intelligenceHubUrl?: string;
  }>(token, {
    ...issuer,
    audience: podPublicUrl,
  });

  if (!payload) {
    logger.warn(issuer, "register-intelligence: token verification failed");
    return c.json(
      {
        error: linked.link?.issuer
          ? "Invalid or expired provision token"
          : "Invalid or expired provision token, or its sender is not approved as this pod's Control Plane. To approve it, give it every permission in pod admin.",
      },
      401
    );
  }

  if (payload.type !== "provision") {
    return c.json(
      { error: "Invalid token type for register-intelligence" },
      400
    );
  }

  if (!payload.intelligenceHubUrl) {
    return c.json(
      { error: "Provision token missing intelligenceHubUrl claim" },
      400
    );
  }

  // Parse and validate body
  const body = await c.req.json().catch(() => null);
  const parsed = z
    .object({
      serviceApiKey: z.string().min(1),
      serviceUrl: z.string().url(),
      capabilities: z
        .array(z.string())
        .optional()
        .default(["chat", "analysis"]),
    })
    .safeParse(body);

  if (!parsed.success) {
    return c.json({ error: "Invalid request body" }, 400);
  }

  const { serviceApiKey, serviceUrl, capabilities } = parsed.data;

  // Prevent a rogue IS from registering — URL in body must match JWT claim
  if (payload.intelligenceHubUrl !== serviceUrl) {
    logger.warn(
      { claimed: serviceUrl, authorized: payload.intelligenceHubUrl },
      "register-intelligence: serviceUrl mismatch — rejecting"
    );
    return c.json(
      { error: "serviceUrl does not match authorized intelligenceHubUrl" },
      403
    );
  }

  // Encrypt the key before touching the DB — gives a clear error if the
  // encryption key env var is missing, rather than a generic DB/500 below.
  let encryptedKey: string;
  try {
    // Bound to the row it is written to: the fixed SYNAP_HUB_SERVICE_ID below.
    encryptedKey = encryptServiceKey(serviceApiKey, {
      column: "intelligence_services.api_key",
      rowId: SYNAP_HUB_SERVICE_ID,
    });
    // Round-trip validation: ensure the key can be decrypted before committing.
    // Catches format regressions at provision time instead of at first user message.
    if (
      resolveServiceKey(encryptedKey, {
        column: "intelligence_services.api_key",
        rowId: SYNAP_HUB_SERVICE_ID,
      }) !== serviceApiKey
    ) {
      throw new Error(
        "Encryption round-trip mismatch — key cannot be recovered"
      );
    }
  } catch (err: any) {
    const msg = err?.message ?? String(err);
    logger.error({ err }, "register-intelligence: encryption step failed");
    return c.json(
      {
        error: "Pod encryption key not configured or encryption failed",
        detail: msg,
        hint: "Set SYNAP_SERVICE_ENCRYPTION_KEY in the pod environment (openssl rand -hex 32)",
      },
      500
    );
  }

  try {
    const db = await getDb();
    const ws = await db.query.workspaces.findFirst();
    if (!ws) {
      return c.json({ error: "No workspace found on this pod" }, 404);
    }

    const SERVICE_ID = SYNAP_HUB_SERVICE_ID;
    await db
      .insert(intelligenceServices)
      .values({
        id: SERVICE_ID,
        serviceId: SERVICE_ID,
        name: "Synap Intelligence Hub",
        description: "Synap-provisioned intelligence service",
        webhookUrl: serviceUrl,
        apiKey: encryptedKey,
        capabilities,
        status: "active",
        enabled: true,
        mcpApproved: true, // Trusted — authorized by CP-signed JWT
      })
      .onConflictDoUpdate({
        // Use the primary key (id) as conflict target — safer than serviceId
        // since both id and serviceId are set to SERVICE_ID, a PK conflict will
        // always match before a serviceId conflict on the same row.
        target: intelligenceServices.id,
        set: {
          webhookUrl: serviceUrl,
          apiKey: encryptedKey,
          capabilities,
          status: "active",
          enabled: true,
          updatedAt: new Date(),
        },
      });

    // Point ALL workspaces on this pod to this IS — resolveIntelligenceService() picks it up.
    // Previously only the first workspace was updated, leaving other workspaces without IS access.
    const allWorkspaces = await db
      .select({ id: workspaces.id, settings: workspaces.settings })
      .from(workspaces);
    for (const wsRow of allWorkspaces) {
      const existingSettings =
        (wsRow.settings as Record<string, unknown>) ?? {};
      await db
        .update(workspaces)
        .set({
          settings: { ...existingSettings, intelligenceServiceId: SERVICE_ID },
        })
        .where(eq(workspaces.id, wsRow.id));
    }

    logger.info(
      { podId: payload.podId, serviceId: SERVICE_ID, serviceUrl },
      "Intelligence service self-registered and activated"
    );

    // Mint a FRESH pod-read key for THIS IS and return it so the IS stores it in
    // its directory (customer_refs.hubProtocolApiKey). That stored copy is the
    // single source of truth the IS presents on every callback — there is NO env
    // var. The pod keeps only the bcrypt hash, to validate. The swap is one
    // locked transaction (provision-hub-key-mint.ts): per IS, never cross-IS.
    // A failed mint hands out NOTHING: the caller gets an error and retries.
    let minted: Awaited<ReturnType<typeof mintIsHubKey>>;
    try {
      minted = await mintIsHubKey(db, SERVICE_ID);
    } catch (keyErr) {
      logger.error(
        { err: keyErr },
        "Failed to mint IS pod-read key — nothing handed out, the caller may retry"
      );
      return c.json(
        {
          error: "Could not create the AI service key — try again",
          retryable: true,
        },
        503
      );
    }
    const hubProtocolApiKey = minted.plaintext;

    // A later registration may have replaced this key while we attached its
    // grant: then this key is dead. Hand out nothing; the caller retries and
    // ends with the newer, live key.
    if (!(await isHubKeyLive(db, minted.apiKeyId))) {
      logger.warn(
        { podId: payload.podId, serviceId: SERVICE_ID },
        "IS pod-read key was replaced by a newer registration — nothing handed out"
      );
      return c.json(
        {
          error: "A newer registration replaced this key — try again",
          retryable: true,
        },
        409
      );
    }

    logger.info(
      {
        podId: payload.podId,
        serviceId: SERVICE_ID,
        keyPrefix: minted.keyPrefix,
      },
      "Minted per-IS pod-read key (is_internal) for IS directory"
    );

    // Hand the fresh key to the IS ourselves (provision-hub-key-handover.ts):
    // the caller may be the installer, which keeps nothing, and without the
    // key the IS can never sync this pod's agents (its orchestrator). In the
    // background, retried, and dropped if a newer key replaced this one; the
    // response still carries the key as before.
    void handHubKeyToIntelligence(
      { serviceUrl, serviceApiKey, hubProtocolApiKey },
      { stillLive: () => isHubKeyLive(db, minted.apiKeyId) }
    );

    return c.json({ success: true, hubProtocolApiKey });
  } catch (err: any) {
    const msg = err?.message ?? String(err);
    logger.error({ err }, "Failed to register intelligence service");
    return c.json({ error: "Internal server error", detail: msg }, 500);
  }
});

// ─── POST /api/provision/reset-intelligence ──────────────────────────────────
//
// Clears the IS registration from the pod's database so a fresh set of
// credentials can be registered via /register-intelligence. Use this when
// credentials are stale or corrupted — the pod goes back to `connectionState: partial`
// and the next provision cycle delivers a clean key.
//
// Auth: Bearer <cpJwt> — CP-signed ES256 JWT, MUST be type "provision".
//   Lighter JWT types (e.g. "tier_update") are rejected — they carry no IS authority
//   and must not be able to wipe IS credentials.
//
// Security:
//   - JWT signature verified via JWKS (same as /register-intelligence)
//   - type MUST be "provision" — rejects tier_update and other lightweight token types
//   - payload.podId MUST match this pod's Control Plane link podId — prevents JWT replay
//     from a different pod being used to wipe this pod's IS credentials
//
// Returns: { success: true, cleared: boolean }

provisionRouter.post("/reset-intelligence", async (c) => {
  const authHeader = c.req.header("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return c.json({ error: "Missing or invalid Authorization header" }, 401);
  }
  const token = authHeader.slice(7);

  // The issuer pin and the pod id anchor: this pod's Control Plane link.
  const linked = await linkOrFailure(c, "reset-intelligence");
  if ("response" in linked) return linked.response;
  const issuer = controlPlaneIssuer(linked.link);
  const registeredPodId = linked.link?.podId;

  const podPublicUrl = podAudience();
  if (!podPublicUrl) {
    logger.error(
      "reset-intelligence refused: PUBLIC_URL not configured — audience check is mandatory"
    );
    return c.json({ error: "PUBLIC_URL not configured; request refused" }, 500);
  }

  const payload = await verifyTrustedIssuerJwt<{ type: string; podId: string }>(
    token,
    {
      ...issuer,
      audience: podPublicUrl,
    }
  );
  if (!payload) {
    logger.warn(issuer, "reset-intelligence: token verification failed");
    return c.json({ error: "Invalid or expired provision token" }, 401);
  }

  // Only "provision" JWTs carry the authority to reset IS credentials.
  // "tier_update" and other lightweight types must not be able to do this.
  if (payload.type !== "provision") {
    logger.warn(
      { type: payload.type },
      "reset-intelligence: rejected — token type must be 'provision'"
    );
    return c.json(
      {
        error:
          "Invalid token type — only 'provision' tokens may reset IS credentials",
      },
      403
    );
  }

  // Require the pod to have been provisioned before we allow a reset.
  // An unprovisioned pod (no registeredPodId) has nothing to reset, and accepting any
  // valid CP JWT here would allow an adversary to pre-occupy a pod's IS slot.
  if (!registeredPodId) {
    return c.json(
      {
        error:
          "Pod is not yet provisioned — cannot reset a registration that does not exist",
      },
      409
    );
  }

  // Verify the JWT was issued for THIS pod — prevents cross-pod JWT replay.
  // A valid provision JWT for Pod A cannot be used to wipe Pod B's IS credentials.
  if (payload.podId !== registeredPodId) {
    logger.warn(
      { jwtPodId: payload.podId, registeredPodId },
      "reset-intelligence: rejected — JWT podId does not match this pod's registered podId"
    );
    return c.json({ error: "Token was not issued for this pod" }, 403);
  }

  try {
    const db = await getDb();
    const ws = await db.query.workspaces.findFirst();
    if (!ws) return c.json({ error: "No workspace found" }, 404);

    const SERVICE_ID = "synap-hub";

    // Delete the IS record — pod goes back to connectionState: partial
    const deleted = await db
      .delete(intelligenceServices)
      .where(eq(intelligenceServices.serviceId, SERVICE_ID))
      .returning({ id: intelligenceServices.id });

    // Clear intelligenceServiceId from workspace settings
    const existing = (ws.settings as Record<string, unknown>) ?? {};
    const { intelligenceServiceId: _removed, ...rest } = existing;
    await db
      .update(workspaces)
      .set({ settings: rest })
      .where(eq(workspaces.id, ws.id));

    logger.info(
      { cleared: deleted.length > 0 },
      "Intelligence service registration cleared — ready for fresh re-registration"
    );
    return c.json({ success: true, cleared: deleted.length > 0 });
  } catch (err) {
    logger.error({ err }, "Failed to reset intelligence service");
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── POST /api/provision/validate-credentials ────────────────────────────────
//
// Live IS credential probe — calls GET {isUrl}/api/validate with the stored key
// and updates intelligenceServices.status accordingly.
//
// This is the ONLY endpoint that makes an outbound call to the IS for validation.
// /api/provision/status is public and reads the cached DB status instead.
//
// Auth: Bearer <cpJwt>, type MUST be "provision".
// Called by the CP after provisioning to confirm credentials landed correctly.
//
// Security:
//   - type MUST be "provision" (rejects tier_update and other lightweight types)
//   - payload.podId MUST match registered podId — prevents cross-pod JWT replay
//   - pod MUST already be provisioned (registeredPodId must exist) — rejects calls
//     against unprovisioned pods where any valid JWT would otherwise pass
//   - SSRF prevention: the URL probed (svc.webhookUrl) is verified against
//     payload.intelligenceHubUrl from the CP-signed JWT — ensures we only probe
//     the URL the CP explicitly authorized, even if the DB record is tampered
//   - Only HTTP 401 marks credentials as invalid — transient errors (500, 503,
//     network timeout) leave status unchanged to avoid false positives
//
// Returns: { credentialsValid: boolean | null, status: string }

// ─── Retired: POST /api/provision/seed-admin ────────────────────────────────
//
// Initial ownership must be created through Pod-local setup. Once a Pod has an
// approved issuer and a local scope, issuer-driven membership uses access-grants.

provisionRouter.post("/seed-admin", (c) =>
  retiredProvisioningEndpoint(c, "/api/federation/access-grants")
);

// ─── Retired: POST /api/provision/activate-member ───────────────────────────

provisionRouter.post("/activate-member", (c) =>
  retiredProvisioningEndpoint(c, "/api/federation/access-grants")
);

// ─── Retired: POST /api/provision/admin-recovery-link ───────────────────────
//
// Password recovery is a direct user-authentication flow, not an issuer action.

provisionRouter.post("/admin-recovery-link", (c) =>
  retiredProvisioningEndpoint(c, "/self-service/recovery/browser")
);

/**
 * POST /api/provision/update-settings — the Control Plane sets this pod's
 * update CHANNEL (its dashboard's channel control).
 *
 * Authenticated like every CP→pod door here: a CP-signed token (approved
 * issuer pinned from this pod's own link, aud = this pod, purpose
 * `update-settings`, single-use) naming THIS pod's registered id. It lands in
 * `applyPodUpdateSettings`, the same writer as the owner's
 * `PUT /api/pod-updates/settings` — one writer, not a second copy. The host's
 * setting file is written from it; ordering the update itself is the CP's
 * separate pod-agent order.
 */
provisionRouter.post("/update-settings", async (c) => {
  const authHeader = c.req.header("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return c.json({ error: "Missing or invalid Authorization header" }, 401);
  }
  const linked = await linkOrFailure(c, "update-settings");
  if ("response" in linked) return linked.response;
  const registeredPodId = linked.link?.podId;

  const podPublicUrl = podAudience();
  if (!podPublicUrl) {
    logger.error("update-settings refused: PUBLIC_URL not configured");
    return c.json({ error: "PUBLIC_URL not configured; request refused" }, 500);
  }
  const payload = await verifyTrustedIssuerJwt<{
    type: string;
    podId?: string;
    channel?: unknown;
  }>(authHeader.slice(7), {
    ...controlPlaneIssuer(linked.link),
    audience: podPublicUrl,
    expectedType: "update-settings",
  });
  if (!payload) return c.json({ error: "Invalid or expired token" }, 401);
  // A pod with no registered id has no CP link to be told anything by, and a
  // token for another pod must never set this one's channel.
  if (!registeredPodId || payload.podId !== registeredPodId) {
    return c.json({ error: "Token was not issued for this pod" }, 403);
  }
  if (!isUpdateChannel(payload.channel)) {
    return c.json({ error: "invalid_request" }, 400);
  }
  let applied;
  try {
    applied = await applyPodUpdateSettings(podUpdatesDeps, {
      channel: payload.channel,
    });
  } catch (err) {
    logger.error({ err }, "update-settings: could not store the setting");
    return c.json({ error: "settings_unavailable" }, 503);
  }
  if (!applied) return c.json({ error: "settings_unavailable" }, 503);
  logger.info(
    { from: applied.previous.channel, to: applied.next.channel },
    "Update channel set by the Control Plane"
  );
  // Same audit row as the owner's PUT, with the Control Plane as the actor.
  await podUpdatesDeps.audit({
    userId: "control-plane",
    change: "pod_updates.settings_changed",
    data: {
      actor: "control-plane",
      issuer: (payload as { iss?: string }).iss,
      from: {
        auto: applied.previous.auto,
        channel: applied.previous.channel,
      },
      to: applied.next,
    },
  });
  return c.json({ ok: true, channel: applied.next.channel });
});

/**
 * The claims of a Control Plane token for one of the pod-app doors, checked as
 * `/update-settings` checks its own (approved issuer pinned from the link,
 * aud = this pod, `type` = the route, single-use, THIS pod's registered id),
 * or the response that refuses it.
 */
async function podAppDoorClaims<T extends object>(
  c: Context,
  purpose: "pod-apps-status" | "pod-app-renew"
): Promise<
  { claims: T & { iss?: string; podId?: string } } | { response: Response }
> {
  const authHeader = c.req.header("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return {
      response: c.json(
        { error: "Missing or invalid Authorization header" },
        401
      ),
    };
  }
  const linked = await linkOrFailure(c, purpose);
  if ("response" in linked) return linked;
  const registeredPodId = linked.link?.podId;
  const podPublicUrl = podAudience();
  if (!podPublicUrl) {
    logger.error(`${purpose} refused: PUBLIC_URL not configured`);
    return {
      response: c.json(
        { error: "PUBLIC_URL not configured; request refused" },
        500
      ),
    };
  }
  const claims = await verifyTrustedIssuerJwt<
    T & { iss?: string; podId?: string }
  >(authHeader.slice(7), {
    ...controlPlaneIssuer(linked.link),
    audience: podPublicUrl,
    expectedType: purpose,
  });
  if (!claims) {
    return { response: c.json({ error: "Invalid or expired token" }, 401) };
  }
  if (!registeredPodId || claims.podId !== registeredPodId) {
    return {
      response: c.json({ error: "Token was not issued for this pod" }, 403),
    };
  }
  return { claims };
}

/**
 * POST /api/provision/pod-apps-status — the apps approved for the whole pod
 * (those named by client id), with the document each was approved on and the
 * one it serves now.
 */
provisionRouter.post("/pod-apps-status", async (c) => {
  const door = await podAppDoorClaims(c, "pod-apps-status");
  if ("response" in door) return door.response;
  try {
    return c.json(await podAppsStatusForManager());
  } catch (err) {
    logger.error({ err }, "pod-apps-status: could not read the pod's apps");
    return c.json({ error: "settings_unavailable" }, 503);
  }
});

/** The HTTP status of each renewal refusal; its `code` is stable. */
const RENEWAL_REFUSAL_STATUS = {
  pod_not_managed: 403,
  renewal_turned_off: 403,
  manager_not_admin: 403,
  app_not_approved: 404,
  app_has_no_document: 409,
  document_unreadable: 409,
  document_changed: 409,
  nothing_to_renew: 409,
} as const satisfies Record<PodAppRenewalRefusal, number>;

/**
 * POST /api/provision/pod-app-renew — the pod's manager renews an app ALREADY
 * approved for the whole pod, on the document hash the token names. It never
 * adds an app (`services/pod-app-renewal.ts` in @synap/api).
 */
provisionRouter.post("/pod-app-renew", async (c) => {
  const door = await podAppDoorClaims<{
    clientId?: unknown;
    documentSha256?: unknown;
  }>(c, "pod-app-renew");
  if ("response" in door) return door.response;
  const { clientId, documentSha256, iss } = door.claims;
  if (
    typeof clientId !== "string" ||
    !clientId ||
    typeof documentSha256 !== "string" ||
    !documentSha256
  ) {
    return c.json({ error: "invalid_request", code: "invalid_request" }, 400);
  }
  let renewed;
  try {
    renewed = await renewPodAppForManager({ clientId, documentSha256 });
  } catch (err) {
    logger.error({ err }, "pod-app-renew: could not renew the approval");
    return c.json({ error: "settings_unavailable" }, 503);
  }
  if (!renewed.ok) {
    return c.json(
      { error: renewed.code, code: renewed.code },
      RENEWAL_REFUSAL_STATUS[renewed.code]
    );
  }
  logger.info({ clientId }, "Pod app approval renewed for the pod's manager");
  await audit({
    userId: "control-plane",
    change: "pod_app.renewed",
    data: {
      actor: "control-plane",
      issuer: iss,
      onBehalfOf: renewed.managerUserId,
      clientId,
      from: renewed.fromSha256,
      to: documentSha256,
    },
  });
  return c.json({ ok: true, clientId, documentSha256 });
});

provisionRouter.post("/validate-credentials", async (c) => {
  const authHeader = c.req.header("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return c.json({ error: "Missing or invalid Authorization header" }, 401);
  }
  const token = authHeader.slice(7);

  // The issuer pin and the pod id anchor: this pod's Control Plane link.
  const linked = await linkOrFailure(c, "validate-credentials");
  if ("response" in linked) return linked.response;
  const issuer = controlPlaneIssuer(linked.link);
  const registeredPodId = linked.link?.podId;

  const podPublicUrl = podAudience();
  if (!podPublicUrl) {
    logger.error(
      "validate-credentials refused: PUBLIC_URL not configured — audience check is mandatory"
    );
    return c.json({ error: "PUBLIC_URL not configured; request refused" }, 500);
  }

  const payload = await verifyTrustedIssuerJwt<{
    type: string;
    podId: string;
    intelligenceHubUrl?: string;
  }>(token, {
    ...issuer,
    audience: podPublicUrl,
  });
  if (!payload) {
    return c.json({ error: "Invalid or expired provision token" }, 401);
  }
  if (payload.type !== "provision") {
    return c.json(
      {
        error:
          "Invalid token type — only 'provision' tokens may validate credentials",
      },
      403
    );
  }

  // Require the pod to already be provisioned. An unprovisioned pod has no IS to validate,
  // and accepting JWTs without a known podId anchor is weaker than requiring registration first.
  if (!registeredPodId) {
    return c.json(
      {
        error:
          "Pod is not yet provisioned — complete provisioning before validating credentials",
      },
      409
    );
  }
  if (payload.podId !== registeredPodId) {
    logger.warn(
      { jwtPodId: payload.podId, registeredPodId },
      "validate-credentials: rejected — JWT podId does not match this pod's registered podId"
    );
    return c.json({ error: "Token was not issued for this pod" }, 403);
  }

  try {
    const db = await getDb();
    const ws = await db.query.workspaces.findFirst({
      columns: { settings: true },
    });
    const intelligenceServiceId = (ws?.settings as Record<string, unknown>)
      ?.intelligenceServiceId as string | undefined;

    if (!intelligenceServiceId) {
      return c.json({ credentialsValid: null, status: "not_registered" });
    }

    const svc = await db.query.intelligenceServices.findFirst({
      where: eq(intelligenceServices.serviceId, intelligenceServiceId),
      columns: { id: true, webhookUrl: true, status: true, apiKey: true },
    });

    if (!svc) {
      return c.json({ credentialsValid: null, status: "not_found" });
    }

    if (!svc.apiKey) {
      return c.json({ credentialsValid: null, status: "no_key" });
    }

    // SSRF prevention: the URL we probe must match what the CP authorized in the JWT.
    // This ensures we only call the CP-sanctioned IS endpoint, even if the DB record
    // was somehow modified to point at an internal or attacker-controlled URL.
    if (
      payload.intelligenceHubUrl &&
      svc.webhookUrl !== payload.intelligenceHubUrl
    ) {
      logger.warn(
        { stored: svc.webhookUrl, authorized: payload.intelligenceHubUrl },
        "validate-credentials: stored IS URL does not match JWT-authorized URL — rejecting probe"
      );
      return c.json(
        { error: "Stored IS URL does not match authorized intelligenceHubUrl" },
        403
      );
    }

    // Live probe — decrypt stored key and call IS /api/validate
    // Only HTTP 401 means "key rejected" → credential_error.
    // All other non-2xx (500, 503, network timeout) are transient — don't mark as invalid.
    let credentialsValid: boolean | null = null;
    let newStatus = svc.status;
    let httpStatus: number | null = null;
    try {
      const isKey = resolveServiceKey(svc.apiKey as string, {
        column: "intelligence_services.api_key",
        rowId: svc.id,
      });
      const validateRes = await fetch(`${svc.webhookUrl}/api/validate`, {
        headers: { Authorization: `Bearer ${isKey}` },
        signal: AbortSignal.timeout(5000),
      });
      httpStatus = validateRes.status;

      if (validateRes.ok) {
        credentialsValid = true;
        newStatus = "active";
      } else if (validateRes.status === 401) {
        // Definitive rejection — key is not recognized by IS
        credentialsValid = false;
        newStatus = "credential_error";
      } else {
        // IS returned 403, 429, 500, 503, etc. — transient or policy issue, not invalid key
        credentialsValid = null;
        logger.warn(
          { webhookUrl: svc.webhookUrl, httpStatus },
          "IS returned non-401 non-2xx during credential probe — treating as transient, not marking credential_error"
        );
      }

      // Only persist definitive outcomes to DB (true → active, false → credential_error)
      if (credentialsValid !== null) {
        await db
          .update(intelligenceServices)
          .set({ status: newStatus, updatedAt: new Date() })
          .where(eq(intelligenceServices.serviceId, intelligenceServiceId));
      }

      logger.info(
        { credentialsValid, httpStatus, webhookUrl: svc.webhookUrl },
        "IS credential validation complete"
      );
    } catch {
      credentialsValid = null; // network timeout or IS unreachable — not a credential error
      logger.warn(
        { webhookUrl: svc.webhookUrl },
        "IS credential probe timed out or threw — IS may be unreachable (not marking credential_error)"
      );
    }

    return c.json({ credentialsValid, status: newStatus });
  } catch (err) {
    logger.error({ err }, "Credential validation error");
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── GET /api/provision/status ────────────────────────────────────────────────
//
// Anyone gets the LIVENESS answer: connection state, issue codes, whether the
// IS credential is valid and the IS row's status — `restricted: true`, no
// identifier, no URL, no live probe (an anonymous caller cannot make the pod
// call out). The DETAILS (the pod's CP id, the IS URLs and the live probe,
// version, update history, courier host, split-brain) go to its approved
// Control Plane (a CP-signed JWT through the one trusted-issuer door, type
// `pod-status`, or `provision` from older CP callers) or a pod admin's
// session. A Bearer token that fails verification is a 401, as before.
// Never returns a secret (cpApiKey, IS apiKey) to anyone.
//
// `credentialsValid` is derived from the cached `intelligenceServices.status` in the
// DB — NOT from a live IS probe. Use POST /api/provision/validate-credentials
// (CP-JWT-gated) to run the live probe and refresh the cached status.
//
// connectionState:
//   "connected"   — CP connection + IS registered + credentials valid
//   "partial"     — CP connection exists but IS missing OR credentials invalid
//   "disconnected"— No CP connection

/**
 * Who reads the status: "details" for the pod's approved Control Plane (a
 * CP-signed JWT, verified and consumed by the one trusted-issuer door) or a
 * pod admin's session; "public" for anyone else; "denied" when a Bearer token
 * was presented and refused. A session that is not a pod admin's is public.
 */
async function statusReader(
  c: Context,
  link: ControlPlaneLink | null
): Promise<"details" | "public" | "denied"> {
  const authHeader = c.req.header("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const audience = podAudience();
    if (!audience) return "denied";
    const payload = await verifyTrustedIssuerJwt(authHeader.slice(7), {
      ...controlPlaneIssuer(link),
      audience,
      expectedType: ["pod-status", "provision"],
    });
    return payload ? "details" : "denied";
  }
  if (!c.req.header("cookie") && !c.req.header("x-session-token")) {
    return "public";
  }
  try {
    const session = await getSession(c.req.raw.headers);
    const identityId = session?.identity?.id as string | undefined;
    if (!identityId) return "public";
    const account = await findAccountByIdentity(identityId);
    return account && (await isPodAdmin(account.userId)) ? "details" : "public";
  } catch (err) {
    // A failed session read is not an admin; the caller still gets liveness.
    logger.warn({ err }, "provision status: session read failed");
    return "public";
  }
}

/**
 * Who may read the pod's DIAGNOSTICS (`/diagnose-intelligence`, the details of
 * `/status/release`): the `/status` details reader (the pod's approved Control
 * Plane through the trusted-issuer door, or a pod admin's session), plus an
 * in-container caller over loopback (`isDirectLoopbackCall`, decided on the
 * socket, never a header): the update engine reads `/status/release` that way
 * (`docker exec … fetch('http://localhost:4000/status/release')`).
 *
 * Everyone else is "public": these routes disclose the shared intelligence
 * service's private address, a key fingerprint, the migration ledger and
 * pending conversions, and `/diagnose-intelligence` fires two outbound probes
 * per hit (audit pod-doors F4).
 */
export async function podDiagnosticsReader(
  c: Context
): Promise<"details" | "public" | "denied"> {
  if (isDirectLoopbackCall(c)) return "details";
  const cp = await readControlPlaneLink();
  return statusReader(c, cp);
}

/** `owner` of the details status: the pod's owner, none, or a failed read. */
async function readOwnerForCp(): Promise<
  | { read: "ok"; email: string; access: unknown }
  | { read: "none" }
  | { read: "failed" }
> {
  try {
    const owner = await readPodOwnerAccess();
    return owner ? { read: "ok", ...owner } : { read: "none" };
  } catch (err) {
    logger.warn({ err }, "provision status: owner read failed");
    return { read: "failed" };
  }
}

provisionRouter.get("/status", async (c) => {
  try {
    // The CP connection is POD-level state: the link the registration or
    // enroll door recorded (`readControlPlaneLink`), never a workspace's
    // settings — a pod registered after July has no such workspace record and
    // read "disconnected" while its CP link was fine. A failed read is a 500
    // (the catch below), never "disconnected".
    const cp = await readControlPlaneLink();

    const reader = await statusReader(c, cp);
    if (reader === "denied") {
      return c.json({ error: "Issuer is not approved for this Pod" }, 401);
    }

    // The service that ACTUALLY serves — through the resolver routing itself
    // uses (capability → workspace → user → pod default → env), never a
    // `workspaces.findFirst().settings.intelligenceServiceId` read, which named
    // whichever space came first. Optional `?workspaceId=` lenses it to one
    // space; without it this is the pod-level answer (the pod default).
    const wsParam = c.req.query("workspaceId");
    if (
      wsParam !== undefined &&
      !z.string().uuid().safeParse(wsParam).success
    ) {
      return c.json({ error: "workspaceId must be a UUID" }, 400);
    }
    const serving = await describeServingIntelligence({
      workspaceId: wsParam,
    });
    const svc = serving.service;

    // `intelligenceService` stays the REGISTERED-row record (consumers read
    // `.status` to decide `active`); an env-served pod keeps it null and is
    // named by `serviceProbe.source: "env_fallback"` below.
    let intelligenceService: {
      serviceId: string;
      url: string;
      status: string;
    } | null = null;
    // credentialsValid: derived from DB-cached status, NOT a live probe.
    // POST /api/provision/validate-credentials (CP-JWT-gated) updates this.
    let credentialsValid: boolean | null = null;
    const connectionIssues: string[] = [];

    if (svc) {
      intelligenceService = {
        serviceId: svc.serviceId,
        url: svc.webhookUrl,
        status: svc.status,
      };

      // Use DB-cached status to derive credentialsValid — no live outbound call.
      // "active" = credentials last verified OK (or never checked → assume valid)
      // "credential_error" = live probe previously confirmed stale key
      if (svc.status === "credential_error") {
        credentialsValid = false;
        connectionIssues.push("credentials_invalid");
      } else if (svc.status === "expiring") {
        // Key works but expires within 14 days
        credentialsValid = true;
        connectionIssues.push("key_expiring");
      } else if (svc.status === "active") {
        credentialsValid = true;
      }
      // Other statuses (disabled, etc.) leave credentialsValid = null

      // Check if the stored key can be decrypted — catches missing/changed encryption key
      if (svc.apiKey) {
        try {
          resolveServiceKey(svc.apiKey, {
            column: "intelligence_services.api_key",
            rowId: svc.id,
          });
        } catch {
          connectionIssues.push("key_decrypt_failed");
        }
      }
    }

    // Detect "partial" state: CP connected but IS credentials never delivered.
    // This happens when the IS self-registration push failed during provisioning.
    if (cp && !intelligenceService) {
      connectionIssues.push("hub_not_registered");
    }

    const connectionState = !cp
      ? "disconnected"
      : intelligenceService && credentialsValid !== false
        ? "connected"
        : "partial";

    // Build detailed issue descriptions for each connection issue
    const connectionIssueDetails: Array<{ code: string; hint: string }> = [];
    const issueHints: Record<string, string> = {
      credentials_invalid:
        "API key was rejected by IS. Re-provision to generate a new key.",
      key_decrypt_failed:
        "SYNAP_SERVICE_ENCRYPTION_KEY env var is missing or changed.",
      key_expiring: "API key expires within 14 days. Re-provision to refresh.",
      hub_not_registered:
        "Intelligence Service has not registered with this pod.",
    };
    for (const issue of connectionIssues) {
      if (issueHints[issue]) {
        connectionIssueDetails.push({ code: issue, hint: issueHints[issue] });
      }
    }

    if (reader === "public") {
      return c.json({
        restricted: true,
        connected: !!cp,
        connectionState,
        connectionIssues,
        connectionIssueDetails:
          connectionIssueDetails.length > 0
            ? connectionIssueDetails
            : undefined,
        credentialsValid,
        intelligenceService: intelligenceService
          ? { status: intelligenceService.status }
          : null,
      });
    }

    const [plan, planSync] = await Promise.all([
      readControlPlaneEntitlement(),
      readControlPlaneEntitlementSync(),
    ]);

    // The URL the runtime actually uses — the resolver's own answer.
    const resolvedIsUrl: string = serving.url;
    const resolvedIsSource: "database" | "env_fallback" =
      serving.source === "registered" ? "database" : "env_fallback";

    // LIVE reachability of the URL the runtime would actually use. Every field
    // above this line is a cached DB row; this one asks the service. Both are
    // reported, because they answer different questions and a pod can be
    // unregistered-but-serving (env fallback) or registered-but-down.
    const serviceProbe = await probeIntelligenceService(resolvedIsUrl);

    return c.json({
      connected: !!cp,
      connectionState,
      connectionIssues,
      connectionIssueDetails:
        connectionIssueDetails.length > 0 ? connectionIssueDetails : undefined,
      // null = IS unreachable (can't check); true/false = probe result
      credentialsValid,
      controlPlane: cp
        ? {
            url: cp.url,
            podId: cp.podId,
            connectedAt: cp.since,
            // The last time the CP answered this pod (its plan pull).
            lastPingAt: plan?.checkedAt ?? null,
            // No record names an expected IS URL since the July retirement.
            authorizedHubUrl: null,
            source: cp.source,
          }
        : null,
      // The plan this pod enforces (pulled from its CP) and the last pull.
      plan: plan
        ? {
            tier: plan.tier,
            status: plan.status,
            trialEnd: plan.trialEnd,
            lab: plan.lab,
            source: plan.source,
            checkedAt: plan.checkedAt,
          }
        : null,
      planSync,
      // null when unprovisioned — same contract as controlPlane above. Spreading
      // a null here would emit `{}`, which reads as "provisioned, status unknown"
      // to every consumer that truth-tests the object.
      intelligenceService: intelligenceService
        ? {
            ...intelligenceService,
            resolvedUrl: resolvedIsUrl,
            source: resolvedIsSource,
          }
        : null,
      // LIVE probe of the resolved IS URL — the ONE fact here that is measured
      // rather than remembered. `reachable: true` alongside
      // `intelligenceService: null` is a real and common state: the pod is
      // serving AI through the env fallback while the CP registration row is
      // absent or stale. Consumers must treat this as evidence of REACHABILITY
      // only — it does not assert that credentials are valid.
      serviceProbe: {
        ...serviceProbe,
        url: resolvedIsUrl,
        source: resolvedIsSource,
      },
      // Pod version info — read from env (set by install.sh / synap update)
      podVersion: process.env.BACKEND_VERSION || null,
      // Courier (SMTP) status — drives the "no recovery email arriving" warning
      // on the dashboard. We don't actually send mail from the backend; Kratos
      // does. We only mirror SMTP_CONNECTION_URI here so the backend can report
      // whether the courier is wired to a real relay or the localhost catch-all.
      // - status="configured" → real SMTP host, mail should deliver
      // - status="catchall"   → smtp://localhost:1025 default, mail goes nowhere;
      //                          an unset/empty value too (compose gives Kratos
      //                          that same default when it is unset)
      // - status="unknown"    → a value we cannot parse
      courier: courierStatus(),
      // Auto-update setting (U3) + the engine's last outcome (U4). The CP's
      // health poll reads this to decide whether to push a release and to
      // email the owner when an update rolled back. Metadata only — no path,
      // no secret; each part reports its own failed read instead of a default.
      // `host`: what the host does about automatic updates (its timer, the
      // effective policy and where each value came from).
      updates: await buildPodUpdatesStatus({
        readSettingsRaw: readPodUpdateSettingsRaw,
        readLastUpdate: () => readLastUpdate(),
        readHostAutoUpdate: () => readHostAutoUpdate(),
      }),
      // Host + database resources vs their alert thresholds (plan P3, G10):
      // the level, whether the host still reports, the open alerts. A failed
      // read is `{ read: "failed" }`, never "ok".
      resources: await podResourcesStatus(),
      // Who owns this pod now, for the CP to reconcile its own record when an
      // ownership notice was lost. Details readers only (the CP's signed call
      // or a pod admin): never in the public answer above, it names an email.
      // Same projection the ownership notice sends. A failed read says so.
      owner: await readOwnerForCp(),
      // Split-brain status (for frontend banner + CP dashboard)
      ...(await (async () => {
        try {
          const syncState = await getSyncGenerationState();
          return {
            splitBrain: syncState.splitBrainDetected,
            podRole: syncState.role,
          };
        } catch {
          // sync_generation table may not exist yet
          return { splitBrain: false, podRole: "primary" };
        }
      })()),
    });
  } catch (err) {
    logger.error({ err }, "Provision status error");
    return c.json({ error: "Internal server error" }, 500);
  }
});

// ─── GET /api/provision/debug ────────────────────────────────────────────────
//
// Operator debug endpoint: returns pod trust state, Kratos health, and token
// configuration without exposing secrets. Requires a valid approved-issuer
// JWT, so only a Pod operator's trusted control surface can call this.

provisionRouter.get("/debug", async (c) => {
  const podPublicUrl = podAudience();
  if (!podPublicUrl) {
    return c.json({ error: "PUBLIC_URL not configured" }, 500);
  }

  const authHeader = c.req.header("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return c.json({ error: "Missing Authorization header" }, 401);
  }
  const token = authHeader.slice(7);
  const payload = await verifyTrustedIssuerJwt(token, {
    audience: podPublicUrl,
  });
  if (!payload) {
    return c.json({ error: "Issuer is not approved for this Pod" }, 401);
  }

  const kratosAdminUrl =
    process.env.KRATOS_ADMIN_URL || "http://localhost:4434";

  // Probe Kratos admin health
  let kratosHealthy = false;
  let kratosVersion: string | null = null;
  let kratosError: string | null = null;
  try {
    const healthRes = await fetch(`${kratosAdminUrl}/admin/version`, {
      signal: AbortSignal.timeout(3000),
    });
    if (healthRes.ok) {
      const data = (await healthRes.json()) as { version?: string };
      kratosHealthy = true;
      kratosVersion = data.version ?? null;
    } else {
      kratosError = `HTTP ${healthRes.status}`;
    }
  } catch (err) {
    kratosError = err instanceof Error ? err.message : String(err);
  }

  // Read trusted issuers
  let trustedIssuers: Array<{
    issuerUrl: string;
    status: string;
    isBuiltIn: boolean;
    createdAt: string;
  }> = [];
  let controlPlaneLink: Record<string, unknown> | null = null;
  try {
    const svc = new TrustedIssuerService();
    const issuers = await svc.list();
    trustedIssuers = issuers.map((i) => ({
      issuerUrl: i.issuerUrl,
      status: i.status,
      isBuiltIn: i.isBuiltIn ?? false,
      createdAt: i.createdAt?.toISOString() ?? "",
    }));

    const cp = await readControlPlaneLink();
    if (cp) {
      controlPlaneLink = {
        url: cp.url,
        podId: cp.podId,
        connectedAt: cp.since,
        source: cp.source,
      };
    }
  } catch (err) {
    logger.warn({ err }, "debug: could not read trusted issuers or workspace");
  }

  const provToken = process.env.PROVISIONING_TOKEN;

  return c.json({
    pod: {
      publicUrl: podPublicUrl,
      sharedPodMode: process.env.SHARED_POD_MODE === "true",
      kratosAdminUrl,
    },
    trust: {
      cpTrusted: trustedIssuers.some(
        (i) => i.status === "approved" && i.isBuiltIn
      ),
      issuers: trustedIssuers,
      controlPlaneLink,
    },
    kratos: {
      healthy: kratosHealthy,
      version: kratosVersion,
      error: kratosError,
    },
    provisioningToken: {
      configured: !!provToken,
      // A fingerprint (`sha256:` + 8 hex), never characters of the token: an
      // operator compares it with the CP's, nothing of the secret leaves.
      fingerprint: provToken ? keyFingerprintOf(provToken) : null,
    },
  });
});

/**
 * `sha256:` + the first 8 hex of the key's SHA-256 — enough for an operator to
 * tell two keys apart, nothing of the key itself. `/diagnose-intelligence` is
 * unauthenticated and used to return the first 12 characters of the decrypted
 * IS key.
 */
export function keyFingerprintOf(key: string): string {
  return `sha256:${createHash("sha256").update(key).digest("hex").slice(0, 8)}`;
}

// ─── GET /api/provision/diagnose-intelligence ────────────────────────────────
//
// Diagnostic endpoint: resolves the IS URL, probes health/ready, validates auth.
// Pod admin, the pod's Control Plane, or an in-container caller only
// (`podDiagnosticsReader`); anyone else gets a 401 and no probe is fired.

provisionRouter.get("/diagnose-intelligence", async (c) => {
  // Behind the diagnostics reader BEFORE anything is resolved or probed: an
  // anonymous hit learns nothing and makes the pod call nothing.
  const reader = await podDiagnosticsReader(c);
  if (reader !== "details") {
    return c.json(
      {
        error:
          "Intelligence diagnostics are for a pod admin or the pod's Control Plane.",
      },
      401
    );
  }

  const issues: string[] = [];

  // 1. Resolve the service that ACTUALLY serves — through the resolver routing
  //    itself uses (capability → workspace → user → pod default → env). This
  //    used to read `workspaces.findFirst().settings.intelligenceServiceId`,
  //    i.e. whichever space came first, so it could diagnose a service nobody
  //    routes to. `?workspaceId=` lenses it to one space (that space's pinned
  //    service, else the pod default).
  const wsParam = c.req.query("workspaceId");
  if (wsParam !== undefined && !z.string().uuid().safeParse(wsParam).success) {
    return c.json({ error: "workspaceId must be a UUID" }, 400);
  }

  let resolvedUrl: string | null = null;
  let resolvedSource: "database" | "env" | "none" = "none";
  let resolvedVia: string | null = null;
  // A fingerprint, never characters of the key, even to an admin.
  let keyFingerprint: string | null = null;

  try {
    const serving = await describeServingIntelligence({
      workspaceId: wsParam,
    });
    resolvedUrl = serving.url;
    resolvedVia = serving.via;
    const svc = serving.service;
    if (svc) {
      resolvedSource = "database";
      try {
        const decrypted = resolveServiceKey(svc.apiKey, {
          column: "intelligence_services.api_key",
          rowId: svc.id,
        });
        keyFingerprint = decrypted ? keyFingerprintOf(decrypted) : null;
      } catch {
        keyFingerprint = null;
        issues.push("key_decrypt_failed");
      }
      if (!svc.enabled) issues.push("service_disabled");
      if (svc.status === "credential_error") issues.push("credentials_invalid");
    } else {
      resolvedSource = "env";
      if (!process.env.INTELLIGENCE_HUB_URL) {
        issues.push("no_env_url_using_default");
      }
    }
  } catch (err) {
    logger.error({ err }, "diagnose-intelligence: resolution failed");
    resolvedUrl = envIntelligenceEndpoint();
    resolvedSource = "env";
    issues.push("db_resolution_error");
  }

  // 2. Health check
  // Same probe `/status` uses — one implementation, so the two endpoints can
  // never disagree about whether the service answered. `noCache` because a
  // diagnostic must reflect NOW, not a memo from five seconds ago.
  const probe = await probeIntelligenceService(resolvedUrl, {
    timeoutMs: 5_000,
    noCache: true,
  });
  const healthResult = {
    reachable: probe.reachable,
    status: probe.httpStatus,
    latencyMs: probe.latencyMs,
  };
  if (!probe.reachable) {
    issues.push(probe.error === "timeout" ? "health_timeout" : "unreachable");
  }

  // Readiness — distinct from health: the process answers, but is it serving?
  let readyResult: { reachable: boolean; latencyMs?: number } = {
    reachable: false,
  };
  if (healthResult.reachable) {
    try {
      const start = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        const resp = await fetch(`${resolvedUrl}/ready`, {
          signal: controller.signal,
        });
        readyResult = { reachable: resp.ok, latencyMs: Date.now() - start };
        if (!resp.ok) issues.push("not_ready");
      } finally {
        clearTimeout(timer);
      }
    } catch {
      readyResult = { reachable: false };
      issues.push("ready_check_failed");
    }
  }

  // Credential validity is NOT probed here, and must not be guessed.
  //
  // What stood here sent the LITERAL STRING "redacted" as the API key to
  // `/api/validate` and reported `valid: resp.ok`. It could never validate
  // anything: a real key was never sent, so a rejection proved nothing and an
  // acceptance would have proved less. It reported `key_rejected` on a healthy
  // pod with correct credentials.
  //
  // The live credential check already exists as its own door —
  // POST /api/provision/validate-credentials — which holds the decrypted key
  // and refreshes the cached `intelligenceServices.status`. `null` here means
  // "not checked on this path", which is the truth.
  const authResult: {
    valid: boolean | null;
    keyFingerprint: string | null;
  } = {
    valid: null,
    keyFingerprint,
  };

  return c.json({
    resolved: { url: resolvedUrl, source: resolvedSource, via: resolvedVia },
    health: healthResult,
    ready: readyResult,
    auth: authResult,
    issues,
  });
});

// ─── Retired: the OpenClaw add-on endpoints ──────────────────────────────────
//
// GET addon-status, POST activate-addon and POST deactivate-addon served one
// add-on, OpenClaw, which Synap no longer bundles (2026-10-14: any agent connects
// through its own key). An older Control Plane may still call them: it gets an
// explicit 410, never a guess.

provisionRouter.get("/addon-status", (c) => retiredProvisioningEndpoint(c));
provisionRouter.post("/activate-addon", (c) => retiredProvisioningEndpoint(c));
provisionRouter.post("/deactivate-addon", (c) =>
  retiredProvisioningEndpoint(c)
);

// ─── Retired: POST /api/provision/disconnect ─────────────────────────────────
//
// It deleted the pre-July `workspaces.settings.controlPlane` record. The link is
// now the enrollment record in the deploy dir, the operator's file, which a CP
// token cannot remove. No caller remains (CP, CLI and backend checked
// 2026-10-23): an older one gets an explicit 410.

provisionRouter.post("/disconnect", (c) => retiredProvisioningEndpoint(c));
