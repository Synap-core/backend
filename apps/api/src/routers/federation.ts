/**
 * Generic trusted-issuer federation endpoints.
 *
 * The Pod knows only approved issuers, opaque issuer subjects, and its own
 * local membership. It never receives an external orchestrator's Pod ID or a
 * product-specific account identifier.
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import jwt from "jsonwebtoken";
import { createLogger } from "@synap-core/core";
import {
  authMiddleware,
  attachOidcCredentialToIdentity,
  recordBootstrapPasswordFingerprint,
} from "@synap/auth";
import {
  activateFederatedMember,
  assertFederatedAccessTarget,
  bindExistingFederatedIdentity,
  consumeFederatedAssertionReceipt,
  consumeIssuerIdentityLinkReceipt,
  createIssuerIdentityLinkReceipt,
  and,
  arrayContains,
  eq,
  getDb,
  podSettings,
  readPodUserAccess,
  hasActivePodAccess,
  PodOwnerAlreadyClaimedError,
  PodOwnerNotClaimedError,
  FederatedApplicationConnectionService,
  seedAdminUser,
  type PodUserAccess,
  TrustedIssuerService,
  TRUSTED_ISSUER_CAPABILITIES,
  CONTROL_PLANE_ISSUER_SCOPES,
} from "@synap/database";
import {
  federatedIdentityLinks,
  federatedApplicationConnections,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import {
  normalizeIssuerUrl,
  normalizeApplicationCallbackUrl,
  normalizeApplicationClientId,
  normalizeApplicationConnectionScopes,
  normalizeApplicationOrigin,
  normalizePublisherUrl,
  hashOpaqueApplicationConnectionValue,
  podAudience,
  verifyIssuerJwt,
  verifyTrustedIssuerJwt,
  grantOwnerSynapAiDefaultReach,
  reconcileBaseDefaults,
  type VerifiedRequesterAccount,
} from "@synap/api";
import { configuredPodAdminBase } from "../pod-admin-config.js";
import {
  readCloudSignInSettings,
  readCloudTrust,
  writeCloudTrustIfUnset,
} from "../cloud-trust.js";
import { probeKratosCloudMethod } from "./kratos-cloud-method.js";

const logger = createLogger({ module: "federation" });
export const federationRouter = new Hono();

const MAX_ASSERTION_LENGTH = 16_384;
const MAX_FEDERATED_ASSERTION_LIFETIME_SECONDS = 300;

const assertionEnvelope = z.object({
  assertion: z.string().min(1).max(MAX_ASSERTION_LENGTH),
});
const workspaceScopeSchema = z.object({
  kind: z.literal("workspace"),
  id: z.string().uuid(),
});
const projectScopeSchema = z.object({
  kind: z.literal("project"),
  id: z.string().uuid(),
});
const grantScopeSchema = z.discriminatedUnion("kind", [
  workspaceScopeSchema,
  projectScopeSchema,
]);
// Pod-wide access does not create a synthetic membership record. It means
// the issuer is asking the Pod to select from the user's already-authorized
// local scopes; the Pod still checks that at least one is active.
type RequestedScope = { kind: "pod" } | z.infer<typeof grantScopeSchema>;
const shortLivedAssertionClaims = {
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  jti: z.string().min(1).max(512),
};
const identityLinkClaimsSchema = z.object({
  ...shortLivedAssertionClaims,
  iss: z.string().url(),
  sub: z.string().min(1).max(512),
  email: z.string().email(),
  type: z.literal("federated_assertion"),
  purpose: z.literal("identity-link"),
  intentId: z.string().min(1).max(512),
  nonce: z.string().min(16).max(1024),
  /** Optional registered application client id (authorized party). */
  azp: z.string().min(3).max(128).optional(),
  /**
   * The browser origin the issuer admitted for `azp` (CP `authorizedOrigin`).
   * Only the "invite is the consent" rule reads it: an approval nobody
   * reviewed may never add an origin the issuer did not vouch for.
   */
  origin: z.string().url().max(2_048).optional(),
});
const receiptClaimsSchema = z.object({
  ...shortLivedAssertionClaims,
  iss: z.string().url(),
  sub: z.string().min(1).max(512),
  type: z.literal("federated_assertion"),
  purpose: z.literal("identity-link-receipt"),
  intentId: z.string().min(1).max(512),
  nonce: z.string().min(16).max(1024),
  /** Optional registered app client carried from the direct-proof intent. */
  azp: z.string().min(3).max(128).optional(),
});
const applicationConnectionProposalSchema = z.object({
  issuerUrl: z.string().url().max(2_048),
  azp: z.string().min(3).max(128),
  displayName: z.string().trim().min(1).max(160),
  publisherUrl: z.string().url().max(2_048).optional(),
  origin: z.string().url().max(2_048),
  callbackUrl: z.string().url().max(4_096),
  requestedScopes: z
    .array(z.enum(["auth:exchange-user", "identity:link-user"]))
    .min(1)
    .max(2)
    .default(["auth:exchange-user", "identity:link-user"]),
});
const applicationConnectionStartSchema =
  applicationConnectionProposalSchema.extend({
    requestId: z.string().uuid(),
    /**
     * Generic issuer-qualified subject commitment. It is checked against the
     * later signed assertion before the Pod links any local identity.
     */
    issuerSubject: z.string().trim().min(1).max(512),
    continuationHash: z.string().regex(/^[a-f0-9]{64}$/i),
    redemptionHash: z.string().regex(/^[a-f0-9]{64}$/i),
    /**
     * The issuer's signed identity-link assertion for `issuerSubject`, so the
     * reviewer can be told which account will receive access. A HINT: it is
     * verified only against an issuer this Pod already approved, never
     * consumed here, and an absent or unverifiable one leaves the request
     * "Not verified" rather than refusing it. Completion re-checks the
     * subject with a fresh assertion regardless.
     */
    assertion: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().max(MAX_ASSERTION_LENGTH).optional()
    ),
    // This short-lived browser proof is used only to pass the Pod-owned
    // native-login boundary. It is never persisted and is sent in the
    // Location fragment, which browsers do not include in requests.
    redemptionSecret: z.string().regex(/^[A-Za-z0-9_-]{32,512}$/),
    // HTML form submissions encode compound fields as strings. Keep the
    // wire-format concern here rather than teaching the generic service about
    // a browser transport.
    requestedScopes: z.preprocess(
      (value) => {
        if (typeof value !== "string") return value;
        try {
          return JSON.parse(value);
        } catch {
          return value;
        }
      },
      z
        .array(z.enum(["auth:exchange-user", "identity:link-user"]))
        .min(1)
        .max(2)
    ),
  });
const grantClaimsSchema = z.object({
  ...shortLivedAssertionClaims,
  iss: z.string().url(),
  sub: z.string().min(1).max(512),
  email: z.string().email(),
  name: z.string().max(500).optional(),
  type: z.literal("federated_assertion"),
  purpose: z.literal("access-grant"),
  commandId: z.string().min(1).max(512),
  scope: grantScopeSchema,
  role: z.enum(["admin", "editor", "viewer"]),
});
const bootstrapClaimsSchema = z.object({
  ...shortLivedAssertionClaims,
  iss: z.string().url(),
  sub: z.string().min(1).max(512),
  email: z.string().email(),
  name: z.string().max(500).optional(),
  type: z.literal("federated_assertion"),
  purpose: z.literal("initial-owner-bootstrap"),
  commandId: z.string().min(1).max(512),
  /**
   * The owner's recovery choice the pod starts with (contract b64cc9f4, Pod
   * item 3), written only when no Cloud trust is stored. Optional: an
   * issuer that predates it sends none and the pod keeps its default.
   */
  cloudTrust: z.enum(["sign_in", "sign_in_recovery"]).optional(),
});

/**
 * A lab's confirming admin, bound at install time next to the owner (A4). The
 * install secret authorizes it like the owner; the CP then reads the admin's
 * access through the identity-link receipt this command writes (`receiptId`,
 * chosen by the issuer: no browser carries a pod-minted id back).
 */
const initialAdminClaimsSchema = z.object({
  ...shortLivedAssertionClaims,
  iss: z.string().url(),
  sub: z.string().min(1).max(512),
  email: z.string().email(),
  name: z.string().max(500).optional(),
  type: z.literal("federated_assertion"),
  purpose: z.literal("initial-admin-bootstrap"),
  commandId: z.string().min(1).max(512),
  intentId: z.string().min(1).max(512),
  nonce: z.string().min(16).max(1024),
  receiptId: z.string().uuid(),
});
/** Long enough for the CP's post-registration read; the receipt is single-use. */
const INSTALL_TIME_RECEIPT_TTL_MS = 30 * 60_000;

type Assertion = Record<string, unknown> & { iss?: unknown };

const applicationConnectionService =
  new FederatedApplicationConnectionService();

/**
 * Trusted issuer URLs are persistent Pod-local identity keys. The JWT claim
 * must already have the exact canonical spelling used by the registry.
 */
function canonicalIssuerUrl(value: string): string | null {
  const normalized = normalizeIssuerUrl(value);
  return normalized === value ? normalized : null;
}

/**
 * The fixed Kratos OIDC provider id for CP (Synap Cloud) federation — see
 * `kratos/oidc.cp.jsonnet`. "Continue with Synap Cloud" submits
 * `provider: "cp"`, so an attached credential must carry exactly this id to be
 * matched by Kratos on the callback.
 */
const CP_OIDC_PROVIDER = "cp";

/**
 * This pod's configured CP OIDC federation issuer (pushed by the CP into
 * `pod_settings.federationOidcClient`). Null when the pod has no federation set
 * up — attaching a `cp` credential would then be meaningless.
 */
async function getFederationOidcIssuer(): Promise<string | null> {
  try {
    return await readFederationOidcIssuer();
  } catch {
    return null;
  }
}

/**
 * The same read, but a DB failure THROWS instead of reading as "not
 * configured". Callers that report state to a client (discovery) must tell a
 * failed read apart from an absent setting.
 */
export async function readFederationOidcIssuer(): Promise<string | null> {
  const db = await getDb();
  const [row] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return row?.settings?.federationOidcClient?.issuer ?? null;
}

/**
 * Attach the `cp` OIDC credential to a just-provisioned Kratos identity so a
 * later "Continue with Synap Cloud" login completes SILENTLY.
 *
 * WHY: the pod records federated links in its own DB, but Kratos only skips its
 * account-linking step — which returns a UI flow a native SPA can't complete —
 * when the identity actually carries the matching `oidc` credential. This is
 * the missing wire between the pod's link ledger and Kratos.
 *
 * Gated: only when this pod has CP OIDC federation configured AND the granting
 * issuer IS that federation issuer, so a different trusted issuer can never
 * mislabel a `cp` credential. Best-effort — never throws; a failure here must
 * not fail the grant/bootstrap that triggered it.
 */
async function attachCpOidcCredentialBestEffort(input: {
  issuerUrl: string;
  issuerSubject: string;
  kratosIdentityId: string;
}): Promise<void> {
  try {
    const fedIssuer = await getFederationOidcIssuer();
    if (!fedIssuer) return;
    if (normalizeIssuerUrl(fedIssuer) !== normalizeIssuerUrl(input.issuerUrl)) {
      return;
    }
    const result = await attachOidcCredentialToIdentity({
      kratosIdentityId: input.kratosIdentityId,
      provider: CP_OIDC_PROVIDER,
      subject: input.issuerSubject,
    });
    if (!result.ok) {
      logger.warn(
        { reason: result.reason, kratosIdentityId: input.kratosIdentityId },
        `[synap:invite] cp oidc credential attach → failed (${result.reason})`
      );
      return;
    }
    logger.info(
      { kratosIdentityId: input.kratosIdentityId },
      "[synap:invite] cp oidc credential attach → ok"
    );
  } catch (err) {
    logger.warn(
      { err, kratosIdentityId: input.kratosIdentityId },
      "[synap:invite] cp oidc credential attach → threw (best-effort)"
    );
  }
}

/**
 * One-time, idempotent boot backfill: every pre-existing federated identity
 * link created before the credential wire above gets its `cp` OIDC credential
 * attached now, so already-provisioned pods self-heal on the next deploy —
 * their owner/members sign in via Cloud silently with no manual step.
 * `attachOidcCredentialToIdentity` is idempotent, so re-runs are no-ops.
 */
export async function backfillFederationOidcCredentials(): Promise<void> {
  try {
    const fedIssuer = await getFederationOidcIssuer();
    if (!fedIssuer) return;
    const normalized = normalizeIssuerUrl(fedIssuer);
    if (!normalized) return;
    const issuer = await new TrustedIssuerService().getByUrl(normalized);
    if (!issuer) return;
    const db = await getDb();
    const links = await db
      .select({
        userId: federatedIdentityLinks.userId,
        issuerSubject: federatedIdentityLinks.issuerSubject,
      })
      .from(federatedIdentityLinks)
      .where(eq(federatedIdentityLinks.issuerId, issuer.id));
    let linked = 0;
    let failed = 0;
    for (const link of links) {
      const result = await attachOidcCredentialToIdentity({
        kratosIdentityId: link.userId,
        provider: CP_OIDC_PROVIDER,
        subject: link.issuerSubject,
      });
      if (result.ok) linked += 1;
      else {
        failed += 1;
        // Name the reason: a bare `failed: 1` hid a broken owner sign-in for days.
        logger.warn(
          { reason: result.reason, kratosIdentityId: link.userId },
          "CP OIDC credential backfill failed for one identity — Continue with Synap Cloud will fall into Kratos account linking for this user"
        );
      }
    }
    if (links.length > 0) {
      logger.info(
        { total: links.length, linked, failed },
        "Backfilled CP OIDC credentials onto existing federated identities"
      );
    }
  } catch (err) {
    logger.warn({ err }, "CP OIDC credential backfill failed (best-effort)");
  }
}

/**
 * Public sign-in discovery — the stable contract clients (pod-admin, Electron,
 * Relay) read BEFORE sign-in to decide whether to offer "Continue with Synap
 * Cloud" (the Kratos OIDC provider `cp`).
 *
 *   GET /api/federation/discovery   (no auth)
 *   200 { cloudSignIn: { available, provider: "cp", issuerUrl, reason? } }
 *   503 { error: "discovery_unavailable" }   — the read FAILED (never `available:false`)
 *
 * `available` = the pod has a CP-pushed `federationOidcClient.issuer` AND that
 * issuer is an `approved` row in `trusted_issuers` AND the owner has not turned
 * Synap Cloud sign-in off (Cloud trust `off`, ADDENDUM 2026-10-23: every Cloud
 * button hides, the invite page's included; the Kratos hooks refuse it anyway).
 * `reason` is present only when unavailable: `not_configured` (no usable
 * issuer setting), `issuer_not_approved` (setting present, issuer not
 * approved), `turned_off` (the owner's switch) or `sign_in_unavailable` (the
 * settings above are all fine but this pod's Kratos does not run the Cloud
 * method, so every submit would 404: asked of Kratos itself,
 * `kratos-cloud-method.ts`). Nothing else is
 * exposed — no client id, no secret, no user data. The issuer URL is the public
 * OIDC issuer the browser is redirected to anyway.
 */
export type CloudSignInDiscovery = {
  cloudSignIn: {
    available: boolean;
    provider: typeof CP_OIDC_PROVIDER;
    issuerUrl: string | null;
    reason?:
      | "not_configured"
      | "issuer_not_approved"
      | "turned_off"
      | "sign_in_unavailable";
  };
};

federationRouter.get("/discovery", async (c) => {
  // Config can change on the next deploy/push; never let a browser cache a
  // stale "unavailable".
  c.header("Cache-Control", "no-store");
  try {
    const rawIssuer = await readFederationOidcIssuer();
    const issuerUrl = rawIssuer ? normalizeIssuerUrl(rawIssuer) : null;
    if (!issuerUrl) {
      return c.json({
        cloudSignIn: {
          available: false,
          provider: CP_OIDC_PROVIDER,
          issuerUrl: null,
          reason: "not_configured",
        },
      } satisfies CloudSignInDiscovery);
    }
    const issuer = await new TrustedIssuerService().getByUrl(issuerUrl);
    if (issuer?.status !== "approved") {
      return c.json({
        cloudSignIn: {
          available: false,
          provider: CP_OIDC_PROVIDER,
          issuerUrl,
          reason: "issuer_not_approved",
        },
      } satisfies CloudSignInDiscovery);
    }
    if ((await readCloudTrust()) === "off") {
      return c.json({
        cloudSignIn: {
          available: false,
          provider: CP_OIDC_PROVIDER,
          issuerUrl,
          reason: "turned_off",
        },
      } satisfies CloudSignInDiscovery);
    }
    // The settings say yes; Kratos has the last word. `unknown` (Kratos did
    // not answer) keeps the settings' answer: only a Kratos that says it does
    // not offer the provider turns the door off.
    if ((await probeKratosCloudMethod()) === "off") {
      return c.json({
        cloudSignIn: {
          available: false,
          provider: CP_OIDC_PROVIDER,
          issuerUrl,
          reason: "sign_in_unavailable",
        },
      } satisfies CloudSignInDiscovery);
    }
    return c.json({
      cloudSignIn: { available: true, provider: CP_OIDC_PROVIDER, issuerUrl },
    } satisfies CloudSignInDiscovery);
  } catch (err) {
    logger.error({ err }, "Sign-in discovery read failed");
    return c.json(
      {
        error: "discovery_unavailable",
        message: "Could not read this pod's sign-in configuration. Retry.",
      },
      503
    );
  }
});

/**
 * App federation uses a query value so an exact origin/client pairing can be
 * checked during CORS preflight. It is not trusted by itself: below we require
 * it to equal the verified issuer assertion's signed `azp` claim.
 */
function requestedApplicationClientId(c: Context): string | null {
  const value = c.req.query("application_id");
  return value ? normalizeApplicationClientId(value) : null;
}

function requestedApplicationIssuerUrl(c: Context): string | null {
  const value = c.req.query("issuer_url");
  return value ? canonicalIssuerUrl(value) : null;
}

function isApplicationFederationAttempt(
  c: Context,
  azp: string | undefined
): boolean {
  return Boolean(
    azp || c.req.query("application_id") || c.req.query("issuer_url")
  );
}

function requestOriginMatchesConnection(
  c: Context,
  allowedOrigins: string[]
): boolean {
  const origin = c.req.header("origin");
  // Native clients and server-to-server callers do not have browser CORS. The
  // JWT/issuer checks remain their authentication boundary. Browser callers
  // must match the exact URL approved for this issuer/client connection.
  return !origin || allowedOrigins.includes(origin);
}

/**
 * Application-plane check (orthogonal to trusted-issuer crypto).
 *
 * Trusted issuer verification already ran on the JWT. This function only
 * answers: “for this signed app client (`azp`), has the owner approved the
 * calling browser Origin (and the capability)?” It does NOT re-bind the
 * connection to a particular issuer — issuer trust is plane 1; origin
 * allowlist is plane 2.
 *
 * Legacy issuer-only assertions (no azp / application query) skip this and
 * use issuer-wide capabilities instead.
 */
async function requireRegisteredApplicationConnection(input: {
  c: Context;
  issuerId: string;
  issuerUrl: string;
  azp: string | undefined;
  capability:
    | typeof TRUSTED_ISSUER_CAPABILITIES.USER_EXCHANGE
    | typeof TRUSTED_ISSUER_CAPABILITIES.IDENTITY_LINK;
  purpose: "sign-in" | "identity-link";
  /**
   * Browser bootstrap binds the URL query to the signed `azp`. Server-to-Pod
   * receipts may skip browser Origin binding (requireBrowserBinding: false).
   */
  requireBrowserBinding?: boolean;
}): Promise<Response | null> {
  const requestedClientId = requestedApplicationClientId(input.c);
  const requestedIssuerUrl = requestedApplicationIssuerUrl(input.c);
  const isApplicationAttempt = isApplicationFederationAttempt(
    input.c,
    input.azp
  );
  if (!isApplicationAttempt) return null;

  if (!input.azp) {
    return input.c.json(
      {
        error: "This application is missing a signed registered identifier",
        code: "APPLICATION_IDENTIFIER_REQUIRED",
      },
      403
    );
  }
  const clientId = normalizeApplicationClientId(input.azp);
  if (!clientId) {
    return input.c.json(
      { error: "Invalid federated application identifier" },
      401
    );
  }
  if (
    input.requireBrowserBinding !== false &&
    (requestedClientId !== clientId || requestedIssuerUrl !== input.issuerUrl)
  ) {
    return input.c.json(
      {
        error: `This application identifier does not match the signed ${input.purpose} assertion`,
        code: "APPLICATION_IDENTIFIER_REQUIRED",
      },
      403
    );
  }

  const db = await getDb();
  // Lookup by client + origin only — not issuerId. The same app client may
  // have been registered while bootstrapping CP as issuer; transport admission
  // must not fail if JWT issuer trust is already satisfied independently.
  const originHeader = input.c.req.header("origin");
  const originNormalized = originHeader
    ? normalizeApplicationOrigin(originHeader)
    : null;

  // Server-to-server (no Origin): admit if any approved connection for this
  // client has the capability. Browser callers must match an approved origin.
  const connection = originNormalized
    ? await db.query.federatedApplicationConnections.findFirst({
        where: and(
          eq(federatedApplicationConnections.clientId, clientId),
          eq(federatedApplicationConnections.status, "approved"),
          arrayContains(federatedApplicationConnections.allowedOrigins, [
            originNormalized,
          ])
        ),
        columns: { allowedOrigins: true, allowedScopes: true },
      })
    : await db.query.federatedApplicationConnections.findFirst({
        where: and(
          eq(federatedApplicationConnections.clientId, clientId),
          eq(federatedApplicationConnections.status, "approved")
        ),
        columns: { allowedOrigins: true, allowedScopes: true },
      });

  if (
    !connection ||
    !connection.allowedScopes.includes(input.capability) ||
    (input.requireBrowserBinding !== false &&
      originNormalized &&
      !requestOriginMatchesConnection(input.c, connection.allowedOrigins))
  ) {
    return input.c.json(
      {
        error:
          "This Pod has not approved this browser origin for this application",
        code: "BROWSER_ORIGIN_NOT_APPROVED",
        azp: clientId,
        origin: originNormalized,
        remediation: "approve_browser_origin",
      },
      403
    );
  }
  return null;
}

function podAdminConnectionReviewTarget(
  requestId: string,
  redemptionSecret: string
):
  | { ok: true; url: string }
  | {
      ok: false;
      code: "POD_ADMIN_URL_REQUIRED" | "POD_ADMIN_URL_INVALID";
    } {
  const result = configuredPodAdminBase();
  if (!result.ok) return result;
  const base = result.base;

  // Pod Admin's native-login route redeems the generic request against the
  // locally authenticated Pod user before it exposes the review surface.
  base.pathname = "/connection-requests/new";
  base.search = "";
  base.searchParams.set("requestId", requestId);
  // A fragment is never sent to Pod Admin, its proxy, or application logs.
  // The client immediately scrubs it after reading the one-time proof.
  base.hash = new URLSearchParams({ redeem: redemptionSecret }).toString();
  return { ok: true, url: base.toString() };
}

function podAdminConnectionFailureTarget(code: string): string | null {
  const result = configuredPodAdminBase();
  if (!result.ok) return null;
  result.base.pathname = "/connection-requests/error";
  result.base.search = "";
  result.base.searchParams.set("code", code);
  return result.base.toString();
}

function applicationConnectionStartFailure(
  c: Context,
  status: 400 | 415 | 503,
  code: string,
  error: string
): Response {
  // Explicit API callers retain a JSON contract. A browser form submit must
  // never strand an owner on raw API JSON; use the configured Pod Admin error
  // surface whenever it is safe to do so.
  if (c.req.header("accept")?.includes("application/json")) {
    return c.json(
      {
        error,
        code,
        remediation:
          code === "POD_ADMIN_URL_REQUIRED" || code === "POD_ADMIN_URL_INVALID"
            ? "configure_pod_admin_url"
            : "review_pod_connection_setup",
      },
      status
    );
  }
  const target = podAdminConnectionFailureTarget(code);
  if (target) return c.redirect(target, 303);
  return c.html(
    "<!doctype html><title>Pod connection needs configuration</title><main><h1>Pod connection needs configuration</h1><p>This Pod cannot open its secure Pod Console yet.</p><p>A Pod owner needs to configure this Pod's Pod Console URL before secure application access can be set up.</p></main>",
    status
  );
}

function normalizeApplicationConnectionProposal(input: {
  issuerUrl: string;
  azp: string;
  displayName: string;
  publisherUrl?: string;
  origin: string;
  callbackUrl: string;
  requestedScopes: string[];
}) {
  const issuerUrl = canonicalIssuerUrl(input.issuerUrl);
  const clientId = normalizeApplicationClientId(input.azp);
  const origin = normalizeApplicationOrigin(input.origin);
  const callbackUrl = origin
    ? normalizeApplicationCallbackUrl(input.callbackUrl, origin)
    : null;
  const publisherUrl = normalizePublisherUrl(input.publisherUrl);
  const requestedScopes = normalizeApplicationConnectionScopes(
    input.requestedScopes
  );
  if (
    !issuerUrl ||
    !clientId ||
    !origin ||
    !callbackUrl ||
    !requestedScopes ||
    (input.publisherUrl && !publisherUrl)
  ) {
    return null;
  }
  return {
    issuerUrl,
    clientId,
    displayName: input.displayName.trim(),
    publisherUrl,
    requestedOrigin: origin,
    requestedCallbackUrl: callbackUrl,
    requestedScopes,
  };
}

async function startApplicationConnectionRequest(input: {
  requestId: string;
  issuerUrl: string;
  issuerSubject: string;
  azp: string;
  displayName: string;
  publisherUrl?: string;
  origin: string;
  callbackUrl: string;
  requestedScopes: string[];
  continuationHash: string;
  redemptionHash: string;
  requesterAccount?: VerifiedRequesterAccount;
}) {
  const proposal = normalizeApplicationConnectionProposal(input);
  if (!proposal) return null;
  return applicationConnectionService.createAwaitingLocalAuth({
    ...proposal,
    requestId: input.requestId,
    issuerSubject: input.issuerSubject.trim(),
    continuationHash: input.continuationHash.toLowerCase(),
    redemptionHash: input.redemptionHash.toLowerCase(),
    expiresAt: new Date(Date.now() + 30 * 60 * 1_000),
    requestMetadata: {
      requestedVia: "browser-pod-admin-handoff",
      ...(input.requesterAccount
        ? { requesterAccount: input.requesterAccount }
        : {}),
    },
  });
}

type RequesterAccountHint =
  | { kind: "none" }
  | { kind: "verified"; account: VerifiedRequesterAccount }
  | { kind: "mismatch" };

/**
 * Verify the start form's account hint (see `assertion` on the start schema).
 *
 *  - The issuer is looked up by the URL the form names, and only an issuer
 *    this Pod has ALREADY approved is ever contacted: a browser-named,
 *    unapproved issuer must never make the Pod fetch its JWKS.
 *  - Signature, issuer, audience (this Pod) and expiry are checked by
 *    `verifyIssuerJwt`; the JTI is NOT consumed, because the same assertion
 *    may complete the request later and that is where it is spent.
 *  - Anything unverifiable is `none`: the request starts, "Not verified".
 *  - A VALID signature for another subject or another app is `mismatch`:
 *    the app committed to one account and the issuer vouched for another,
 *    so the start is refused.
 */
async function verifyRequesterAccountHint(input: {
  assertion?: string;
  issuerUrl: string;
  issuerSubject: string;
  azp: string;
}): Promise<RequesterAccountHint> {
  const none = { kind: "none" } as const;
  if (!input.assertion) return none;
  const issuerUrl = canonicalIssuerUrl(input.issuerUrl);
  const decoded = decodeShortLivedAssertion(input.assertion);
  if (
    !issuerUrl ||
    !decoded ||
    typeof decoded.iss !== "string" ||
    canonicalIssuerUrl(decoded.iss) !== issuerUrl
  ) {
    return none;
  }
  const issuer = await new TrustedIssuerService().getByUrl(issuerUrl);
  if (!issuer || issuer.status !== "approved") return none;
  const audience = podAudience();
  if (!audience) return none;

  let payload: Assertion | null;
  try {
    payload = await verifyIssuerJwt<Assertion>(
      input.assertion,
      issuer.issuerUrl,
      audience,
      { consumeJti: false }
    );
  } catch {
    return none;
  }
  const claims = identityLinkClaimsSchema.safeParse(payload);
  if (!claims.success) return none;
  if (
    claims.data.sub !== input.issuerSubject.trim() ||
    claims.data.azp !== normalizeApplicationClientId(input.azp)
  ) {
    return { kind: "mismatch" };
  }
  const vouchedOrigin = claims.data.origin
    ? normalizeApplicationOrigin(claims.data.origin)
    : null;
  return {
    kind: "verified",
    account: {
      verifiedEmail: claims.data.email.trim().toLowerCase(),
      verifiedAt: new Date().toISOString(),
      issuerUrl: issuer.issuerUrl,
      ...(vouchedOrigin ? { vouchedOrigin } : {}),
    },
  };
}

/**
 * Keep issuer assertions short-lived before the shared verifier admits their
 * JTI to its replay cache. Signature verification below still makes these
 * decoded claims authoritative; this early shape check only prevents a
 * non-expiring or oversized assertion from consuming replay-cache capacity.
 */
export function decodeShortLivedAssertion(token: string): Assertion | null {
  if (token.length === 0 || token.length > MAX_ASSERTION_LENGTH) return null;

  try {
    const decoded = jwt.decode(token);
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
      return null;
    }
    const claims = decoded as Record<string, unknown>;
    const iat = claims.iat;
    const exp = claims.exp;
    const jti = claims.jti;
    if (
      typeof iat !== "number" ||
      typeof exp !== "number" ||
      !Number.isSafeInteger(iat) ||
      !Number.isSafeInteger(exp) ||
      typeof jti !== "string" ||
      jti.length === 0 ||
      jti.length > 512
    ) {
      return null;
    }
    if (exp <= iat || exp - iat > MAX_FEDERATED_ASSERTION_LIFETIME_SECONDS) {
      return null;
    }
    return claims as Assertion;
  } catch {
    return null;
  }
}

function hasIssuerCapability(
  issuer: { status: string; allowedScopes: string[] } | null,
  capability: string
): boolean {
  return Boolean(
    issuer &&
    issuer.status === "approved" &&
    issuer.allowedScopes.includes(capability)
  );
}

/**
 * Make each issuer assertion durable-single-use before the route performs a
 * Pod mutation or mints a session. Federation routes deliberately defer JTI
 * consumption to this receipt so a transient database failure does not poison
 * a valid retry; the receipt closes restart and multi-process replay windows.
 */
async function consumeFederatedAssertion(
  c: Context,
  issuerId: string,
  claims: { jti: string; exp: number },
  replayContext?: string
): Promise<Response | null> {
  try {
    const result = await consumeFederatedAssertionReceipt({
      issuerId,
      jti: claims.jti,
      expiresAt: new Date(claims.exp * 1_000),
      ...(replayContext ? { replayContext } : {}),
    });
    if (result === "consumed" || result === "recovered") return null;
    if (result === "expired") {
      return c.json(
        { error: "Federated assertion has expired", code: "ASSERTION_EXPIRED" },
        401
      );
    }
    return c.json(
      {
        error: "Federated assertion has already been used",
        code: "ASSERTION_REPLAYED",
      },
      409
    );
  } catch (error) {
    // Almost always a schema/DB fault on the receipts table (e.g. a pod that
    // missed the migration adding `replay_context`). Without a code this
    // surfaces to the user as an unexplained "exchange failed" on EVERY
    // sign-in, while the pod otherwise looks healthy.
    logger.error(
      { error, issuerId },
      "Could not record federated assertion replay receipt"
    );
    return c.json(
      {
        error: "Federated assertion replay protection is unavailable",
        code: "REPLAY_PROTECTION_UNAVAILABLE",
      },
      503
    );
  }
}

function hasValidBootstrapToken(providedToken: string | undefined): boolean {
  const expectedToken = process.env.PROVISIONING_TOKEN;
  if (!expectedToken || !providedToken) return false;

  // Hashing produces fixed-size values for the constant-time comparison, so
  // the boundary does not reveal token length or the first differing byte.
  const expectedHash = createHash("sha256").update(expectedToken).digest();
  const providedHash = createHash("sha256").update(providedToken).digest();
  return timingSafeEqual(expectedHash, providedHash);
}

type ResolveKratosIdentityResult =
  | { status: "resolved"; identityId: string; created: boolean }
  | { status: "unavailable" | "failed" };

/** Resolve or create a local Kratos identity for a generic issuer projection. */
async function resolveOrCreateKratosIdentity(input: {
  email: string;
  name?: string;
  createdVia: string;
}): Promise<ResolveKratosIdentityResult> {
  const kratosAdminUrl =
    process.env.KRATOS_ADMIN_URL || "http://localhost:4434";
  const existing = await fetch(
    `${kratosAdminUrl}/admin/identities?credentials_identifier=${encodeURIComponent(input.email)}`,
    { signal: AbortSignal.timeout(8_000) }
  ).catch(() => null);
  if (!existing?.ok) return { status: "unavailable" };

  // An answer we cannot read is a failed lookup, never "no identity": read as
  // an empty list, it would create a second identity for an email Kratos may
  // already hold.
  let identities: unknown;
  try {
    identities = await existing.json();
  } catch {
    return { status: "failed" };
  }
  if (!Array.isArray(identities)) return { status: "failed" };
  const existingIdentityId = (identities as Array<{ id?: unknown }>).find(
    (identity): identity is { id: string } => typeof identity.id === "string"
  )?.id;
  if (existingIdentityId) {
    return {
      status: "resolved",
      identityId: existingIdentityId,
      created: false,
    };
  }

  const created = await fetch(`${kratosAdminUrl}/admin/identities`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      schema_id: "default",
      traits: {
        email: input.email,
        ...(input.name ? { name: input.name } : {}),
      },
      credentials: {
        password: {
          config: { password: randomBytes(32).toString("base64url") },
        },
      },
      metadata_public: { createdVia: input.createdVia },
      verifiable_addresses: [
        {
          value: input.email,
          verified: true,
          via: "email",
          status: "completed",
        },
      ],
    }),
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!created?.ok) return { status: "failed" };
  const identity = (await created.json().catch(() => null)) as {
    id?: unknown;
  } | null;
  if (typeof identity?.id !== "string") return { status: "failed" };
  // Nobody knows the random password above: fingerprint it now so the pod
  // never counts it as a way in until a person sets one (contract b64cc9f4,
  // Pod item 2, `passwordNeverSet` in @synap/auth). Best-effort: without the
  // fingerprint the identity falls back to the rule's timestamp layer.
  try {
    const recorded = await recordBootstrapPasswordFingerprint(identity.id);
    if (!recorded.ok) {
      logger.warn(
        { kratosIdentityId: identity.id, reason: recorded.reason },
        "Could not record the bootstrap password fingerprint"
      );
    }
  } catch (err) {
    logger.warn(
      { err, kratosIdentityId: identity.id },
      "Could not record the bootstrap password fingerprint"
    );
  }
  return { status: "resolved", identityId: identity.id, created: true };
}

/**
 * Fast-fail before creating a pending issuer record. The transactionally
 * locked guard in `seedAdminUser` remains the source of truth for races.
 */
export async function hasDifferentHumanPodOwner(
  issuerId: string | undefined,
  issuerSubject: string
): Promise<boolean> {
  const db = await getDb();
  const ownerRows = await db
    .select({
      userId: workspaceMembers.userId,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(eq(workspaces.systemSlug, "pod-admin"), eq(users.userType, "human"))
    );
  const ownerIds = new Set(
    ownerRows
      .filter((owner) => owner.role === "owner" || owner.role === "admin")
      .map((owner) => owner.userId)
  );
  if (ownerIds.size === 0) return false;
  if (!issuerId) return true;

  const matchingLink = await db.query.federatedIdentityLinks.findFirst({
    where: and(
      eq(federatedIdentityLinks.issuerId, issuerId),
      eq(federatedIdentityLinks.issuerSubject, issuerSubject)
    ),
    columns: { userId: true },
  });
  return (
    !matchingLink ||
    [...ownerIds].some((ownerId) => ownerId !== matchingLink.userId)
  );
}

function canUseScope(
  access: PodUserAccess,
  scope: RequestedScope | undefined
): boolean {
  if (!scope || scope.kind === "pod") return hasActivePodAccess(access);
  return scope.kind === "workspace"
    ? access.workspaceScopes.some((entry) => entry.workspaceId === scope.id)
    : access.projectScopes.some((entry) => entry.projectId === scope.id);
}

/** Best-effort compensation when a newly-created auth identity cannot be granted Pod access. */
export async function deleteKratosIdentity(
  kratosAdminUrl: string,
  identityId: string
): Promise<boolean> {
  const response = await fetch(
    `${kratosAdminUrl}/admin/identities/${encodeURIComponent(identityId)}`,
    {
      method: "DELETE",
      signal: AbortSignal.timeout(8_000),
    }
  ).catch(() => null);
  if (response?.ok || response?.status === 404) return true;

  logger.error(
    { identityId, kratosStatus: response?.status },
    "Federated grant compensation could not delete a newly-created Pod identity"
  );
  return false;
}

/**
 * Connection request CORS is deliberately endpoint-local and credentialless.
 * It is separate from global first-party CORS: an approved self-hosted app
 * needs to finish its own opaque continuation, but must never receive cookies
 * or a blanket Pod API allowlist.
 */
function setCredentiallessApplicationConnectionCors(
  c: Context,
  allowedOrigin: string | null
): boolean {
  const origin = c.req.header("origin");
  // This endpoint never relies on ambient cookies, even when a first-party
  // global CORS policy happened to add credentialed headers earlier.
  c.res.headers.delete("Access-Control-Allow-Credentials");
  if (!origin || !allowedOrigin || origin !== allowedOrigin) {
    c.res.headers.delete("Access-Control-Allow-Origin");
    return false;
  }
  c.header("Access-Control-Allow-Origin", origin);
  c.header("Access-Control-Allow-Methods", "POST, OPTIONS");
  c.header("Access-Control-Allow-Headers", "Content-Type");
  c.header("Access-Control-Max-Age", "600");
  c.header("Vary", "Origin");
  // Do not set Allow-Credentials. A continuation is authorized solely by its
  // two opaque values, never by an ambient Pod cookie.
  return true;
}

function isApplicationConnectionJsonRequest(c: Context): boolean {
  return (
    c.req
      .header("content-type")
      ?.toLowerCase()
      .startsWith("application/json") ?? false
  );
}

async function setStoredApplicationConnectionCors(
  c: Context
): Promise<boolean> {
  const requestId = z.string().uuid().safeParse(c.req.param("requestId"));
  if (!requestId.success) return false;
  const request = await applicationConnectionService.getRequest(requestId.data);
  return setCredentiallessApplicationConnectionCors(
    c,
    request?.requestedOrigin ?? null
  );
}

/**
 * Browser app → Pod Admin: start a top-level, credentialless handoff.
 *
 * This intentionally accepts an HTML form rather than a cross-origin fetch:
 * the browser follows the Pod-owned redirect to its configured Admin surface,
 * where local Kratos authentication happens. The request is created only as
 * `awaiting_local_auth`; redemption is what binds it to a Pod-local user.
 */
federationRouter.post("/application-connections/requests/start", async (c) => {
  const origin = c.req.header("origin");
  const normalizedOrigin = origin ? normalizeApplicationOrigin(origin) : null;
  if (!origin || normalizedOrigin !== origin) {
    return applicationConnectionStartFailure(
      c,
      400,
      "INVALID_APPLICATION_ORIGIN",
      "A canonical application Origin header is required"
    );
  }
  const contentType = c.req.header("content-type") ?? "";
  if (!contentType.startsWith("application/x-www-form-urlencoded")) {
    return applicationConnectionStartFailure(
      c,
      415,
      "INVALID_APPLICATION_HANDOFF",
      "Application setup must use a top-level form submission"
    );
  }
  const parsed = applicationConnectionStartSchema.safeParse(
    await c.req.parseBody().catch(() => null)
  );
  if (!parsed.success || parsed.data.origin !== origin) {
    return applicationConnectionStartFailure(
      c,
      400,
      "INVALID_APPLICATION_HANDOFF",
      "A canonical issuer, registered application, exact origin, callback, and continuation hash are required"
    );
  }
  if (
    hashOpaqueApplicationConnectionValue(parsed.data.redemptionSecret) !==
    parsed.data.redemptionHash.toLowerCase()
  ) {
    return applicationConnectionStartFailure(
      c,
      400,
      "INVALID_APPLICATION_HANDOFF",
      "Invalid application connection proof"
    );
  }
  const reviewTarget = podAdminConnectionReviewTarget(
    parsed.data.requestId,
    parsed.data.redemptionSecret
  );
  if (!reviewTarget.ok) {
    return applicationConnectionStartFailure(
      c,
      503,
      reviewTarget.code,
      "This Pod needs a secure Pod Console URL before application access can be set up"
    );
  }
  try {
    const accountHint = await verifyRequesterAccountHint(parsed.data);
    if (accountHint.kind === "mismatch") {
      logger.warn(
        { requestId: parsed.data.requestId, azp: parsed.data.azp },
        "Application connection start refused: the signed account differs from the committed subject or app"
      );
      return applicationConnectionStartFailure(
        c,
        400,
        "INVALID_APPLICATION_HANDOFF",
        "The signed account does not match this connection request"
      );
    }
    const request = await startApplicationConnectionRequest({
      ...parsed.data,
      ...(accountHint.kind === "verified"
        ? { requesterAccount: accountHint.account }
        : {}),
    });
    if (!request) {
      return applicationConnectionStartFailure(
        c,
        400,
        "INVALID_APPLICATION_HANDOFF",
        "Application origin and callback must be exact HTTPS URLs"
      );
    }
    return c.redirect(reviewTarget.url, 303);
  } catch (error) {
    logger.error({ error }, "Could not start Pod Admin connection handoff");
    return applicationConnectionStartFailure(
      c,
      503,
      "POD_CONNECTION_START_FAILED",
      "Could not start Pod Console setup"
    );
  }
});

federationRouter.options(
  "/application-connections/requests/:requestId/:operation",
  async (c) => {
    const operation = c.req.param("operation");
    if (operation !== "status" && operation !== "complete") {
      return c.json({ error: "Not found" }, 404);
    }
    await setStoredApplicationConnectionCors(c);
    return c.body(null, 204);
  }
);

/**
 * The requesting application may poll this capability-guarded status while an
 * owner reviews on another device. It never returns callback data or tokens.
 */
federationRouter.post(
  "/application-connections/requests/:requestId/status",
  async (c) => {
    if (
      !isApplicationConnectionJsonRequest(c) ||
      !(await setStoredApplicationConnectionCors(c))
    ) {
      return c.json(
        { error: "Invalid application connection origin or content type" },
        400
      );
    }
    const requestId = z.string().uuid().safeParse(c.req.param("requestId"));
    const body = z
      .object({ continuation: z.string().min(32).max(512) })
      .safeParse(await c.req.json().catch(() => null));
    if (!requestId.success || !body.success) {
      return c.json(
        { error: "Invalid application connection status request" },
        400
      );
    }
    const status = await applicationConnectionService.getStatusForContinuation({
      requestId: requestId.data,
      continuationHash: hashOpaqueApplicationConnectionValue(
        body.data.continuation
      ),
    });
    if (!status) {
      return c.json({ error: "Application connection request not found" }, 404);
    }
    return c.json({
      status: status.status,
      expiresAt: status.expiresAt.toISOString(),
      ...(status.completion
        ? {
            receiptId: status.completion.receiptId,
            receiptExpiresAt: status.completion.expiresAt.toISOString(),
          }
        : {}),
    });
  }
);

/**
 * Requesting application → Pod: finish an owner-approved generic identity
 * link. The app proves only its opaque continuation and a fresh issuer
 * assertion; the Pod-local user was fixed by the native Pod Admin redemption
 * step, not by the owner who reviewed this request.
 */
federationRouter.post(
  "/application-connections/requests/:requestId/complete",
  async (c) => {
    if (
      !isApplicationConnectionJsonRequest(c) ||
      !(await setStoredApplicationConnectionCors(c))
    ) {
      return c.json(
        { error: "Invalid application connection origin or content type" },
        400
      );
    }
    const requestId = z.string().uuid().safeParse(c.req.param("requestId"));
    const body = z
      .object({
        continuation: z.string().min(32).max(512),
        assertion: z.string().min(1).max(MAX_ASSERTION_LENGTH).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!requestId.success || !body.success) {
      return c.json(
        { error: "Invalid application connection completion" },
        400
      );
    }
    const continuationHash = hashOpaqueApplicationConnectionValue(
      body.data.continuation
    );
    const existing =
      await applicationConnectionService.getStatusForContinuation({
        requestId: requestId.data,
        continuationHash,
      });
    if (!existing) {
      // Do not expose whether a request id, decision, or continuation failed.
      return c.json(
        { error: "Application connection completion is invalid or expired" },
        400
      );
    }
    if (existing.completion) {
      return c.json({
        status: "completed",
        receiptId: existing.completion.receiptId,
        expiresAt: existing.completion.expiresAt.toISOString(),
      });
    }
    if (existing.status === "completing") {
      const recovered =
        await applicationConnectionService.recoverStaleCompletion({
          requestId: requestId.data,
          continuationHash,
        });
      if (!recovered) {
        return c.json(
          { error: "Application connection is completing; retry shortly" },
          409
        );
      }
    }
    if (!body.data.assertion) {
      return c.json({ error: "Identity-link assertion is required" }, 400);
    }
    const request = await applicationConnectionService.getCompletableRequest({
      requestId: requestId.data,
      continuationHash,
    });
    if (!request) {
      return c.json(
        { error: "Application connection is not approved for completion" },
        409
      );
    }
    // Service admission guarantees this value, but retain a local narrow for
    // the compiler and for defence-in-depth if a future service changes.
    const requesterUserId = request.requestedByUserId;
    if (!requesterUserId) {
      return c.json(
        { error: "Application connection cannot be completed" },
        409
      );
    }
    const audience = podAudience();
    if (!audience) return c.json({ error: "PUBLIC_URL is required" }, 500);
    const decoded = decodeShortLivedAssertion(body.data.assertion);
    const candidateIssuerUrl =
      decoded && typeof decoded.iss === "string"
        ? canonicalIssuerUrl(decoded.iss)
        : null;
    if (!candidateIssuerUrl || candidateIssuerUrl !== request.issuerUrl) {
      return c.json({ error: "Invalid issuer identity-link assertion" }, 401);
    }
    const issuer = await new TrustedIssuerService().getByUrl(
      candidateIssuerUrl
    );
    if (!issuer || issuer.status !== "approved") {
      return c.json({ error: "Issuer is not approved" }, 401);
    }

    let payload: Assertion | null;
    try {
      payload = await verifyIssuerJwt<Assertion>(
        body.data.assertion,
        issuer.issuerUrl,
        audience,
        { consumeJti: false }
      );
    } catch {
      return c.json({ error: "Invalid issuer identity-link assertion" }, 401);
    }
    const claims = identityLinkClaimsSchema.safeParse(payload);
    if (
      !claims.success ||
      canonicalIssuerUrl(claims.data.iss) !== request.issuerUrl ||
      claims.data.sub !== request.issuerSubject ||
      claims.data.azp !== request.clientId ||
      !request.requestedScopes.includes("identity:link-user")
    ) {
      return c.json({ error: "Invalid issuer identity-link assertion" }, 401);
    }
    const applicationAdmission = await requireRegisteredApplicationConnection({
      c,
      issuerId: issuer.id,
      issuerUrl: request.issuerUrl,
      azp: claims.data.azp,
      capability: TRUSTED_ISSUER_CAPABILITIES.IDENTITY_LINK,
      purpose: "identity-link",
      requireBrowserBinding: false,
    });
    if (applicationAdmission) return applicationAdmission;

    // Reserve before consuming the JTI. A concurrent caller that loses this
    // request-scoped lease has not spent its one-time issuer assertion and can
    // retry with the same fresh proof. The replay context below permits only
    // this exact request to recover a later post-consumption server failure.
    const reservation = await applicationConnectionService.reserveCompletion({
      requestId: request.id,
      continuationHash,
    });
    if (reservation?.kind === "completed") {
      return c.json({
        status: "completed",
        receiptId: reservation.completion.receiptId,
        expiresAt: reservation.completion.expiresAt.toISOString(),
      });
    }
    if (!reservation) {
      return c.json(
        { error: "Application connection is completing; retry shortly" },
        409
      );
    }

    const assertionResult = await consumeFederatedAssertion(
      c,
      issuer.id,
      claims.data,
      `application-connection:${request.id}`
    );
    if (assertionResult) {
      await applicationConnectionService
        .releaseCompletion({ requestId: request.id, continuationHash })
        .catch((releaseError) =>
          logger.error(
            { releaseError, requestId: request.id },
            "Could not release rejected application connection reservation"
          )
        );
      return assertionResult;
    }

    try {
      const reservedRequest = reservation.request;
      const requesterUserId = reservedRequest.requestedByUserId;
      if (!requesterUserId) {
        throw new Error("Application connection requester is unavailable");
      }
      // A receipt renewal proves the original committed subject again and
      // mints a fresh short-lived receipt. It intentionally does not call the
      // binding operation: `createIssuerIdentityLinkReceipt` below verifies
      // that the original issuer subject still maps to this Pod user.
      if (!reservedRequest.completedAt) {
        const binding = await bindExistingFederatedIdentity({
          issuerId: issuer.id,
          issuerSubject: claims.data.sub,
          kratosIdentityId: requesterUserId,
          linkedByUserId: requesterUserId,
        });
        if (binding.status !== "bound") {
          await applicationConnectionService.releaseCompletion({
            requestId: request.id,
            continuationHash,
          });
          return c.json(
            {
              error: "Could not link this Pod identity",
              reason: binding.reason,
            },
            409
          );
        }
      }
      const receipt = await createIssuerIdentityLinkReceipt({
        issuerId: issuer.id,
        issuerSubject: claims.data.sub,
        userId: requesterUserId,
        intentId: claims.data.intentId,
        nonce: claims.data.nonce,
        expiresAt: new Date(
          Math.min(claims.data.exp * 1_000, Date.now() + 5 * 60_000)
        ),
      });
      const finalized = await applicationConnectionService.finalizeCompletion({
        requestId: request.id,
        continuationHash,
        completion: receipt,
      });
      if (!finalized) {
        throw new Error("Could not persist completed application connection");
      }
      return c.json({
        status: "completed",
        receiptId: receipt.receiptId,
        expiresAt: receipt.expiresAt.toISOString(),
      });
    } catch (error) {
      await applicationConnectionService
        .releaseCompletion({ requestId: request.id, continuationHash })
        .catch((releaseError) =>
          logger.error(
            { releaseError, requestId: request.id },
            "Could not release application connection completion reservation"
          )
        );
      logger.error(
        { error, requestId: request.id, issuerId: issuer.id },
        "Could not complete application connection identity link"
      );
      return c.json(
        { error: "Could not complete application connection" },
        503
      );
    }
  }
);

/**
 * The owner turned Synap Cloud off (Cloud trust `off`, ADDENDUM 2026-10-23)
 * and `issuerUrl` IS this pod's Synap Cloud: the identity-link ceremony is
 * refused at the pod, not only hidden in the console. Another approved
 * issuer is not affected. A failed read throws (the caller answers 503).
 */
async function synapCloudLinkRefused(issuerUrl: string): Promise<boolean> {
  const { trust, federationIssuer } = await readCloudSignInSettings();
  return (
    trust === "off" &&
    federationIssuer !== null &&
    // Normalized, like discovery reads it: canonicalIssuerUrl() is null for a
    // pushed issuer with a trailing slash, and the refusal never fired.
    normalizeIssuerUrl(federationIssuer) === issuerUrl
  );
}

const SYNAP_CLOUD_OFF_BODY = {
  error: "Synap Cloud sign-in is turned off for this pod.",
  code: "CLOUD_SIGN_IN_DISABLED",
} as const;

/** Browser → Pod: a direct Pod session links one issuer subject. */
federationRouter.post("/identity-links", authMiddleware, async (c) => {
  const userId = c.get("userId" as never) as string | undefined;
  if (!userId) return c.json({ error: "Unauthorized" }, 401);
  const parsed = assertionEnvelope.safeParse(
    await c.req.json().catch(() => null)
  );
  if (!parsed.success) return c.json({ error: "assertion is required" }, 400);
  const audience = podAudience();
  if (!audience) return c.json({ error: "PUBLIC_URL is required" }, 500);

  const decoded = decodeShortLivedAssertion(parsed.data.assertion);
  const issuerUrl =
    decoded && typeof decoded.iss === "string"
      ? canonicalIssuerUrl(decoded.iss)
      : null;
  if (!issuerUrl) {
    return c.json({ error: "Invalid issuer identity-link assertion" }, 401);
  }

  try {
    if (await synapCloudLinkRefused(issuerUrl)) {
      return c.json(SYNAP_CLOUD_OFF_BODY, 403);
    }
  } catch (err) {
    logger.error({ err }, "identity link: Cloud trust read failed");
    return c.json({ error: "Identity link unavailable" }, 503);
  }

  const db = await getDb();
  const localUser = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { id: true, email: true },
  });
  const issuerService = new TrustedIssuerService();
  const issuer = await issuerService.getByUrl(issuerUrl);
  if (!issuer || issuer.status !== "approved") {
    return c.json(
      {
        error:
          "This issuer is not approved to link Pod identities. Start a Pod Console application-connection request so an owner can review the exact issuer and browser application.",
        code: "ISSUER_APPROVAL_REQUIRED",
      },
      403
    );
  }

  // Identity binding is attempted only after an already-approved issuer has
  // passed the Pod's cryptographic verifier.
  const payload = await verifyIssuerJwt<Assertion>(
    parsed.data.assertion,
    issuer.issuerUrl,
    audience,
    { consumeJti: false }
  );
  const claims = identityLinkClaimsSchema.safeParse(payload);
  if (
    !claims.success ||
    canonicalIssuerUrl(claims.data.iss) !== issuerUrl ||
    !localUser ||
    localUser.email.trim().toLowerCase() !==
      claims.data.email.trim().toLowerCase()
  ) {
    return c.json({ error: "Invalid issuer identity-link assertion" }, 401);
  }

  const applicationAttempt = isApplicationFederationAttempt(c, claims.data.azp);
  if (
    !applicationAttempt &&
    !hasIssuerCapability(issuer, TRUSTED_ISSUER_CAPABILITIES.IDENTITY_LINK)
  ) {
    return c.json(
      { error: "This issuer is not approved to link Pod identities" },
      403
    );
  }
  const identityLinkApplicationAdmission =
    await requireRegisteredApplicationConnection({
      c,
      issuerId: issuer.id,
      issuerUrl,
      azp: claims.data.azp,
      capability: TRUSTED_ISSUER_CAPABILITIES.IDENTITY_LINK,
      purpose: "identity-link",
    });
  if (identityLinkApplicationAdmission) return identityLinkApplicationAdmission;
  const approvedIssuer = issuer;
  const assertionResult = await consumeFederatedAssertion(
    c,
    approvedIssuer.id,
    claims.data
  );
  if (assertionResult) return assertionResult;

  const binding = await bindExistingFederatedIdentity({
    issuerId: approvedIssuer.id,
    issuerSubject: claims.data.sub,
    kratosIdentityId: userId,
    linkedByUserId: userId,
  });
  if (binding.status !== "bound") {
    return c.json(
      { error: "Could not link this Pod identity", reason: binding.reason },
      409
    );
  }
  const receipt = await createIssuerIdentityLinkReceipt({
    issuerId: approvedIssuer.id,
    issuerSubject: claims.data.sub,
    userId,
    intentId: claims.data.intentId,
    nonce: claims.data.nonce,
  });
  return c.json({
    success: true,
    receiptId: receipt.receiptId,
    expiresAt: receipt.expiresAt,
  });
});

/** Issuer server → Pod: consume a one-time browser proof and get current access. */
federationRouter.post("/identity-links/consume", async (c) => {
  const body = z
    .object({
      receiptId: z.string().uuid(),
      assertion: z.string().min(1).max(MAX_ASSERTION_LENGTH),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success)
    return c.json({ error: "receiptId and assertion are required" }, 400);
  const audience = podAudience();
  if (!audience) return c.json({ error: "PUBLIC_URL is required" }, 500);
  if (!decodeShortLivedAssertion(body.data.assertion)) {
    return c.json({ error: "Invalid identity-link receipt assertion" }, 401);
  }
  const decoded = decodeShortLivedAssertion(body.data.assertion);
  const candidateIssuerUrl =
    decoded && typeof decoded.iss === "string"
      ? canonicalIssuerUrl(decoded.iss)
      : null;
  const issuer = candidateIssuerUrl
    ? await new TrustedIssuerService().getByUrl(candidateIssuerUrl)
    : null;
  if (!issuer || issuer.status !== "approved") {
    return c.json({ error: "Issuer is not approved" }, 401);
  }
  // Re-checked at consume: the switch may have moved since the browser leg.
  try {
    if (await synapCloudLinkRefused(issuer.issuerUrl)) {
      return c.json(SYNAP_CLOUD_OFF_BODY, 403);
    }
  } catch (err) {
    logger.error({ err }, "identity link consume: Cloud trust read failed");
    return c.json({ error: "Identity link unavailable" }, 503);
  }

  let payload: Assertion | null;
  try {
    payload = await verifyIssuerJwt<Assertion>(
      body.data.assertion,
      issuer.issuerUrl,
      audience,
      { consumeJti: false }
    );
  } catch {
    return c.json({ error: "Invalid identity-link receipt assertion" }, 401);
  }
  const claims = receiptClaimsSchema.safeParse(payload);
  const issuerUrl = claims.success ? canonicalIssuerUrl(claims.data.iss) : null;
  if (!claims.success || !issuerUrl || issuerUrl !== issuer.issuerUrl)
    return c.json({ error: "Invalid identity-link receipt assertion" }, 401);
  const applicationAttempt = Boolean(claims.data.azp);
  if (
    !applicationAttempt &&
    !issuer.allowedScopes.includes(TRUSTED_ISSUER_CAPABILITIES.IDENTITY_LINK)
  ) {
    return c.json({ error: "Issuer is not approved" }, 401);
  }
  const applicationAdmission = await requireRegisteredApplicationConnection({
    c,
    issuerId: issuer.id,
    issuerUrl,
    azp: claims.data.azp,
    capability: TRUSTED_ISSUER_CAPABILITIES.IDENTITY_LINK,
    purpose: "identity-link",
    requireBrowserBinding: false,
  });
  if (applicationAdmission) return applicationAdmission;
  const assertionResult = await consumeFederatedAssertion(
    c,
    issuer.id,
    claims.data
  );
  if (assertionResult) return assertionResult;
  const receipt = await consumeIssuerIdentityLinkReceipt({
    issuerId: issuer.id,
    issuerSubject: claims.data.sub,
    intentId: claims.data.intentId,
    nonce: claims.data.nonce,
    receiptId: body.data.receiptId,
  });
  if (receipt.status !== "consumed" && receipt.status !== "already-consumed") {
    return c.json(
      { error: "Identity-link receipt is expired or already consumed" },
      409
    );
  }
  const access = await readPodUserAccess(receipt.userId);
  if (!canUseScope(access, undefined)) {
    return c.json({ error: "Linked Pod user has no active access" }, 403);
  }
  return c.json({ success: true, access });
});

/** Issuer server → Pod: project one exact local membership command. */
federationRouter.post("/access-grants", async (c) => {
  const authHeader = c.req.header("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return c.json({ error: "Missing issuer assertion" }, 401);
  }
  const assertion = authHeader.slice(7).trim();
  if (!decodeShortLivedAssertion(assertion)) {
    return c.json({ error: "Invalid federated access grant" }, 401);
  }
  const audience = podAudience();
  if (!audience) return c.json({ error: "PUBLIC_URL is required" }, 500);
  const payload = await verifyTrustedIssuerJwt<Assertion>(assertion, {
    audience,
    requiredScope: TRUSTED_ISSUER_CAPABILITIES.MEMBERSHIP_GRANT,
    consumeJti: false,
  });
  const claims = grantClaimsSchema.safeParse(payload);
  const issuerUrl = claims.success ? canonicalIssuerUrl(claims.data.iss) : null;
  if (!claims.success || !issuerUrl)
    return c.json({ error: "Invalid federated access grant" }, 401);
  const issuer = await new TrustedIssuerService().getByUrl(issuerUrl);
  if (
    !issuer ||
    issuer.status !== "approved" ||
    !issuer.allowedScopes.includes(TRUSTED_ISSUER_CAPABILITIES.MEMBERSHIP_GRANT)
  ) {
    return c.json({ error: "Issuer is not approved" }, 401);
  }
  const assertionResult = await consumeFederatedAssertion(
    c,
    issuer.id,
    claims.data
  );
  if (assertionResult) return assertionResult;

  try {
    await assertFederatedAccessTarget(
      claims.data.scope.kind === "workspace"
        ? {
            scopeKind: "workspace",
            workspaceId: claims.data.scope.id,
          }
        : {
            scopeKind: "project",
            projectId: claims.data.scope.id,
          }
    );
  } catch (error) {
    logger.warn(
      { error, issuerId: issuer.id, scope: claims.data.scope },
      "Federated access grant requested an unavailable Pod target"
    );
    return c.json({ error: "Requested Pod access target is unavailable" }, 409);
  }

  const email = claims.data.email.trim().toLowerCase();
  const kratosIdentity = await resolveOrCreateKratosIdentity({
    email,
    name: claims.data.name,
    createdVia: "federated-access-grant",
  });
  if (kratosIdentity.status === "unavailable")
    return c.json({ error: "Pod auth service is unavailable" }, 503);
  if (kratosIdentity.status !== "resolved")
    return c.json({ error: "Could not resolve Pod identity" }, 502);
  logger.info(
    {
      email,
      scopeKind: claims.data.scope.kind,
      scopeId: claims.data.scope.id,
      kratosIdentity: kratosIdentity.created ? "created" : "resolved",
    },
    "[synap:invite] access-grant → provisioning member"
  );
  try {
    const result =
      claims.data.scope.kind === "workspace"
        ? await activateFederatedMember({
            commandId: claims.data.commandId,
            issuerId: issuer.id,
            issuerSubject: claims.data.sub,
            kratosIdentityId: kratosIdentity.identityId,
            email,
            name: claims.data.name,
            scopeKind: "workspace",
            workspaceId: claims.data.scope.id,
            role: claims.data.role,
          })
        : await activateFederatedMember({
            commandId: claims.data.commandId,
            issuerId: issuer.id,
            issuerSubject: claims.data.sub,
            kratosIdentityId: kratosIdentity.identityId,
            email,
            name: claims.data.name,
            scopeKind: "project",
            projectId: claims.data.scope.id,
            role: claims.data.role,
          });
    // Federated-native: attach the CP `cp` OIDC credential now that the
    // identity is provisioned, so this user's next "Continue with Synap Cloud"
    // completes silently (no Kratos account-linking step). Best-effort.
    await attachCpOidcCredentialBestEffort({
      issuerUrl: issuer.issuerUrl,
      issuerSubject: claims.data.sub,
      kratosIdentityId: kratosIdentity.identityId,
    });
    logger.info(
      {
        email,
        scopeKind: claims.data.scope.kind,
        scopeId: claims.data.scope.id,
      },
      "[synap:invite] access-grant → member provisioned"
    );
    return c.json({ success: true, ...result });
  } catch (error) {
    const compensationSucceeded =
      !kratosIdentity.created ||
      (await deleteKratosIdentity(
        process.env.KRATOS_ADMIN_URL || "http://localhost:4434",
        kratosIdentity.identityId
      ));
    logger.warn(
      {
        error,
        issuerId: issuer.id,
        kratosIdentityCreated: kratosIdentity.created,
        compensationSucceeded,
      },
      "Federated access grant rejected"
    );
    if (!compensationSucceeded) {
      return c.json(
        {
          error:
            "Federated access grant failed and the newly-created Pod identity could not be rolled back",
        },
        502
      );
    }
    return c.json(
      {
        error: error instanceof Error ? error.message : "Access grant rejected",
      },
      409
    );
  }
});

type TrustedIssuerRecord = NonNullable<
  Awaited<ReturnType<TrustedIssuerService["getByUrl"]>>
>;

/**
 * After a first owner is seeded, the issuer that authenticated them must hold
 * every bootstrap capability. Shared by `/bootstrap` and the Cloud sign-in
 * owner claim so the two owner doors grant the issuer exactly the same trust.
 */
async function approveBootstrapIssuer(input: {
  issuerService: TrustedIssuerService;
  issuer: TrustedIssuerRecord;
  issuerUrl: string;
  ownerUserId: string;
}): Promise<boolean> {
  const { issuerService, issuerUrl, ownerUserId } = input;
  let issuer: TrustedIssuerRecord | null | undefined = input.issuer;
  const requiredCapabilities = [...CONTROL_PLANE_ISSUER_SCOPES];
  if (issuer.status === "pending") {
    issuer =
      (await issuerService.approvePending(issuer.id, ownerUserId, [
        ...CONTROL_PLANE_ISSUER_SCOPES,
      ])) ?? (await issuerService.getByUrl(issuerUrl));
  }
  const approvedIssuer = issuer?.status === "approved" ? issuer : null;
  if (
    approvedIssuer &&
    !requiredCapabilities.every((capability) =>
      approvedIssuer.allowedScopes.includes(capability)
    )
  ) {
    issuer = await issuerService.approveFromStatus(
      approvedIssuer.id,
      ownerUserId,
      [
        ...new Set([
          ...approvedIssuer.allowedScopes,
          ...CONTROL_PLANE_ISSUER_SCOPES,
        ]),
      ],
      "approved"
    );
  }
  return Boolean(
    issuer &&
    issuer.status === "approved" &&
    requiredCapabilities.every((capability) =>
      issuer!.allowedScopes.includes(capability)
    )
  );
}

export type CloudOwnerClaimResult =
  | { status: "claimed"; userId: string; issuerApproved: boolean }
  | { status: "owner_exists" }
  | { status: "issuer_unusable" }
  | { status: "failed"; error: unknown };

/**
 * First-owner claim from a Kratos `oidc` registration with the Control Plane
 * (the `registration.after.oidc` hook in `kratos/kratos.yml`). Same ownership
 * rule as `/bootstrap`: only when the Pod has NO different human owner, same
 * locked guard (`seedAdminUser({ requireUnclaimedPodOwner })`), same issuer
 * trust grant. The caller has already verified the signed `synap_pod_owner`
 * claim; this function establishes the Pod-side owner state for an identity
 * Kratos has just persisted (Kratos itself attached the `cp` oidc credential).
 */
/**
 * The owner's Synap AI starts on the default reach (Normal), so app chat works on day one. Only the owner claims
 * (never the initial admin, never a backfill). A failure is logged; the owner sets it on "Your AI".
 */
async function giveOwnerSynapAiReach(ownerUserId: string): Promise<void> {
  // Claiming the pod must NEVER fail because of the AI grant: catch everything, log, continue (the boot pass retries).
  try {
    const out = await grantOwnerSynapAiDefaultReach(ownerUserId);
    if ("error" in out) throw new Error(out.error);
  } catch (err) {
    logger.warn(
      { ownerUserId, error: err instanceof Error ? err.message : String(err) },
      "Owner claimed, but the Synap AI default reach was not given; the boot pass retries, or the owner sets it on Your AI"
    );
  }
}

/** The spaces the owner's seed just made get their defaults now (never thrown). */
async function seedNewSpaces(
  seeded: Awaited<ReturnType<typeof seedAdminUser>>
): Promise<void> {
  for (const workspaceId of [
    seeded.generalSpaceCreated && seeded.workspaceId,
    seeded.podAdminSpaceCreated,
  ])
    if (workspaceId)
      await reconcileBaseDefaults({ workspaceId, userId: seeded.userId });
}

export async function claimPodOwnerFromCloudSignIn(input: {
  issuerUrl: string;
  issuerSubject: string;
  kratosIdentityId: string;
  email: string;
  name?: string;
}): Promise<CloudOwnerClaimResult> {
  const issuerService = new TrustedIssuerService();
  let issuer = await issuerService.getByUrl(input.issuerUrl);
  if (await hasDifferentHumanPodOwner(issuer?.id, input.issuerSubject)) {
    return { status: "owner_exists" };
  }
  if (issuer && issuer.status !== "approved" && issuer.status !== "pending") {
    return { status: "issuer_unusable" };
  }
  if (!issuer) {
    issuer = await issuerService.registerPending(
      input.issuerUrl,
      new URL(input.issuerUrl).hostname,
      { requestedVia: "cloud-sign-in-owner-claim" }
    );
  }
  let seeded: Awaited<ReturnType<typeof seedAdminUser>>;
  try {
    seeded = await seedAdminUser({
      kratosIdentityId: input.kratosIdentityId,
      email: input.email.trim().toLowerCase(),
      name: input.name,
      federatedIdentity: {
        issuerId: issuer.id,
        issuerSubject: input.issuerSubject,
      },
      requireUnclaimedPodOwner: true,
    });
  } catch (error) {
    if (error instanceof PodOwnerAlreadyClaimedError) {
      return { status: "owner_exists" };
    }
    return { status: "failed", error };
  }
  await giveOwnerSynapAiReach(seeded.userId);
  await seedNewSpaces(seeded);
  const approved = await approveBootstrapIssuer({
    issuerService,
    issuer,
    issuerUrl: input.issuerUrl,
    ownerUserId: seeded.userId,
  });
  // The owner row now exists either way; an unapproved issuer is reported,
  // not rolled back (mirrors `/bootstrap`, which also seeds before approving).
  return { status: "claimed", userId: seeded.userId, issuerApproved: approved };
}

/**
 * Install-time creation of the first local Pod owner.
 *
 * The header is a Pod-local deployment secret. The assertion is an ordinary
 * issuer assertion: it identifies a subject and intended Pod audience, but it
 * carries no product-specific account, Pod, or relationship data.
 */
federationRouter.post("/bootstrap", async (c) => {
  if (!hasValidBootstrapToken(c.req.header("X-Pod-Bootstrap-Token"))) {
    return c.json({ error: "Invalid Pod bootstrap token" }, 401);
  }

  const parsed = assertionEnvelope.safeParse(
    await c.req.json().catch(() => null)
  );
  if (!parsed.success) return c.json({ error: "assertion is required" }, 400);
  const audience = podAudience();
  if (!audience) return c.json({ error: "PUBLIC_URL is required" }, 500);

  const decoded = decodeShortLivedAssertion(parsed.data.assertion);
  const issuerUrl =
    decoded && typeof decoded.iss === "string"
      ? canonicalIssuerUrl(decoded.iss)
      : null;
  if (!issuerUrl) {
    return c.json({ error: "Invalid initial owner assertion" }, 401);
  }

  // The provisioning secret authorizes this one bootstrap operation. The
  // issuer assertion remains cryptographically verified and audience-bound.
  const payload = await verifyIssuerJwt<Assertion>(
    parsed.data.assertion,
    issuerUrl,
    audience,
    { consumeJti: false }
  );
  if (payload?.purpose === "initial-admin-bootstrap") {
    return bootstrapInitialAdmin(c, payload, issuerUrl);
  }
  const claims = bootstrapClaimsSchema.safeParse(payload);
  if (!claims.success || canonicalIssuerUrl(claims.data.iss) !== issuerUrl) {
    return c.json({ error: "Invalid initial owner assertion" }, 401);
  }

  const issuerService = new TrustedIssuerService();
  let issuer = await issuerService.getByUrl(issuerUrl);
  if (await hasDifferentHumanPodOwner(issuer?.id, claims.data.sub)) {
    return c.json(
      { error: "This Pod already has a different human owner" },
      409
    );
  }
  if (issuer && issuer.status !== "approved" && issuer.status !== "pending") {
    return c.json({ error: "This issuer cannot bootstrap a Pod owner" }, 409);
  }
  if (!issuer) {
    issuer = await issuerService.registerPending(
      issuerUrl,
      new URL(issuerUrl).hostname,
      {
        requestedVia: "initial-owner-bootstrap",
        commandId: claims.data.commandId,
      }
    );
  }
  if (issuer.status !== "approved" && issuer.status !== "pending") {
    return c.json({ error: "This issuer cannot bootstrap a Pod owner" }, 409);
  }

  // A first-time bootstrap has to create the Pod-local pending issuer in order
  // to obtain its durable issuer ID. All identity, owner, and capability side
  // effects occur only after the assertion receipt below succeeds.
  const assertionResult = await consumeFederatedAssertion(
    c,
    issuer.id,
    claims.data
  );
  if (assertionResult) return assertionResult;

  const email = claims.data.email.trim().toLowerCase();
  const kratosIdentity = await resolveOrCreateKratosIdentity({
    email,
    name: claims.data.name,
    createdVia: "federated-initial-owner-bootstrap",
  });
  if (kratosIdentity.status === "unavailable") {
    return c.json({ error: "Pod auth service is unavailable" }, 503);
  }
  if (kratosIdentity.status !== "resolved") {
    return c.json({ error: "Could not create Pod identity" }, 502);
  }

  let seeded: Awaited<ReturnType<typeof seedAdminUser>>;
  try {
    seeded = await seedAdminUser({
      kratosIdentityId: kratosIdentity.identityId,
      email,
      name: claims.data.name,
      federatedIdentity: {
        issuerId: issuer.id,
        issuerSubject: claims.data.sub,
      },
      requireUnclaimedPodOwner: true,
    });
  } catch (error) {
    const compensationSucceeded =
      !kratosIdentity.created ||
      (await deleteKratosIdentity(
        process.env.KRATOS_ADMIN_URL || "http://localhost:4434",
        kratosIdentity.identityId
      ));
    logger.warn(
      {
        error,
        issuerId: issuer.id,
        kratosIdentityCreated: kratosIdentity.created,
        compensationSucceeded,
      },
      "Initial federated Pod owner bootstrap failed"
    );
    if (!compensationSucceeded) {
      return c.json(
        {
          error:
            "Initial owner bootstrap failed and the newly-created Pod identity could not be rolled back",
        },
        502
      );
    }
    if (error instanceof PodOwnerAlreadyClaimedError) {
      return c.json(
        { error: "This Pod already has a different human owner" },
        409
      );
    }
    return c.json({ error: "Could not bootstrap Pod owner" }, 409);
  }

  await giveOwnerSynapAiReach(seeded.userId);
  await seedNewSpaces(seeded);

  // Federated-native owner: attach the CP `cp` OIDC credential so the owner's
  // first "Continue with Synap Cloud" completes silently. Best-effort; the boot
  // backfill is the safety net if federation config lands after bootstrap.
  await attachCpOidcCredentialBestEffort({
    issuerUrl,
    issuerSubject: claims.data.sub,
    kratosIdentityId: kratosIdentity.identityId,
  });

  if (
    !(await approveBootstrapIssuer({
      issuerService,
      issuer,
      issuerUrl,
      ownerUserId: seeded.userId,
    }))
  ) {
    return c.json({ error: "Could not approve bootstrap issuer" }, 409);
  }

  // The owner's recovery choice, only where none is stored (never overrides
  // the owner; an assertion without it changes nothing). The owner is bound
  // either way: a failed write is logged, and Security still shows and sets
  // the choice.
  if (claims.data.cloudTrust) {
    try {
      const written = await writeCloudTrustIfUnset(claims.data.cloudTrust);
      logger.info(
        { cloudTrust: claims.data.cloudTrust, written },
        written
          ? "Bootstrap set the owner's Cloud trust"
          : "Bootstrap left the stored Cloud trust as it was"
      );
    } catch (err) {
      logger.error(
        { err, cloudTrust: claims.data.cloudTrust },
        "Bootstrap could not write the owner's Cloud trust"
      );
    }
  }

  const access = await readPodUserAccess(seeded.userId);
  return c.json({
    success: true,
    userId: seeded.userId,
    workspaceId: seeded.workspaceId,
    access,
  });
});

/**
 * Install-time initial ADMIN (A4: a lab's confirming admin), through the same
 * door and the same install secret as the owner. Never a CP grant on the
 * pod-admin workspace: `/access-grants` still refuses every system workspace.
 * Only after the owner is bound (the issuer is approved by then), never for the
 * owner's own identity. Writes the identity-link receipt the issuer consumes
 * at `/identity-links/consume` to record this access on its side.
 */
async function bootstrapInitialAdmin(
  c: Context,
  payload: Assertion,
  issuerUrl: string
): Promise<Response> {
  const claims = initialAdminClaimsSchema.safeParse(payload);
  if (!claims.success || canonicalIssuerUrl(claims.data.iss) !== issuerUrl) {
    return c.json({ error: "Invalid initial admin assertion" }, 401);
  }
  const issuer = await new TrustedIssuerService().getByUrl(issuerUrl);
  if (!issuer || issuer.status !== "approved") {
    return c.json(
      { error: "Bootstrap the Pod owner before an initial admin" },
      409
    );
  }
  const assertionResult = await consumeFederatedAssertion(
    c,
    issuer.id,
    claims.data
  );
  if (assertionResult) return assertionResult;

  const email = claims.data.email.trim().toLowerCase();
  const kratosIdentity = await resolveOrCreateKratosIdentity({
    email,
    name: claims.data.name,
    createdVia: "federated-initial-admin-bootstrap",
  });
  if (kratosIdentity.status === "unavailable") {
    return c.json({ error: "Pod auth service is unavailable" }, 503);
  }
  if (kratosIdentity.status !== "resolved") {
    return c.json({ error: "Could not create Pod identity" }, 502);
  }

  let seeded: Awaited<ReturnType<typeof seedAdminUser>>;
  try {
    seeded = await seedAdminUser({
      kratosIdentityId: kratosIdentity.identityId,
      email,
      name: claims.data.name,
      federatedIdentity: {
        issuerId: issuer.id,
        issuerSubject: claims.data.sub,
      },
      initialPodAdmin: true,
    });
  } catch (error) {
    const compensationSucceeded =
      !kratosIdentity.created ||
      (await deleteKratosIdentity(
        process.env.KRATOS_ADMIN_URL || "http://localhost:4434",
        kratosIdentity.identityId
      ));
    logger.warn(
      {
        error,
        issuerId: issuer.id,
        kratosIdentityCreated: kratosIdentity.created,
        compensationSucceeded,
      },
      "Initial federated Pod admin bootstrap failed"
    );
    if (!compensationSucceeded) {
      return c.json(
        {
          error:
            "Initial admin bootstrap failed and the newly-created Pod identity could not be rolled back",
        },
        502
      );
    }
    if (error instanceof PodOwnerNotClaimedError) {
      return c.json(
        { error: "Bootstrap the Pod owner before an initial admin" },
        409
      );
    }
    return c.json({ error: "Could not bootstrap Pod admin" }, 409);
  }

  await attachCpOidcCredentialBestEffort({
    issuerUrl,
    issuerSubject: claims.data.sub,
    kratosIdentityId: kratosIdentity.identityId,
  });
  let receipt: Awaited<ReturnType<typeof createIssuerIdentityLinkReceipt>>;
  try {
    receipt = await createIssuerIdentityLinkReceipt({
      issuerId: issuer.id,
      issuerSubject: claims.data.sub,
      userId: seeded.userId,
      intentId: claims.data.intentId,
      nonce: claims.data.nonce,
      receiptId: claims.data.receiptId,
      expiresAt: new Date(Date.now() + INSTALL_TIME_RECEIPT_TTL_MS),
    });
  } catch (error) {
    // The admin exists; only the issuer's record of it is missing. Said, not
    // swallowed: the issuer reports the access as not projected.
    logger.warn(
      { error, issuerId: issuer.id },
      "Initial admin bound but its identity-link receipt was refused"
    );
    return c.json(
      {
        error: "Initial admin bound, but its identity-link receipt was refused",
      },
      409
    );
  }
  const access = await readPodUserAccess(seeded.userId);
  return c.json({
    success: true,
    userId: seeded.userId,
    workspaceId: seeded.workspaceId,
    receiptId: receipt.receiptId,
    access,
  });
}
