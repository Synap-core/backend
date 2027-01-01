/**
 * Hub Protocol REST — agent setup endpoint.
 *
 * Creates an agent user + Hub Protocol API key for external services
 * (any self-hosted agent). Mounted at POST /setup/agent and skip-listed from
 * the regular API-key auth middleware (it does its own auth here).
 */

import { presenceProofSchema } from "@synap-core/types/presence";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { resolveKeyExpiry } from "@synap/governance-policy/grants";
import { spacesCoveredWhole } from "@synap-core/types/grants";
import {
  ExpiresInDaysSchema,
  GrantInputSchema,
  assertGrantInput,
  attachFullAccessGrant,
  attachGrantOrRevoke,
  attachGrantsOrRevoke,
  earlierEnd,
  grantWithinLive,
  liveGrantsOfKey,
  scopesWithinLive,
  type LiveGrantScope,
} from "../../../services/key-grant.js";
import { randomUUID } from "crypto";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { PENDING_APPROVAL_BATCH_MAX } from "@synap-core/types/external-connect";
import {
  AGENT_WRITE_MODES,
  SURFACE_HARNESS_SLUGS,
  UNKNOWN_AGENT_DUTY,
  isAgentRoleSlug,
  resolveAgentWriteMode,
  type AgentDuty,
} from "@synap-core/types/agents";
import {
  UnknownAgentDutyError,
  resolveAgentDuty,
} from "../../../services/agent-duties.js";

import {
  db,
  eq,
  and,
  inArray,
  ne,
  count,
  readReversibleDefault,
  apiKeys,
  apiKeyExternalUsers,
  workspaceMembers,
  users,
  workspaces,
  GrantRepository,
  TrustedIssuerService,
  type ApiKeyScope,
  podAdmins,
} from "@synap/database";
import { revokeApiKeys } from "@synap/database/api-key-revocation";
import {
  loadEngineAgentTypes,
  loadTemplateToolSurface,
} from "../../../services/agent-templates/installed.js";
import { readAgentGovernance } from "@synap/database/agent-governance";

import { resolveKeyIdentity } from "../../../access/key-identity.js";
import { resolvePodOwnerUserId } from "../../../services/capabilities/pod-owner.js";
import { apiKeyService } from "../../../services/api-keys.js";
import { getWorkspaceRole } from "../../../utils/workspace-role.js";
import {
  GUEST_REFUSED_BODY,
  isGuestPrincipal,
} from "../../../access/guest-containment.js";
import { reportNoPodAccess } from "../../../access/pod-access.js";
import { createAdminUser } from "../../../scripts/create-admin-user.js";
import {
  isSubTokenFeatureEnabled,
  lookupExternalUserMapping,
  resolveExternalUserMapping,
} from "../../../services/external-user-mapping.js";
import {
  podAudience,
  verifyTrustedIssuerJwt,
} from "../../../utils/jwks-client.js";
import { normalizeIssuerUrl } from "../../../utils/issuer-url-safety.js";
import {
  requestSource,
  requestTrustForUnknownIssuer,
  unknownIssuerResponse,
} from "./unknown-issuer.js";
import {
  integrationHubIdFromIssuerUrl,
  SETUP_AGENT_HUB_SCOPES,
} from "../../../services/hub-integration-registration.js";
import { owingKeyStore } from "../../../services/owing-key-create.js";
import {
  createAndVerifyServiceKey,
  toRegistrationTrace,
} from "../../../services/external-registration.js";
import {
  provisionSurfaceAgentKey,
  wearDecidedRole,
} from "../../../services/agent-identity-service.js";
import {
  AGENT_ROLE_NEEDS_NEWER_CLI,
  askedAgentRoleOf,
  requestAgentRole,
  type AgentRoleAnswer,
} from "../../../services/agent-role-request.js";
import { mayExercisePrivilegedScopes } from "../../../services/privileged-mint.js";
import {
  approvePendingAgentKey,
  canDecidePendingConnection,
  connectionDisplayName,
  fileAgentConnectProposal,
  liveAgentConnections,
  newerPendingRequest,
  normalizeInstanceLabel,
  rejectPendingAgentKey,
  sameComputer,
  settleRejectedAgentConnect,
  type PendingKeyOutcome,
} from "../../../services/agent-connect.js";
import {
  checkConnectTemplate,
  linkAgentToTemplate,
} from "../../../services/agent-templates/link.js";
import {
  API_KEY_SCOPES,
  API_KEY_TOOL_PROFILES,
  APP_PERSON_KEY_TYPE,
  type ApiKeyToolProfile,
  isValidScope,
  isPrivilegedMintScope,
} from "@synap/database/schema";

import { kratosAdmin, safeTokenEqual } from "@synap/auth";
import { acceptInviteAtSignUp } from "../../../services/accept-invite-at-sign-up.js";
import {
  assertInviteStillGives,
  INVITE_ROLE_NOT_GIVEN,
} from "../../../services/invite-team-role.js";
import { readPageInviteSubject } from "../../../services/sharing/page-share-rows.js";
import {
  isKnownInviteType,
  UNKNOWN_INVITE_TYPE_MESSAGE,
} from "../../workspaces/invite-type.js";
import { findInviteByToken } from "../../workspaces/invite-token.js";
import type { Context } from "hono";
import {
  logger,
  type HubHono,
  type HubVariables,
  httpStatusForTrpcError,
  requireUuidParam,
  refuseStaleDeviceSession,
} from "./_shared.js";
import {
  agentApprovalPageUrl as approvalPageUrl,
  isPodAdminOrigin,
} from "../../../utils/pod-admin-origin.js";
import { hubDoor } from "../../../access/door-rule.js";

/**
 * Agent types an AGENT key (`api_key_surface`) may provision without a
 * human-owned key: the external CLIENT a person connects (claude-code, cursor,
 * raycast…). This is a SURFACE identity — which program holds the key — and is
 * deliberately NOT the same concept as:
 *   - the IS persona keys (`AGENT_TYPES` in synap-intelligence-service
 *     `config/models.ts`: orchestrator/meta/personal/code/… — WHICH agent
 *     answers a turn; routing accepts any string);
 *   - the browser's `CompanionMode` (`builtin | terminal | headless` — WHERE the
 *     desktop companion runs, not an agent type at all).
 * Do not merge those lists into this one.
 *
 * The list is the harness floor's `surface` rows (`@synap-core/types/agents`:
 * the official agent templates); the door reads it under the installed
 * templates' harnesses (`loadEngineAgentTypes`);
 * synap-cli `SURFACE_NAMES` is a copy that drifts (widening this allowlist is a
 * governance decision) — a CLI-only name is refused with
 * SURFACE_AGENT_TYPE_REQUIRED.
 */
export const SURFACE_AGENT_TYPES = SURFACE_HARNESS_SLUGS;

/** Check Kratos admin API for any identities. */
async function checkKratosIdentity(): Promise<boolean> {
  try {
    const { data: identities } = await kratosAdmin.listIdentities({
      pageSize: 1,
    });
    return Array.isArray(identities) && identities.length > 0;
  } catch {
    return false;
  }
}

/**
 * Has this pod's owner been created yet? The ONE reading of "bootstrapped"
 * (the same rule `/setup/status` reports as `!needsSetup`): a Kratos identity
 * or a human `users` row exists. Throws when the users read fails, so a
 * caller can tell "not bootstrapped" from "could not tell".
 */
async function isOwnerBootstrapped(): Promise<boolean> {
  if (await checkKratosIdentity()) return true;
  const [row] = await db
    .select({ count: count() })
    .from(users)
    .where(eq(users.userType, "human"));
  return Number(row?.count ?? 0) > 0;
}

/** Typed refusal for a PROVISIONING_TOKEN presented after bootstrap (D9). */
export const PROVISIONING_TOKEN_RETIRED = "PROVISIONING_TOKEN_RETIRED";

/**
 * PROVISIONING_TOKEN is a BOOTSTRAP-ONLY credential (security decision D9):
 * it is accepted only until the pod has an owner. After that every door that
 * still recognises it answers a typed 403 naming the replacement — the
 * device flow (`synap init`) or the owner's signed-in session. Call this
 * only AFTER the token matched, so a wrong token still reads as a plain 401.
 *
 * Returns null when the token may be used; otherwise the response to send.
 * A failed bootstrap read is a 503, never a silent accept.
 */
async function refuseProvisioningTokenAfterBootstrap(
  c: Context<{ Variables: HubVariables }>
): Promise<Response | null> {
  let bootstrapped: boolean;
  try {
    bootstrapped = await isOwnerBootstrapped();
  } catch (err) {
    logger.error({ err }, "provisioning token: bootstrap state unreadable");
    return c.json(
      {
        error: "Could not read this pod's setup state. Try again shortly.",
        code: "BOOTSTRAP_STATE_UNAVAILABLE",
      },
      503
    );
  }
  if (!bootstrapped) return null;
  logger.warn("provisioning token refused: the pod already has an owner");
  return c.json(
    {
      error:
        "The PROVISIONING_TOKEN only works before this pod has an owner. Connect with `synap init` (approve the code from your signed-in session), or create keys from the owner's session.",
      code: PROVISIONING_TOKEN_RETIRED,
    },
    403
  );
}

/**
 * Probe the pod-admin invariant. Returns a structured result the operator
 * (or eve's post-update probe) can act on.
 *
 *   { healthy: true, … }            — pod-admin owner exists, all rows present.
 *   { healthy: false, kind: 'fresh' } — no users yet, install pre-bootstrap.
 *   { healthy: false, kind: 'broken_no_workspace' }   — users exist, no pod-admin workspace.
 *   { healthy: false, kind: 'broken_no_owner' }        — workspace exists, no owners.
 *   { healthy: false, kind: 'broken_orphan_member' }   — owner row points at missing user.
 */
async function computePodAdminInvariant(): Promise<{
  healthy: boolean;
  kind: string;
  reason: string;
}> {
  try {
    // THE reader of the pod role (R3 W2): the live Pod Admin space and its
    // owner first; `pod_members` is compared in shadow (drift is logged).
    const { spaceId, admins } = await podAdmins(db);

    if (!spaceId) {
      const anyUser = await db.query.users.findFirst({
        columns: { id: true },
      });
      if (!anyUser) {
        return {
          healthy: false,
          kind: "fresh",
          reason: "no users yet — pre-bootstrap install",
        };
      }
      return {
        healthy: false,
        kind: "broken_no_workspace",
        reason: "users exist but no pod-admin system workspace",
      };
    }

    const owner = admins[0];

    if (!owner) {
      return {
        healthy: false,
        kind: "broken_no_owner",
        reason: `pod-admin workspace ${spaceId} has no owner/admin`,
      };
    }

    const userRow = await db.query.users.findFirst({
      where: eq(users.id, owner.userId),
      columns: { id: true, email: true },
    });

    if (!userRow) {
      return {
        healthy: false,
        kind: "broken_orphan_member",
        reason: `pod-admin owner ${owner.userId} has no users row`,
      };
    }

    return {
      healthy: true,
      kind: "ok",
      reason: `pod-admin owned by ${userRow.email}`,
    };
  } catch (err) {
    return {
      healthy: false,
      kind: "probe_failed",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * A `setup.agent` key is an OPERATOR credential: it names any human as an
 * agent's owner (`/setup/agent` linkedUserId, `/setup/service` linkedUserId)
 * and mints privileged scopes. It is honoured only while the human it acts for
 * (`linkedUserId ?? userId`) is a pod admin — the one rule of
 * `services/privileged-mint.ts`. A member who got the scope before the mint
 * doors checked it (or an admin since demoted) holds a key that confers
 * nothing beyond an ordinary key.
 */
async function setupAgentKeyIsOperator(keyRecord: {
  isActive: boolean | null;
  scope: readonly string[];
  userId: string | null;
  linkedUserId: string | null;
}): Promise<boolean> {
  if (!keyRecord.isActive || !keyRecord.scope.includes("setup.agent"))
    return false;
  return mayExercisePrivilegedScopes(
    keyRecord.linkedUserId ?? keyRecord.userId
  );
}

/**
 * Provisioning auth for the product-neutral `/setup/service` door.
 *
 * Mirrors the auth preamble of `/setup/agent` (trusted-issuer JWT OR
 * PROVISIONING_TOKEN OR a Hub API key with `setup.agent` scope OR a human-owned
 * `hub-protocol.write` surface key). Kept as a standalone helper so `/setup/service`
 * reuses the exact same gate WITHOUT touching `/setup/agent`.
 *
 * Returns either `{ ok: true, ... }` or `{ ok: false, response }` (a fully-formed
 * 401/202/403 the caller should return verbatim).
 */
async function authenticateServiceSetupRequest(
  c: Context<{ Variables: HubVariables }>
): Promise<
  | {
      ok: true;
      authMethod: "jwt" | "provisioning_token" | "api_key" | "api_key_surface";
      jwtIssuerUrl: string | null;
      surfaceKeyUserId?: string;
      /** Set when the caller is a key: what it mints is bounded by its grants. */
      callerKeyId?: string;
    }
  | { ok: false; response: Response }
> {
  const authHeader = c.req.header("authorization") ?? "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : null;

  if (!token) {
    return {
      ok: false,
      response: c.json({ error: "Missing Authorization header" }, 401),
    };
  }

  const jwtIssuerUrl: string | null = null;
  const adminUrl = `${process.env.PUBLIC_URL ?? ""}/admin/trusted-issuers`;

  // Try 1: generic issuer JWT verified against the Pod-local issuer registry.
  try {
    const decoded = jwt.decode(token);
    if (decoded && typeof decoded === "object") {
      const rawIssuer = (decoded as Record<string, unknown>).iss;
      const iss =
        typeof rawIssuer === "string" ? normalizeIssuerUrl(rawIssuer) : null;
      if (iss && rawIssuer === iss) {
        const issuerSvc = new TrustedIssuerService();
        const issuer = await issuerSvc.getByUrl(iss);

        if (!issuer) {
          // Filed as pending only for a signed, addressed, rate-limited ask.
          const outcome = await requestTrustForUnknownIssuer({
            token,
            issuerUrl: iss,
            source: requestSource(c),
            requestedVia: "setup-service",
            expectedTypes: ["agent_setup", "addon_activate"],
          });
          return {
            ok: false,
            response: unknownIssuerResponse(c, outcome, iss, adminUrl),
          };
        }

        if (issuer.status === "pending") {
          return {
            ok: false,
            response: c.json(
              { code: "ISSUER_PENDING_APPROVAL", adminUrl, issuerUrl: iss },
              202
            ),
          };
        }

        if (issuer.status === "rejected" || issuer.status === "revoked") {
          return {
            ok: false,
            response: c.json(
              { error: "This issuer is not authorized on this pod." },
              403
            ),
          };
        }

        if (issuer.status === "approved") {
          if (!issuer.allowedScopes.includes("setup.agent")) {
            return {
              ok: false,
              response: c.json(
                { error: "This issuer is not authorized on this pod." },
                403
              ),
            };
          }
          try {
            // The ONE issuer door: approved + `setup.agent` + aud = this pod +
            // purpose + single-use jti (no audience = no JWT path).
            const audience = podAudience();
            const payload = audience
              ? await verifyTrustedIssuerJwt<{
                  type: string;
                  email?: string;
                  name?: string;
                }>(token, {
                  pinnedIssuer: iss,
                  audience,
                  requiredScope: "setup.agent",
                  expectedType: ["agent_setup", "addon_activate"],
                })
              : null;
            if (payload) {
              return { ok: true, authMethod: "jwt", jwtIssuerUrl: iss };
            }
          } catch {
            // JWT verification failed — fall through to other auth methods
          }
        }
      }
    }
  } catch {
    // Not a valid JWT or issuer lookup failed — fall through
  }

  // Try 2: PROVISIONING_TOKEN — bootstrap-only (D9): before the pod has an
  // owner; afterwards a typed 403 PROVISIONING_TOKEN_RETIRED.
  const provisioningToken = process.env.PROVISIONING_TOKEN;
  if (provisioningToken && safeTokenEqual(token, provisioningToken)) {
    const refusal = await refuseProvisioningTokenAfterBootstrap(c);
    if (refusal) return { ok: false, response: refusal };
    return { ok: true, authMethod: "provisioning_token", jwtIssuerUrl };
  }

  // Try 3: Hub Protocol API key with `setup.agent` scope (generic provisioning scope).
  // Operator-grade only while the key's human is a pod admin
  // (`setupAgentKeyIsOperator`); otherwise it is just a key (Path 4).
  {
    const keyRecord = await apiKeyService.validateApiKey(token);
    if (keyRecord && (await setupAgentKeyIsOperator(keyRecord))) {
      return {
        ok: true,
        authMethod: "api_key",
        jwtIssuerUrl,
        callerKeyId: keyRecord.id,
      };
    }
    // Path 4: any human-owned `hub-protocol.write` key can mint a service key
    // owned by itself (the key's userId becomes the service key's owner).
    if (keyRecord?.isActive && keyRecord.scope.includes("hub-protocol.write")) {
      // A person's app sign-in token never mints keys: it is the person
      // inside ONE app, for 30 days — a key minted from it would outlive the
      // sign-in and the app's revocation (threat T1, app-person-token.ts).
      if (keyRecord.keyType === APP_PERSON_KEY_TYPE) {
        return {
          ok: false,
          response: c.json(
            {
              error:
                "An app sign-in cannot mint keys. Mint it from your own session or personal key.",
            },
            403
          ),
        };
      }
      // An AGENT key may not: the minted `service` key carries no linked human
      // and no agent shaping, so minting would launder the agent's attribution
      // into a key the governance membrane no longer reads as the agent's.
      // Is-agent comes from the ONE door (key principal's userType), never keyType.
      const identity = await resolveKeyIdentity(keyRecord);
      if (identity.isAgent) {
        return {
          ok: false,
          response: c.json(
            {
              error:
                "An agent key cannot mint a service key. Mint it with the human's session or personal access token.",
            },
            403
          ),
        };
      }
      return {
        ok: true,
        authMethod: "api_key_surface",
        jwtIssuerUrl,
        surfaceKeyUserId: keyRecord.userId,
        callerKeyId: keyRecord.id,
      };
    }
  }

  return {
    ok: false,
    response: c.json(
      {
        error:
          "Invalid credentials. Accepted: a trusted-issuer JWT, PROVISIONING_TOKEN, a Hub API key with `setup.agent` scope, or a human-owned `hub-protocol.write` key.",
      },
      401
    ),
  };
}

/** Keys one batch approval may carry — the one number pod-admin also reads. */
const PENDING_BATCH_MAX = PENDING_APPROVAL_BATCH_MAX;
/**
 * How many of an agent's OTHER connections one approval may switch off
 * (`alsoDisconnect`). Its own bound, not the batch size: the page lists every
 * live connection of the agent, which is unrelated to how many pending keys a
 * `synap init` files at once. Generous on purpose — it only bounds the body.
 */
const ALSO_DISCONNECT_MAX = 100;

/** Canonical uuid shape — anything else in `linkedUserId` is an email or name. */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function registerSetupRoutes(app: HubHono): void {
  app.post("/setup/agent", async (c) => {
    const flowId = randomUUID();
    // ── Auth: trusted-issuer JWT or Pod-local provisioning credential ────────
    const authHeader = c.req.header("authorization") ?? "";
    const token = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : null;

    if (!token) {
      return c.json({ error: "Missing Authorization header" }, 401);
    }

    let authenticated = false;
    let authMethod:
      "jwt" | "provisioning_token" | "api_key" | "api_key_surface" =
      "provisioning_token";
    let jwtIssuerUrl: string | null = null;

    // Try 1: generic issuer JWT verified against the Pod-local issuer registry.
    const adminUrl = `${process.env.PUBLIC_URL ?? ""}/admin/trusted-issuers`;
    try {
      const decoded = jwt.decode(token);
      if (decoded && typeof decoded === "object") {
        const rawIssuer = (decoded as Record<string, unknown>).iss;
        const iss =
          typeof rawIssuer === "string" ? normalizeIssuerUrl(rawIssuer) : null;
        if (iss && rawIssuer === iss) {
          const issuerSvc = new TrustedIssuerService();
          const issuer = await issuerSvc.getByUrl(iss);

          if (!issuer) {
            // Filed as pending only for a signed, addressed, rate-limited ask.
            const outcome = await requestTrustForUnknownIssuer({
              token,
              issuerUrl: iss,
              source: requestSource(c),
              requestedVia: "setup-agent",
              expectedTypes: ["agent_setup", "addon_activate"],
            });
            return unknownIssuerResponse(c, outcome, iss, adminUrl);
          }

          if (issuer.status === "pending") {
            return c.json(
              { code: "ISSUER_PENDING_APPROVAL", adminUrl, issuerUrl: iss },
              202
            );
          }

          if (issuer.status === "rejected" || issuer.status === "revoked") {
            return c.json(
              { error: "This issuer is not authorized on this pod." },
              403
            );
          }

          if (issuer.status === "approved") {
            if (!issuer.allowedScopes.includes("setup.agent")) {
              return c.json(
                { error: "This issuer is not authorized on this pod." },
                403
              );
            }

            try {
              // The ONE issuer door: approved + `setup.agent` + aud = this
              // pod + purpose + single-use jti (no audience = no JWT path).
              const audience = podAudience();
              const payload = audience
                ? await verifyTrustedIssuerJwt<{
                    type: string;
                    email?: string;
                    name?: string;
                  }>(token, {
                    pinnedIssuer: iss,
                    audience,
                    requiredScope: "setup.agent",
                    expectedType: ["agent_setup", "addon_activate"],
                  })
                : null;
              if (payload) {
                authenticated = true;
                authMethod = "jwt";
                jwtIssuerUrl = iss;
              }
            } catch {
              // JWT verification failed — fall through to other auth methods
            }
          }
        }
      }
    } catch {
      // Not a valid JWT or issuer lookup failed — fall through
    }

    // Try 2: PROVISIONING_TOKEN — bootstrap-only (D9): before the pod has an
    // owner; afterwards a typed 403 PROVISIONING_TOKEN_RETIRED.
    if (!authenticated) {
      const provisioningToken = process.env.PROVISIONING_TOKEN;
      if (provisioningToken && safeTokenEqual(token, provisioningToken)) {
        const refusal = await refuseProvisioningTokenAfterBootstrap(c);
        if (refusal) return refusal;
        authenticated = true;
        authMethod = "provisioning_token";
      }
    }

    // Try 3: Hub Protocol API key with `setup.agent` scope, held for a pod
    // admin. Any other holder falls to Path 4: it connects an AI for ITSELF
    // only (its body.linkedUserId is ignored) and mints no privileged scope.
    if (!authenticated) {
      const keyRecord = await apiKeyService.validateApiKey(token);
      if (keyRecord && (await setupAgentKeyIsOperator(keyRecord))) {
        authenticated = true;
        authMethod = "api_key";
      }
    }

    // Path 4: any hub-protocol.write key can self-provision a surface agent type.
    // Attribute to the HUMAN principal: if this is already an agent key, use
    // linkedUserId (the human it acts for); if human-owned PAT, userId is the human.
    // Human-owned = the key PRINCIPAL is not an agent (`!isAgent`, via the one
    // identity door `resolveKeyIdentity`) — NOT `linkedUserId == null`. A
    // pod-wide agent key also has no `linkedUserId`, so that check alone would
    // misclassify it as human-owned and let it mint arbitrary named agents.
    let surfaceAgentLinkedUserId: string | undefined;
    let surfaceKeyIsHumanOwned = false;
    let surfaceCallerKeyId: string | undefined;
    // D1: the computer the new agent runs on, from the CALLING key, never the
    // body: a computer's key registers its agents on itself; a person's own
    // key registers an agent with no computer (Q-D3).
    let surfaceHostUserId: string | null = null;
    // 0395: the OS user on that computer, from the calling COMPUTER key — its
    // instance is the seat's id and its label the seat (device mint). A key
    // from before seats names none: the agent is the seat-less one, as before.
    let surfaceHostSeat: string | null = null;
    if (!authenticated) {
      const keyRecord = await apiKeyService.validateApiKey(token);
      if (
        keyRecord?.isActive &&
        keyRecord.scope.includes("hub-protocol.write")
      ) {
        // A person's app sign-in token never connects an AI (see /setup/service).
        if (keyRecord.keyType === APP_PERSON_KEY_TYPE) {
          return c.json(
            {
              error:
                "An app sign-in cannot connect an AI. Connect it from your own session.",
            },
            403
          );
        }
        authenticated = true;
        authMethod = "api_key_surface";
        surfaceCallerKeyId = keyRecord.id;
        const identity = await resolveKeyIdentity(keyRecord);
        // Q-D1: an AI's own key never registers another AI: it could widen
        // its reach within its computer's grant with no person seeing it.
        // Only a computer's key, or a person's, connects an AI.
        if (identity.isAgent && identity.principal.kind !== "machine") {
          return c.json(
            {
              error:
                "An AI's key cannot connect another AI. Connect it with this computer's key (`synap init`) or from your own session.",
              code: "AGENT_KEY_CANNOT_REGISTER_AGENTS",
            },
            403
          );
        }
        surfaceKeyIsHumanOwned = !identity.isAgent;
        surfaceHostUserId = identity.principal.hostUserId;
        surfaceHostSeat =
          identity.principal.kind === "machine" && keyRecord.instanceId
            ? (keyRecord.instanceLabel ?? null)
            : null;
        surfaceAgentLinkedUserId =
          keyRecord.linkedUserId ?? keyRecord.userId ?? undefined;
      }
    }

    if (!authenticated) {
      return c.json(
        {
          error:
            "Invalid credentials. Accepted: a trusted-issuer JWT, PROVISIONING_TOKEN, or a Hub API key with `setup.agent` scope.",
        },
        401
      );
    }

    logger.info({ authMethod }, "setup/agent: authenticated");

    // ── Parse body ──────────────────────────────────────────────────────────────
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return c.json({ error: "Invalid request body" }, 400);
    }

    // REQUIRED — no server-side default. This endpoint is the real enforcement
    // point behind the TS wrappers (`auth-bootstrap/setup.ts`, `hub-rest-client/
    // setup.ts`), which now demand `agentType` at compile time. A silent
    // `"openclaw"` default here would re-open the "stale/foreign singleton"
    // hazard for any caller NOT going through those wrappers (curl, a foreign
    // SDK) — so a missing/blank `agentType` is a 400, never a guessed default.
    const agentType: string | null =
      typeof body.agentType === "string" && body.agentType.trim()
        ? body.agentType.trim()
        : null;
    if (!agentType) {
      return c.json(
        {
          error:
            "Missing required field `agentType`. Every agent-user must declare its type explicitly — it is no longer defaulted.",
        },
        400
      );
    }

    // OPTIONAL — the agent template `synap agents add` names (founder
    // decision D9). It is applied by the SAME approval that connects the
    // agent (below: carried on the `agent/connect` proposal), or at once when
    // no approval is needed; never a second step, never without the first.
    const connectTemplate: string | null =
      body.template === undefined || body.template === null
        ? null
        : (body.template as string);
    if (connectTemplate !== null) {
      const refusal = await checkConnectTemplate(connectTemplate, agentType);
      if (refusal) return c.json({ error: refusal }, 400);
    }
    // 0395 — the agent's DUTY, optional (0469, 30 Nov 2026): `role` a slug
    // of the pod's duty catalog ("crm-worker"); `roleLabel` the name an
    // older CLI sent beside the slug it derived from free text ("CRM
    // keeper" → `crm-keeper`), matched against the duties' names. NOT part
    // of the agent's identity (0530: one agent per program per computer):
    // the engine's agent on this computer and seat WEARS it, once its PERSON
    // decided (`wearDecidedRole`): asked by a key, it rides on the pending
    // connection's approval, or, for an agent already working here, on a
    // small `agent/wear_role` request (`services/agent-role-request.ts`);
    // asked by an operator credential, it is worn at once. The answer's
    // `role` says which. Omitted: nothing is worn. A value the pod does not
    // list is REFUSED with the list (D5): nothing is created from free text.
    const askedRole: string | null =
      typeof body.role === "string" && body.role.trim()
        ? body.role.trim()
        : null;
    const askedRoleLabel: string | null =
      typeof body.roleLabel === "string" && body.roleLabel.trim()
        ? body.roleLabel.trim()
        : null;
    if (askedRole !== null && !isAgentRoleSlug(askedRole)) {
      return c.json(
        {
          error:
            "Invalid `role` — a duty's slug: lowercase letters, digits and dashes (e.g. reviewer).",
        },
        400
      );
    }
    let duty: AgentDuty | null;
    try {
      duty = askedRole
        ? await resolveAgentDuty({ role: askedRole, label: askedRoleLabel })
        : null;
    } catch (err) {
      if (err instanceof UnknownAgentDutyError)
        return c.json(
          {
            error: err.message,
            code: UNKNOWN_AGENT_DUTY,
            duties: err.duties.map((d) => ({ slug: d.slug, label: d.label })),
          },
          400
        );
      throw err;
    }
    const requestedWorkspaceId: string | undefined =
      typeof body.workspaceId === "string" ? body.workspaceId : undefined;
    const linkedUserId: string | undefined =
      typeof body.linkedUserId === "string" && body.linkedUserId.trim()
        ? body.linkedUserId.trim()
        : undefined;
    // Optional per-runtime instance label. When set, concurrent instances of the
    // same agent coexist: the sibling-revoke and idempotency below scope to THIS
    // instance instead of the whole agent-user. Omitted → legacy single-key model.
    const instanceId: string | undefined =
      typeof body.instanceId === "string" && body.instanceId.trim()
        ? body.instanceId.trim()
        : undefined;
    // `mcp:` and `oauth:` instances are minted by /mcp/redeem and the OAuth
    // door only (review bf96d410, lane B): a key from this door never wears
    // one, so no reader can take it for theirs.
    if (instanceId && /^(?:mcp|oauth):/i.test(instanceId)) {
      return c.json(
        {
          error:
            "Invalid `instanceId` — `mcp:` and `oauth:` are kept for the Synap account and OAuth doors.",
        },
        400
      );
    }
    // The computer's human name for that instance ("devbox", "MacBook") —
    // what the approval page and the connection's name show. Display only:
    // the instance id, never this, decides what an approval replaces.
    const instanceLabel = normalizeInstanceLabel(body.instanceLabel);
    // OPT-IN — mint a POD-WIDE agent key (key.linkedUserId = null), governed as
    // its OWN agent-user principal rather than acting for a human. Default
    // false: absent/false keeps the fail-closed linked-human resolution below. A
    // creator (createdByUserId) is still resolved and required; only the key's
    // linked human is deliberately dropped.
    const podWide: boolean = body.podWide === true;
    // The MCP tool surface the new key LISTS (V1 D4). Omitted/null → the
    // door's default (a first key: `entry`; a re-mint keeps the agent's
    // surface); `builder` asks for every tool. Any other value is a caller
    // error, not a guess.
    const toolProfileParse = z
      .enum(API_KEY_TOOL_PROFILES)
      .nullish()
      .safeParse(body.toolProfile);
    if (!toolProfileParse.success) {
      return c.json(
        {
          error: `Invalid \`toolProfile\` — expected one of: ${API_KEY_TOOL_PROFILES.join(", ")}.`,
        },
        400
      );
    }
    const toolProfile: ApiKeyToolProfile | undefined =
      toolProfileParse.data ?? undefined;
    // None asked: an agent whose template names a starting surface (Hermes:
    // entry + read) gets it on its FIRST key; a re-mint keeps what its key
    // lists (`provisionSurfaceAgentKey`). Finding d812debd.
    const firstKeyToolSurface = toolProfile
      ? null
      : await loadTemplateToolSurface(agentType, connectTemplate);
    // A KEY never connects a live AI by itself: the new key is created
    // inactive and its owner approves it (`agent/connect`). `requireApproval`
    // in the body is no longer an opt-in for a key caller — it is the rule.
    const requireApproval: boolean = authMethod === "api_key_surface";
    // An ENGINE type: an AI program on a computer, one agent per computer
    // (decision 59c75aab): the harness of an installed agent template
    // (claude-code, codex, hermes, …), with SURFACE_AGENT_TYPES as the floor
    // for a pod without the catalog. Read only for a key caller.
    const engineTypes: ReadonlySet<string> =
      authMethod === "api_key_surface"
        ? await loadEngineAgentTypes()
        : new Set<string>();
    const isSurfaceType = engineTypes.has(agentType);
    // W3: a computer's key may ask to connect an AI AS THE PERSON (the CLI's
    // `--as-person`). It is still a pending key + an `agent/connect`
    // proposal, but one the person must approve with a proof of presence
    // (services/presence/gate.ts), and then a custom agent type is allowed
    // and the key keeps the agent's own limits rather than the computer's.
    // Never a pod-wide agent: it acts for the person. Only for a type no
    // template names: an engine type always takes the per-computer path, its
    // grant clipped to the computer's, whatever the caller asked (founder,
    // 2026-11-07: "this is not a personal custom agent, this is just hermes,
    // on my server").
    const asPerson: boolean =
      authMethod === "api_key_surface" &&
      body.asPerson === true &&
      !isSurfaceType;
    if (asPerson && podWide) {
      return c.json(
        {
          error: "A request made as the person never creates a pod-wide agent.",
          code: "AS_PERSON_NOT_POD_WIDE",
        },
        400
      );
    }

    // Surface-key path: an engine type is always allowed. Non-engine types
    // (twin, custom slug, assistant, …) are only allowed when the
    // authenticating key is human-owned (PAT: linkedUserId null) or the
    // request is made as the person (asPerson). Agent keys may only mint
    // further engine adjuncts — not arbitrary named agents.
    if (authMethod === "api_key_surface") {
      if (!isSurfaceType && !surfaceKeyIsHumanOwned && !asPerson) {
        return c.json(
          {
            error:
              "Agent keys may only provision surface agent types. " +
              "Named agents (non-surface agentType) require a human-owned hub-protocol.write key.",
            code: "SURFACE_AGENT_TYPE_REQUIRED",
            allowedSurfaceTypes: [...engineTypes].sort(),
          },
          400
        );
      }
    }

    // What a key connects is bounded by what the key may touch itself; a key
    // that may touch nothing connects nothing (checked before any mint, since
    // provisioning rotates the agent's sibling keys).
    let surfaceCallerGrants: LiveGrantScope[] = [];
    if (authMethod === "api_key_surface") {
      surfaceCallerGrants = await liveGrantsOfKey(surfaceCallerKeyId!);
      if (surfaceCallerGrants.length === 0) {
        return c.json(
          {
            error:
              "This key may touch nothing, so it cannot connect an AI. Connect it from your signed-in session instead.",
          },
          403
        );
      }
    }

    // The engine's name from the one registry ("Claude Code", never
    // "Claude-code"), the same the device flow names its agents with. A duty
    // never names the agent (founder, 30 Nov 2026): it shows beside it.
    const agentLabel = resolveServiceName(agentType);
    const shownLabel = duty ? `${duty.label} · ${agentLabel}` : agentLabel;

    try {
      // ── Resolve linkedUserId (human the agent acts for) ─────────────────────
      // - api_key_surface: always the human principal of the authenticating key
      //   (linkedUserId ?? userId). Caller body.linkedUserId is ignored here.
      // - Other auth (JWT / PROVISIONING_TOKEN / setup.agent key):
      //   explicit body.linkedUserId wins; single-human pods may default to that
      //   human; multi-human pods FAIL CLOSED without an explicit link (never
      //   warn-and-continue to oldest-human — that mis-attributes agents).
      // Agent user singleton is (createdByUserId × agentType), not pod-wide type.
      // ── linkedUserId accepts an EMAIL or NAME, not only a uuid ───────────
      // A uuid is the one identifier an operator does not have to hand; making
      // them go to psql for it is why this door was unusable on a multi-human
      // pod. Anything that is not a uuid is matched, case-insensitively, against
      // the humans' email then name. An ambiguous or unknown value is REFUSED
      // rather than resolved to a best guess: binding an agent to the wrong
      // human mis-attributes every write it later makes.
      //
      // ONLY for an operator credential (a pod admin's `setup.agent` key, the
      // Control Plane's JWT, the bootstrap PROVISIONING_TOKEN). A surface key's
      // body.linkedUserId is ignored below, so it is never looked up: the
      // lookup and its 409 candidate list (every human's id, email and name)
      // used to answer ANY `hub-protocol.write` key, an agent's included
      // (pre-launch audit F6, 2026-10-28).
      let resolvedLinkedUserId: string | undefined =
        authMethod === "api_key_surface" ? undefined : linkedUserId;
      if (
        typeof resolvedLinkedUserId === "string" &&
        resolvedLinkedUserId.trim() !== "" &&
        !UUID_RE.test(resolvedLinkedUserId.trim())
      ) {
        const needle = resolvedLinkedUserId.trim().toLowerCase();
        const candidates = await db.query.users.findMany({
          where: (u, { eq: eqFn }) => eqFn(u.userType, "human"),
          columns: { id: true, email: true, name: true },
          limit: 200,
        });
        const byEmail = candidates.filter(
          (u) => (u.email ?? "").toLowerCase() === needle
        );
        const byName = candidates.filter(
          (u) => (u.name ?? "").toLowerCase() === needle
        );
        const hits = byEmail.length > 0 ? byEmail : byName;

        if (hits.length !== 1) {
          return c.json(
            {
              error:
                hits.length === 0
                  ? `No human on this pod matches "${resolvedLinkedUserId}"`
                  : `"${resolvedLinkedUserId}" matches ${hits.length} humans — pass the id`,
              code: "LINKED_USER_UNRESOLVED",
              humans: candidates.map((h) => ({
                id: h.id,
                email: h.email,
                name: h.name ?? null,
              })),
            },
            409
          );
        }
        resolvedLinkedUserId = hits[0]!.id;
      }
      if (podWide) {
        // Pod-wide agent: the KEY carries NO linked human (governed as its own
        // agent-user principal). We still need a human CREATOR to attribute
        // the agent-user row + own the (creator × agentType) singleton — the
        // pod's owner, resolved below and passed as createdByUserId. Skip the
        // linked-human fail-closed guards; provisionSurfaceAgentKey({ podWide:
        // true }) forces linkedUserId null at the mint.
        resolvedLinkedUserId = undefined;
      } else if (authMethod === "api_key_surface") {
        resolvedLinkedUserId = surfaceAgentLinkedUserId;
      } else if (resolvedLinkedUserId === undefined) {
        const humans = await db.query.users.findMany({
          where: (u, { eq: eqFn }) => eqFn(u.userType, "human"),
          orderBy: (u, { asc }) => [asc(u.createdAt)],
          columns: { id: true, email: true, name: true },
          // Was `limit: 2` — enough to detect "more than one", but not enough to
          // TELL the caller who they are. The 409 now lists the candidates, so
          // the operator picks a human instead of going to psql for a UUID.
          limit: 25,
        });
        if (humans.length > 1) {
          // ── FAIL CLOSED: multi-human pod without explicit linkedUserId ────
          // JWT / agent / provisioning must name the human. Silently picking
          // the oldest human mis-attributes memory dual-writes and creator×type
          // singleton ownership on multi-user pods.
          logger.warn(
            { agentType, authMethod, humanCount: humans.length },
            "setup/agent: refusing auto-link on multi-human pod without linkedUserId"
          );
          return c.json(
            {
              error:
                "Multiple humans on this pod — pass an explicit linkedUserId",
              code: "LINKED_USER_REQUIRED",
              detail:
                "This pod has more than one human. Agent keys act on behalf of a specific " +
                "human (creator × agentType singleton). Pass body.linkedUserId to bind the " +
                "agent to the intended human. Single-human pods may omit it. " +
                "`linkedUserId` accepts the user's EMAIL or NAME as well as their id.",
              // The candidates, so the caller can choose without a database
              // query. Reachable only by operator-grade credentials (trusted
              // issuer JWT, PROVISIONING_TOKEN, a pod admin's `setup.agent`
              // key) — a surface key never gets here, it takes the
              // `api_key_surface` branch above.
              humans: humans.map((h) => ({
                id: h.id,
                email: h.email,
                name: h.name ?? null,
              })),
            },
            409
          );
        }
        if (humans[0]) {
          // Single-human pod: safe default to that human.
          resolvedLinkedUserId = humans[0].id;
        } else {
          // ── FAIL CLOSED: no human on this pod yet ──────────────────────────
          // With zero human rows, resolvedLinkedUserId stays undefined and the
          // key would be minted with `linkedUserId: null` (below) WITHOUT the
          // caller having opted into `podWide`. `resolveKeyIdentity`
          // (access/key-identity.ts) derives `effectiveUserId` as
          // `linkedUserId ?? userId` — with no linked human the agent's own
          // userId becomes the data floor, so it reads/writes as itself rather
          // than as a human's second brain, with no error and no signal — and
          // nothing repairs it once a human appears.
          //
          // Reachable via the PROVISIONING_TOKEN door during pod bootstrap,
          // which is exactly the window where no human exists yet.
          //
          // Failing closed is correct on the merits too: an agent key is minted
          // to act ON BEHALF OF a human, so "no human yet" is not a state in
          // which a meaningful agent key can exist.
          logger.error(
            { agentType, authMethod },
            "setup/agent: refusing to mint an agent key on a pod with no human " +
              "owner — a key with no linkedUserId would bypass governance permanently"
          );
          return c.json(
            {
              error: "Pod has no human owner yet",
              code: "NO_HUMAN_OWNER",
              detail:
                "An agent key must be linked to a human (it acts on their behalf, and that link is " +
                "what routes its writes through governance). Create the pod owner first, then " +
                "provision agents — or pass an explicit linkedUserId.",
            },
            409
          );
        }
      }

      // ── Find target workspace (optional — agent exists at pod level) ─────────
      // Workspace is NOT required for provisioning. The agent user and API key
      // are pod-wide resources; the agent holds no membership (it acts through
      // its person's). A workspaceId names the space it is set up for — no
      // silent fallback to agent-os or any-first-workspace.
      const ws = requestedWorkspaceId
        ? await db.query.workspaces.findFirst({
            where: (w, { eq }) => eq(w.id, requestedWorkspaceId),
          })
        : undefined;

      if (requestedWorkspaceId && !ws) {
        return c.json(
          { error: `Workspace ${requestedWorkspaceId} not found` },
          404
        );
      }

      // ── A KEY sets its AI up only for a space its person administers ──────
      // A key may name only a space whose owner or admin is the key's own
      // person, and that lies inside the key's live grant. Not a member: the
      // same 404 as a missing space, so an id never confirms a space exists.
      if (ws && authMethod === "api_key_surface") {
        const callerMembership = surfaceAgentLinkedUserId
          ? await db.query.workspaceMembers.findFirst({
              where: and(
                eq(workspaceMembers.userId, surfaceAgentLinkedUserId),
                eq(workspaceMembers.workspaceId, ws.id)
              ),
              columns: { role: true },
            })
          : undefined;
        if (!callerMembership) {
          return c.json(
            { error: `Workspace ${requestedWorkspaceId} not found` },
            404
          );
        }
        // The AI is set up for the WHOLE space, so only a scope that covers
        // it whole counts (`spacesCoveredWhole`): unpinned, or naming
        // it with no project or object pin. A pod-wide read (decision
        // e1b59d38 "B") covers none, nor does any scope pinned to projects or
        // objects (decision 51ad8d1e F3), nor the deny-all scope.
        const withinGrant = surfaceCallerGrants.some((g) => {
          const spaces = spacesCoveredWhole(g);
          return (
            spaces === "anywhere" || (spaces !== null && spaces.includes(ws.id))
          );
        });
        if (
          !["owner", "admin"].includes(callerMembership.role) ||
          !withinGrant
        ) {
          return c.json(
            {
              error:
                "Only an owner or admin of this space can add an AI to it, with a key that may touch the space. Connect it without a workspaceId, or ask an admin of the space.",
              code: "WORKSPACE_ADMIN_REQUIRED",
            },
            403
          );
        }
      }

      // ── Provision the agent Hub key via the ONE door ───────────────────────
      // Singleton is (createdByUserId × agentType) — per human creator, not
      // pod-wide by agentType alone. A pod-wide agent acts for nobody: the pod's
      // owner answers for it. No seat is written here, for the agent or for a
      // person: an agent acts through its person's.
      const agentCreatorId =
        resolvedLinkedUserId ??
        (podWide ? await resolvePodOwnerUserId() : null);

      // ── Optional extra scopes, subject to the SAME escalation rule ──────────
      // `/setup/agent` otherwise mints the fixed SETUP_AGENT_HUB_SCOPES bundle.
      // An operator tool sometimes needs one scope beyond it — `eve` needs
      // `providers.write` to administer AI providers — and the alternative
      // (adding it to the shared bundle) would hand a privileged scope to EVERY
      // agent, undoing the narrowing it exists to serve.
      //
      // The privileged subset is gated by the same predicate `/setup/service`
      // uses, keyed on the same weak credential. One rule, two doors — not a
      // second policy that can drift from the first.
      let extraScopes: ApiKeyScope[] = [];
      if (body.extraScopes !== undefined) {
        if (
          !Array.isArray(body.extraScopes) ||
          !body.extraScopes.every((x: unknown) => typeof x === "string")
        ) {
          return c.json(
            { error: "extraScopes must be an array of strings" },
            400
          );
        }
        const invalid = (body.extraScopes as string[]).filter(
          (x) => !isValidScope(x)
        );
        if (invalid.length > 0) {
          return c.json(
            { error: `Invalid scope(s): ${invalid.join(", ")}` },
            400
          );
        }
        const requested = body.extraScopes as ApiKeyScope[];
        if (authMethod === "api_key_surface") {
          const privileged = requested.filter((x) => isPrivilegedMintScope(x));
          if (privileged.length > 0) {
            logger.warn(
              { flowId, privileged },
              "setup/agent: refused privileged scope grant from a surface key"
            );
            return c.json(
              {
                error:
                  `Cannot grant privileged scope(s) with a surface key: ${privileged.join(", ")}. ` +
                  `Use a trusted-issuer JWT, the PROVISIONING_TOKEN, or a key holding \`setup.agent\`.`,
              },
              403
            );
          }
        }
        extraScopes = requested;
      }

      const provisioned = await provisionSurfaceAgentKey({
        agentType,
        // Union, deduped — never a replacement, so a caller cannot NARROW the
        // agent bundle here and mint a key that silently lacks what the surface
        // needs to function.
        ...(extraScopes.length > 0
          ? {
              scopes: Array.from(
                new Set([...SETUP_AGENT_HUB_SCOPES, ...extraScopes])
              ) as ApiKeyScope[],
            }
          : {}),
        createdByUserId: agentCreatorId,
        linkedUserId: resolvedLinkedUserId ?? agentCreatorId,
        // A computer's key: "<type> on <computer>", so its grant is clipped
        // to the computer's and revoking the computer revokes it. Every other
        // door (issuer JWT, PROVISIONING_TOKEN, a person's key): no computer.
        hostUserId: surfaceHostUserId,
        hostSeat: surfaceHostSeat,
        // OPT-IN pod-wide: forces the minted key's linkedUserId to null (governed
        // as the agent-user's own principal). Ignored when false.
        podWide,
        instanceId,
        instanceLabel,
        agentLabel,
        ...(toolProfile ? { toolProfile } : {}),
        ...(firstKeyToolSurface ? { firstKeyToolSurface } : {}),
        // Only the surface-key path provisions a genuine local CLI adjunct
        // (claude-code / codex / cursor). NEVER for jwt/issuer (cloud) agents:
        // an agentCommand on the row makes the renderer try to launch a local
        // terminal, which is wrong for a remote agent.
        ensureRegistryRow: authMethod === "api_key_surface",
        agentDescription: `${shownLabel} — external agent (${authMethod === "jwt" ? "issuer-managed" : "Pod-local"} setup)`,
        keyName: `${shownLabel} Hub Key`,
        keyDescription: `Hub Protocol auth token for ${shownLabel} agent — created via ${authMethod === "jwt" ? "issuer-managed" : "Pod-local"} setup`,
        hubId: jwtIssuerUrl
          ? integrationHubIdFromIssuerUrl(jwtIssuerUrl)
          : undefined,
        // Idempotent path: skip revoke+mint
        // if a valid (non-revoked) key already exists for THIS instance.
        // A role asked by a key for this instance is always asked this way
        // (0530): an agent already working here is asked to wear it, never
        // re-keyed — an older CLI that asks without `idempotent` would
        // otherwise file a key whose approval replaces the working one.
        idempotent:
          body.idempotent === true ||
          (requireApproval && duty !== null && instanceId !== undefined),
        // A pending key revokes the agent's other live keys only once its
        // owner approves it (agent/connect), never at filing.
        pendingApproval: requireApproval,
        logger,
      });

      const agentUserId = provisioned.agentUserId;
      // The role asked, given only on the person's decision (0530). An
      // operator credential (an issuer JWT, the provisioning token, or a
      // `setup.agent` key held for a pod admin) is that decision: worn now
      // (its default brings its skills as the `duty` preset). A key asks:
      // below.
      const wornNow = async (): Promise<AgentRoleAnswer | undefined> => {
        // Never a key's ask (tripwire `personality-writes-person-only`).
        if (!duty || requireApproval) return undefined;
        const worn = await wearDecidedRole({
          agentUserId,
          role: duty.slug,
          logger,
        });
        return {
          slug: duty.slug,
          label: duty.label,
          state:
            worn === "default" || worn === "also"
              ? "worn"
              : worn === "already"
                ? "already"
                : "not_wearable",
        };
      };

      if (provisioned.alreadyValid) {
        // An agent already working here with this instance's key: a key's
        // role is a request its person approves, never worn by the key.
        const roleAnswer = !duty
          ? undefined
          : requireApproval
            ? await requestAgentRole({
                agentUserId,
                ownerUserId: agentCreatorId!,
                duty,
                askedBy: "computer",
              })
            : await wornNow();
        // An older CLI asks a role without `idempotent` and reads an answer
        // with no key as a server error: it is told plainly to update, and
        // where the role it asked for waits.
        if (roleAnswer && requireApproval && body.idempotent !== true)
          return c.json(
            {
              error: `Update the Synap CLI (npm i -g @synap-core/cli): ${agentLabel} on this computer already works, so it is not connected again. ${
                roleAnswer.state === "proposed"
                  ? `The role was asked of it: approve it at ${roleAnswer.reviewUrl ?? "your pod's review page"}.`
                  : roleAnswer.state === "already"
                    ? `It already is ${roleAnswer.label ?? roleAnswer.slug}.`
                    : `It cannot be ${roleAnswer.label ?? roleAnswer.slug}: nothing changed.`
              }`,
              code: AGENT_ROLE_NEEDS_NEWER_CLI,
              agentUserId,
              role: roleAnswer,
            },
            409
          );
        return c.json({
          agentUserId,
          workspaceId: ws?.id ?? null,
          alreadyValid: true,
          ...(roleAnswer ? { role: roleAnswer } : {}),
        });
      }

      const { registration, apiKey, plainKey } = provisioned;

      // The new key's grant (the agent's own limits) cut down to the calling
      // key's live grants — a key never hands on more than it may touch.
      // Asked AS THE PERSON (W3): not cut — the person approves it with a
      // proof of presence, and approval is what activates the key.
      if (authMethod === "api_key_surface" && !asPerson) {
        const keyEndsAt = apiKey.expiresAt ?? null;
        const bounded = scopesWithinLive(
          await liveGrantsOfKey(apiKey.id),
          surfaceCallerGrants,
          keyEndsAt
        );
        const grantedBy = resolvedLinkedUserId ?? agentCreatorId!;
        if (bounded.length === 0) {
          await revokeApiKeys(db, {
            where: eq(apiKeys.id, apiKey.id),
            reason: "Nothing it may do is within the connecting key — revoked",
          });
          return c.json(
            {
              error:
                "Nothing this AI may do is within what this key may touch, so it cannot connect it.",
            },
            403
          );
        }
        await attachGrantsOrRevoke({
          apiKeyId: apiKey.id,
          principalUserId: agentUserId,
          onBehalfOf: grantedBy,
          grants: bounded,
          expiresAt: keyEndsAt,
          createdBy: grantedBy,
        });
      }
      const registrationTrace = toRegistrationTrace(flowId, registration);
      if (registration.outcome !== "CONNECTED_VERIFIED") {
        logger.error(
          {
            flowId,
            agentUserId,
            agentType,
            authMethod,
            verificationError: registration.verificationError,
          },
          "setup/agent: key minted but verification failed"
        );
        return c.json(
          {
            error: "Key minted but verification failed",
            code: "KEY_MINTED_BUT_VERIFICATION_FAILED",
            registration: registrationTrace,
          },
          500
        );
      }

      logger.info(
        {
          agentUserId,
          keyId: apiKey.id,
          workspaceId: ws?.id ?? null,
          agentType,
          authMethod,
          registration: registrationTrace,
        },
        "setup/agent: Hub API key created"
      );

      if (requireApproval) {
        // Mark the key inactive until the human owner approves it at the review URL.
        // CLI holds the plainKey in memory; writes it only after approval confirmed.
        await db
          .update(apiKeys)
          .set({ isActive: false })
          .where(eq(apiKeys.id, apiKey.id));
        // The mint's self-verify cached the key as valid; without this drop
        // the pending key answers for the cache's 30s (seen live 2026-10-11).
        apiKeyService.invalidateVerificationCache();
        // Approving an AI is a proposal (`agent/connect`): the person decides
        // on Relay's card or on the pod-admin page — one approval either way.
        // A key whose request cannot be filed must not linger: it is revoked.
        let pendingProposalId: string;
        try {
          ({ proposalId: pendingProposalId } = await fileAgentConnectProposal({
            keyId: apiKey.id,
            agentUserId,
            ownerUserId: resolvedLinkedUserId ?? agentCreatorId!,
            agentName: shownLabel,
            agentType,
            instanceId,
            expiresAt: apiKey.expiresAt ?? null,
            template: connectTemplate,
            // The role asked rides on this approval (0530): worn when the
            // person approves the connection, never at filing.
            role: duty ? askedAgentRoleOf(duty) : null,
            // The computer the audit names ("requested from …"): the
            // filing key's own machine record, never this request's body.
            asPerson: asPerson ? { instanceLabel: surfaceHostSeat } : null,
          }));
        } catch (err) {
          await revokeApiKeys(db, {
            where: eq(apiKeys.id, apiKey.id),
            reason: "Connection request could not be filed — key revoked",
          });
          throw err;
        }
        const reviewUrl = approvalPageUrl(c.req.url, apiKey.id, agentType);
        return c.json({
          agentUserId,
          workspaceId: ws?.id ?? null,
          hubApiKey: plainKey,
          pendingToken: apiKey.id,
          pendingProposalId,
          reviewUrl,
          requiresApproval: true,
          registration: registrationTrace,
          ...(duty
            ? {
                role: {
                  slug: duty.slug,
                  label: duty.label,
                  state: "on_approval",
                } satisfies AgentRoleAnswer,
              }
            : {}),
        });
      }

      // No approval to wait on (a person's own key, an issuer, the
      // provisioning token): the template applies now.
      if (connectTemplate)
        await linkAgentToTemplate(agentUserId, connectTemplate);
      const roleAnswer = await wornNow();

      return c.json({
        agentUserId,
        workspaceId: ws?.id ?? null,
        hubApiKey: plainKey,
        keyId: apiKey.id,
        registration: registrationTrace,
        ...(roleAnswer ? { role: roleAnswer } : {}),
      });
    } catch (err) {
      // provisionSurfaceAgentKey throws code NO_HUMAN_OWNER when creator missing
      if (
        err &&
        typeof err === "object" &&
        (err as { code?: string }).code === "NO_HUMAN_OWNER"
      ) {
        return c.json(
          {
            error: "Pod has no human owner yet",
            code: "NO_HUMAN_OWNER",
            detail:
              "An agent key must be linked to a human creator (singleton is creator × agentType).",
          },
          409
        );
      }
      logger.error({ err, agentType, flowId }, "setup/agent: failed");
      return c.json(
        { error: "Internal server error", flowId },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * POST /setup/service — mint a product-neutral `service` identity.
   *
   * Parallel to /setup/agent but WITHOUT any agent shaping: no `agentType`, no
   * synthetic agent user, no forced scope bundle, no sibling revocation. The
   * minted key is owned directly by a human (the pod owner, or a caller-named
   * human via `linkedUserId`) and authenticates AS that owner — writes are
   * operator-direct (whitelisted verbs apply direct; destructive/non-whitelisted
   * still auto-queue as proposals via the existing governance gate).
   *
   * Body: { workspaceId: string, scopes?: string[], name?: string, linkedUserId?: string }
   * Returns: { serviceKey, keyId, workspaceId, scopes, keyType: "service" }
   */
  app.post("/setup/service", async (c) => {
    const flowId = randomUUID();

    // ── Auth: same gate as /setup/agent (JWT / provisioning token / API key) ──
    const auth = await authenticateServiceSetupRequest(c);
    if (!auth.ok) return auth.response;
    logger.info(
      { authMethod: auth.authMethod },
      "setup/service: authenticated"
    );

    // ── Parse body ────────────────────────────────────────────────────────────
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const workspaceId: string | undefined =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : undefined;
    if (!workspaceId) {
      return c.json({ error: "workspaceId is required" }, 400);
    }

    const name: string =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim()
        : "Service Key";

    // body.linkedUserId NAMES the owning human (→ the key's `userId`). It is NOT
    // written to the key's `linkedUserId` column — that stays NULL so no agent
    // remap fires (createAndVerifyServiceKey forces it null).
    const namedOwnerUserId: string | undefined =
      typeof body.linkedUserId === "string" && body.linkedUserId.trim()
        ? body.linkedUserId.trim()
        : undefined;

    // ── W1: optional grant (pinned to this workspace) + lifetime ─────────────
    // Lifetime: omitted → 90 days, a number → that many, null → never.
    const parsedGrant =
      body.grant === undefined
        ? undefined
        : GrantInputSchema.omit({ workspaceIds: true }).safeParse(body.grant);
    if (parsedGrant && !parsedGrant.success) {
      return c.json(
        { error: "Invalid grant", details: parsedGrant.error.issues },
        400
      );
    }
    const grant = parsedGrant?.data;
    try {
      assertGrantInput(grant);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
    const parsedTtl = ExpiresInDaysSchema.safeParse(body.expiresInDays);
    if (!parsedTtl.success) {
      return c.json(
        {
          error:
            "expiresInDays must be a whole number of days (1–36500) or null",
        },
        400
      );
    }
    const expiresAt = resolveKeyExpiry(parsedTtl.data);

    // ── Scopes: caller-declared, validated; default MINIMAL (never the agent bundle) ──
    let scopes: ApiKeyScope[];
    if (body.scopes === undefined) {
      scopes = ["hub-protocol.read"];
    } else if (
      Array.isArray(body.scopes) &&
      body.scopes.every((s: unknown) => typeof s === "string")
    ) {
      const invalid = (body.scopes as string[]).filter((s) => !isValidScope(s));
      if (invalid.length > 0) {
        return c.json(
          {
            error: `Invalid scope(s): ${invalid.join(", ")}. Valid scopes: ${API_KEY_SCOPES.join(", ")}`,
          },
          400
        );
      }
      scopes =
        body.scopes.length > 0
          ? (body.scopes as ApiKeyScope[])
          : ["hub-protocol.read"];
    } else {
      return c.json({ error: "scopes must be an array of strings" }, 400);
    }

    // ── NO PRIVILEGE ESCALATION BY MINTING ────────────────────────────────────
    // This door accepts ANY active `hub-protocol.write` key (auth Path 4) — the
    // scope every agent key carries. Scopes here are CALLER-DECLARED and were
    // previously validated only for spelling, so an agent could mint itself a
    // key bearing a privileged scope and walk through a door its own key was
    // deliberately not allowed to open. Narrowing `POST /ai-providers` to
    // `providers.write` is worth nothing without this check: the scope and this
    // rule are ONE mechanism.
    //
    // Operator-grade credentials (trusted-issuer JWT, PROVISIONING_TOKEN, or a
    // key already holding `setup.agent`) may still mint these — that is the
    // legitimate provisioning path, e.g. granting the `eve` CLI its
    // `providers.write`.
    if (auth.authMethod === "api_key_surface") {
      const privileged = scopes.filter((s) => isPrivilegedMintScope(s));
      if (privileged.length > 0) {
        logger.warn(
          { flowId, privileged },
          "setup/service: refused privileged scope mint from a surface key"
        );
        return c.json(
          {
            error:
              `Cannot mint privileged scope(s) with a surface key: ${privileged.join(", ")}. ` +
              `These confer authority beyond ordinary data access, so they require a trusted-issuer JWT, ` +
              `the PROVISIONING_TOKEN, or a key that already holds \`setup.agent\`.`,
          },
          403
        );
      }
    }

    try {
      // ── Verify the workspace exists ────────────────────────────────────────
      const ws = await db.query.workspaces.findFirst({
        where: (w, { eq: eqFn }) => eqFn(w.id, workspaceId),
        columns: { id: true },
      });
      if (!ws) {
        return c.json({ error: `Workspace ${workspaceId} not found` }, 404);
      }

      // ── A KEY mints only within its own live grants ────────────────────────
      // No grant asked for → a copy of the caller's grants in this space; one
      // asked for → it must sit inside them, ending no later. A key that may
      // touch nothing mints nothing.
      let grantEndsAt = expiresAt;
      let callerCopy: ReturnType<typeof scopesWithinLive> | null = null;
      if (auth.callerKeyId) {
        const live = await liveGrantsOfKey(auth.callerKeyId);
        if (live.length === 0) {
          return c.json(
            {
              error:
                "This key may touch nothing, so it cannot mint another key.",
            },
            403
          );
        }
        if (grant) {
          const within = grantWithinLive(
            { ...grant, workspaceIds: [ws.id] },
            live
          );
          if (!within) {
            return c.json(
              {
                error:
                  "That grant reaches beyond what this key may touch itself. Ask for less, or mint it from your signed-in session.",
              },
              403
            );
          }
          grantEndsAt = earlierEnd(expiresAt, within.endsAt);
        } else {
          callerCopy = scopesWithinLive(
            [{ permissions: ["*"], workspaceIds: [ws.id] }],
            live,
            expiresAt
          );
          if (callerCopy.length === 0) {
            return c.json(
              {
                error:
                  "This key may not touch that space, so it cannot mint a key for it.",
              },
              403
            );
          }
        }
      }

      // ── Resolve the owning human ───────────────────────────────────────────
      // Priority: an explicit surface-key caller owns the key it mints; else a
      // caller-named human (body.linkedUserId); else the pod owner.
      let ownerUserId: string | null = null;
      if (auth.authMethod === "api_key_surface" && auth.surfaceKeyUserId) {
        ownerUserId = auth.surfaceKeyUserId;
      } else if (namedOwnerUserId) {
        const named = await db.query.users.findFirst({
          where: eq(users.id, namedOwnerUserId),
          columns: { id: true, userType: true },
        });
        if (!named) {
          return c.json(
            { error: `linkedUserId ${namedOwnerUserId} is not a known user` },
            400
          );
        }
        ownerUserId = named.id;
      } else {
        const humanUser = await db.query.users.findFirst({
          where: (u, { eq: eqFn }) => eqFn(u.userType, "human"),
          columns: { id: true },
        });
        ownerUserId = humanUser?.id ?? null;
      }

      if (!ownerUserId) {
        return c.json(
          { error: "Could not resolve an owning user for the service key" },
          400
        );
      }

      // ── Owner must be a member of the bound workspace ──────────────────────
      const membership = await db.query.workspaceMembers.findFirst({
        where: and(
          eq(workspaceMembers.userId, ownerUserId),
          eq(workspaceMembers.workspaceId, ws.id)
        ),
        columns: { id: true },
      });
      if (!membership) {
        return c.json(
          {
            error: `User ${ownerUserId} is not a member of workspace ${workspaceId}`,
          },
          403
        );
      }

      // ── Mint the service key — NO sibling revocation (K1 fix) ──────────────
      // The key and its `apiKey.create` fact commit together.
      const keys = owingKeyStore(ws.id);
      const registration = await createAndVerifyServiceKey(
        keys.store,
        {
          keyName: name,
          scope: scopes,
          userId: ownerUserId,
          workspaceId: ws.id,
          expiresAt: expiresAt ?? undefined,
          description: `Product-neutral service key for workspace ${ws.id} — created via ${auth.authMethod}`,
        },
        ownerUserId,
        ownerUserId
      );
      await keys.deliver(ownerUserId);
      const registrationTrace = toRegistrationTrace(flowId, registration);
      const { apiKey, plainKey } = registration;

      // Attach before the key is handed out; a failure revokes the key. No
      // grant asked for = the caller key's own grants here, or (operator
      // credential) the owner's full reach, explicit (deny by default).
      if (grant) {
        await attachGrantOrRevoke({
          apiKeyId: apiKey.id,
          principalUserId: ownerUserId,
          onBehalfOf: ownerUserId,
          grant: { ...grant, workspaceIds: [ws.id] },
          expiresAt: grantEndsAt,
          createdBy: ownerUserId,
        });
      } else if (callerCopy) {
        await attachGrantsOrRevoke({
          apiKeyId: apiKey.id,
          principalUserId: ownerUserId,
          onBehalfOf: ownerUserId,
          grants: callerCopy,
          expiresAt,
          createdBy: ownerUserId,
        });
      } else {
        await attachFullAccessGrant({
          apiKeyId: apiKey.id,
          principalUserId: ownerUserId,
          onBehalfOf: ownerUserId,
          expiresAt,
          createdBy: ownerUserId,
        });
      }

      if (registration.outcome !== "CONNECTED_VERIFIED") {
        logger.error(
          {
            flowId,
            ownerUserId,
            workspaceId: ws.id,
            authMethod: auth.authMethod,
            verificationError: registration.verificationError,
          },
          "setup/service: key minted but verification failed"
        );
        return c.json(
          {
            error: "Key minted but verification failed",
            code: "KEY_MINTED_BUT_VERIFICATION_FAILED",
            registration: registrationTrace,
          },
          500
        );
      }

      logger.info(
        {
          ownerUserId,
          keyId: apiKey.id,
          workspaceId: ws.id,
          authMethod: auth.authMethod,
          registration: registrationTrace,
        },
        "setup/service: service key created"
      );

      return c.json({
        serviceKey: plainKey,
        keyId: apiKey.id,
        workspaceId: ws.id,
        scopes,
        keyType: "service" as const,
        expiresAt: expiresAt ? expiresAt.toISOString() : null,
        ...(grant ? { grant: { ...grant, workspaceIds: [ws.id] } } : {}),
        registration: registrationTrace,
      });
    } catch (err) {
      logger.error({ err, flowId }, "setup/service: failed");
      return c.json(
        { error: "Internal server error", flowId },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  /**
   * Provision an external-service user identity against a parent Hub API key.
   *
   * Mode 1 (header-based): Just call this to pre-provision the mapping.
   *   External service sends X-External-User-Id header on each request.
   *
   * Mode 2 (sub-token): Pass mintSubToken: true.
   *   Returns a one-time plaintext token. Store it per external user.
   *   Use that token directly for all subsequent API calls — no header needed.
   *
   * Idempotent: same (parentKeyId, externalUserId) always returns the same mapping.
   * The token is only returned in plaintext on first mint; subsequent calls return
   * the mapping ID only (retrieve the token from your own storage).
   */
  app.post("/setup/external-user", async (c) => {
    const stale = refuseStaleDeviceSession(c);
    if (stale) return stale;
    if (!isSubTokenFeatureEnabled()) {
      return c.json(
        {
          error:
            "Per-user sub-token system is disabled on this pod. Set HUB_PROTOCOL_SUB_TOKENS=true to enable.",
        },
        404
      );
    }

    const scopes = (c.get("scopes") as string[] | undefined) ?? [];
    if (
      !scopes.includes("hub-protocol.write") &&
      !scopes.includes("hub-protocol.admin")
    ) {
      return c.json({ error: "Missing scope: hub-protocol.write" }, 403);
    }

    // We need the parent key ID. The middleware only stashes `parentKeyId`
    // when an X-External-User-Id header was forwarded — for the bare
    // /setup/external-user call there's no header, so we recover the parent
    // key ID from the bearer directly. Re-validating the token here is cheap
    // (bcrypt compare is cached at the OS level for a hot key) and keeps the
    // route self-contained.
    const authHeader = c.req.header("authorization") ?? "";
    const token = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : null;
    if (!token) {
      return c.json({ error: "Missing bearer token" }, 401);
    }
    const keyRecord = await apiKeyService.validateApiKey(token);
    if (!keyRecord || !keyRecord.isActive) {
      return c.json({ error: "Invalid or inactive API key" }, 401);
    }
    // A person's app sign-in token never mints (see /setup/service).
    if (keyRecord.keyType === APP_PERSON_KEY_TYPE) {
      return c.json(
        { error: "An app sign-in cannot provision external users." },
        403
      );
    }
    // Prevent grandchild token minting: sub-tokens (depth≥1) cannot mint further sub-tokens.
    if (keyRecord.parentKeyId !== null && keyRecord.parentKeyId !== undefined) {
      return c.json(
        {
          error:
            "Sub-tokens cannot mint child tokens. Use the root API key to provision external users.",
        },
        403
      );
    }
    const effectiveParentKeyId = keyRecord.id;
    /**
     * Where the user has a seat, for the answer: the spaces just given, or, for
     * a user made before, the key's own space. A key of no space says nothing
     * about a user made before.
     */
    const seatsOf = async (user: {
      synapUserId: string;
      seatedIn?: string[];
    }): Promise<{
      spaces?: Array<{ id: string; name: string }>;
      note?: string;
    }> => {
      const own = keyRecord.workspaceId;
      const ids =
        user.seatedIn ??
        (own
          ? (await getWorkspaceRole(user.synapUserId, own))
            ? [own]
            : []
          : null);
      if (!ids) return {};
      if (ids.length === 0)
        return {
          spaces: [],
          note:
            "This user has no seat in a space yet. Use a key made for one space, " +
            "held by an owner or admin of it, or invite the person to a space.",
        };
      return {
        spaces: await db
          .select({ id: workspaces.id, name: workspaces.name })
          .from(workspaces)
          .where(inArray(workspaces.id, ids)),
      };
    };

    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const externalUserId =
      typeof body.externalUserId === "string" ? body.externalUserId.trim() : "";
    if (!externalUserId) {
      return c.json({ error: "externalUserId is required" }, 400);
    }

    const wantsSubToken = body.mintSubToken === true;

    const name =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim()
        : undefined;
    const email =
      typeof body.email === "string" && body.email.trim()
        ? body.email.trim()
        : undefined;
    // Optional caller-supplied narrower scopes (least-privilege). When
    // omitted, the child inherits the parent's scopes verbatim.
    const requestedScopesRaw = Array.isArray(body.scopes) ? body.scopes : [];
    const requestedScopes = requestedScopesRaw.filter(
      (s: unknown): s is ApiKeyScope => typeof s === "string"
    ) as ApiKeyScope[];

    // ── Mode 2 — mint a real child API key bound to (parent, external user).
    if (wantsSubToken) {
      // 1. Resolve / create the mapping FIRST so we have a synapUserId to
      //    bind the child key to. The mapping row is the canonical link
      //    between the parent and the external user; the child key just
      //    rides on top of it.
      const mapping = await resolveExternalUserMapping(
        effectiveParentKeyId,
        externalUserId,
        {
          parentOwnerUserId: keyRecord.userId,
          seatWorkspaceId: keyRecord.workspaceId,
          source: "setup/external-user",
          displayName: name,
          email,
        }
      );

      if (!mapping) {
        return c.json(
          { error: "Failed to resolve external user mapping" },
          500
        );
      }

      // Read before the mint: the token below is shown once.
      const seats = await seatsOf(mapping);

      // 2. Idempotent re-mint: if the mapping already has a child key,
      //    return its id WITHOUT a fresh plaintext. The plaintext is
      //    one-shot and only ever returned on first mint — caller is
      //    responsible for persisting it then. Returning `reused: true`
      //    so the caller knows not to expect a `subToken` field.
      const existingMapping = await lookupExternalUserMapping(
        effectiveParentKeyId,
        externalUserId
      );
      if (existingMapping?.childApiKeyId) {
        return c.json({
          synapUserId: mapping.synapUserId,
          externalUserId,
          mappingId: mapping.mappingId,
          subTokenId: existingMapping.childApiKeyId,
          reused: true,
          ...seats,
          warning:
            "A sub-token was already minted for this mapping. Plaintext is " +
            "only returned on first mint — if it was lost, revoke the existing " +
            "child key (DELETE on api_keys) and re-call this endpoint.",
        });
      }

      // 3. The child's grant is the parent's live grant set — a key never
      //    hands on more than it may touch, nor for longer. A parent that may
      //    touch nothing has nothing to hand on.
      const parentGrants = await liveGrantsOfKey(keyRecord.id);
      if (parentGrants.length === 0) {
        return c.json(
          {
            error: "This key may touch nothing, so it cannot mint a sub-token.",
          },
          403
        );
      }

      // 4. Mint the child key. Inherits parent's scopes by default, or the
      //    caller can request narrower scopes for least-privilege. Wider
      //    scopes than the parent are rejected by generateApiKey().
      let child: { key: string; keyId: string };
      try {
        child = await apiKeyService.generateApiKey(
          mapping.synapUserId,
          `external:${externalUserId}`,
          requestedScopes, // empty array → inherit parent's scopes
          undefined, // hubId inherited from parent inside generateApiKey
          undefined, // expiresInDays — children expire when the parent does (cascade)
          effectiveParentKeyId
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "unknown error";
        // Most likely cause: caller asked for scopes wider than parent.
        // Rest of the surface is auth/active-state which we already
        // guarded above — surface the message verbatim, it's safe.
        return c.json({ error: `Sub-token mint failed: ${msg}` }, 400);
      }

      // Each copied grant keeps its own end, capped by the child key's.
      const childRow = await db.query.apiKeys.findFirst({
        where: eq(apiKeys.id, child.keyId),
        columns: { expiresAt: true },
      });
      const childEndsAt = childRow?.expiresAt ?? null;
      await attachGrantsOrRevoke({
        apiKeyId: child.keyId,
        principalUserId: mapping.synapUserId,
        onBehalfOf: mapping.synapUserId,
        grants: scopesWithinLive(
          [{ permissions: ["*"] }],
          parentGrants,
          childEndsAt
        ),
        expiresAt: childEndsAt,
        createdBy: keyRecord.userId,
      });

      // 5. Link the child key id back onto the mapping row so future
      //    /setup/external-user calls hit the idempotent path above.
      await db
        .update(apiKeyExternalUsers)
        .set({ childApiKeyId: child.keyId })
        .where(eq(apiKeyExternalUsers.id, mapping.mappingId));

      // 6. Return the plaintext ONCE. Caller MUST persist it now — it
      //    cannot be recovered later.
      return c.json({
        synapUserId: mapping.synapUserId,
        externalUserId,
        mappingId: mapping.mappingId,
        subTokenId: child.keyId,
        subToken: child.key,
        reused: false,
        created: mapping.created,
        ...seats,
        warning:
          "Plaintext sub-token is returned ONCE. Store it securely now — it " +
          "cannot be retrieved later. Subsequent calls return only the id.",
      });
    }

    // ── Mode 1 (header-based remap) — just provision the mapping ───────────

    // Idempotent: if a mapping already exists, return it.
    const existing = await lookupExternalUserMapping(
      effectiveParentKeyId,
      externalUserId
    );
    if (existing) {
      return c.json({
        synapUserId: existing.synapUserId,
        externalUserId: existing.externalUserId,
        created: false,
        ...(await seatsOf(existing)),
        mapping: {
          id: existing.id,
          parentKeyId: existing.parentApiKeyId,
          childApiKeyId: existing.childApiKeyId,
          createdAt: existing.createdAt,
        },
      });
    }

    const mapping = await resolveExternalUserMapping(
      effectiveParentKeyId,
      externalUserId,
      {
        parentOwnerUserId: keyRecord.userId,
        seatWorkspaceId: keyRecord.workspaceId,
        source: "setup/external-user",
        displayName: name,
        email,
      }
    );

    if (!mapping) {
      return c.json(
        { error: "Failed to provision external user mapping" },
        500
      );
    }

    return c.json({
      synapUserId: mapping.synapUserId,
      externalUserId,
      created: mapping.created,
      ...(await seatsOf(mapping)),
      mapping: {
        id: mapping.mappingId,
        parentKeyId: effectiveParentKeyId,
        childApiKeyId: null,
      },
    });
  });

  // ── GET /setup/status ──────────────────────────────────────────────────────
  //
  // No auth required, so the CLI, eve and the setup page can tell whether the
  // pod is bootstrapped. Being public, it answers ONLY what such a client
  // needs: `needsSetup`, `hasAdmin` and the invariant's `healthy` + `kind`.
  // Never an email, a name, an id, a count or error text: pod hostnames are
  // public (Certificate Transparency), and this door used to hand anyone the
  // owner's email ("pod-admin owned by <email>") and the workspace count
  // (pre-launch audit F3, 2026-10-28). The invariant's `reason` goes to the
  // server log, where an operator reads it.
  app.get("/setup/status", async (c) => {
    try {
      // Primary check: Kratos identities (source of truth for auth).
      const kratosHasIdentity = await checkKratosIdentity();

      const [humanResult] = await db
        .select({ count: count() })
        .from(users)
        .where(eq(users.userType, "human"));

      const humanCount = Number(humanResult?.count ?? 0);

      // Pod-admin invariant — true when there exists a pod-admin system
      // workspace AND at least one owner/admin member with a backing users
      // row. Distinct from `needsSetup`: a pod can have Kratos identities
      // and synap users but a broken pod-admin invariant (e.g. partial
      // wipe), in which case `/admin/*` surfaces 403 even though sign-in
      // works. Eve's post-update probe reads this to surface a recovery
      // command.
      const invariant = await computePodAdminInvariant();
      if (!invariant.healthy && invariant.kind !== "fresh") {
        logger.warn(
          { kind: invariant.kind, reason: invariant.reason },
          "setup/status: pod-admin invariant unhealthy"
        );
      }

      return c.json({
        hasAdmin: kratosHasIdentity || humanCount > 0,
        needsSetup: !kratosHasIdentity && humanCount === 0,
        podAdminInvariant: {
          healthy: invariant.healthy,
          kind: invariant.kind,
        },
      });
    } catch (err) {
      logger.error({ err }, "setup/status: failed");
      return c.json(
        { error: "Internal server error" },
        httpStatusForTrpcError(err) as never
      );
    }
  });

  // ── POST /setup/magic-link ─────────────────────────────────────────────────
  //
  // Auth: PROVISIONING_TOKEN only.
  // Generates a short-lived JWT the operator pastes into their browser.
  // Guard: bootstrap-only (D9) — once the pod has an owner → typed 403.
  app.post(
    "/setup/magic-link",
    hubDoor({
      class: "open",
      reason: "the provisioning token, and only until the pod has an owner",
      target: { on: "pod" },
    }),
    async (c) => {
      // Auth
      const provisioningToken = process.env.PROVISIONING_TOKEN;
      const authHeader = c.req.header("authorization") ?? "";
      const token = authHeader.startsWith("Bearer ")
        ? authHeader.slice(7).trim()
        : null;
      if (
        !token ||
        !provisioningToken ||
        !safeTokenEqual(token, provisioningToken)
      ) {
        return c.json(
          { error: "Unauthorized — PROVISIONING_TOKEN required" },
          401
        );
      }

      // Guard: bootstrap-only — the one bootstrap reading (D9).
      const refusal = await refuseProvisioningTokenAfterBootstrap(c);
      if (refusal) return refusal;

      const magicToken = jwt.sign(
        { purpose: "first_admin_setup" },
        provisioningToken,
        { expiresIn: "1h" }
      );

      const publicUrl = process.env.PUBLIC_URL ?? "";
      const url = `${publicUrl}/setup?token=${magicToken}`;
      return c.json({ token: magicToken, url });
    }
  );

  // ── POST /setup/first-admin ────────────────────────────────────────────────
  //
  // Auth: PROVISIONING_TOKEN in header OR magicToken in body.
  // Body: { email, password, name?, magicToken? }
  // Guard: bootstrap-only (D9) — once the pod has an owner → typed 403.
  app.post(
    "/setup/first-admin",
    hubDoor({
      class: "open",
      reason:
        "the provisioning token or its magic link, and only until the pod has an owner",
      target: { on: "pod" },
    }),
    async (c) => {
      const provisioningToken = process.env.PROVISIONING_TOKEN;

      // Parse body first
      const body = await c.req.json().catch(() => null);
      if (!body || typeof body !== "object") {
        return c.json({ error: "Invalid request body" }, 400);
      }

      const email = typeof body.email === "string" ? body.email.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";
      const name =
        typeof body.name === "string" && body.name.trim()
          ? body.name.trim()
          : email.split("@")[0];
      const magicToken =
        typeof body.magicToken === "string" ? body.magicToken : null;

      if (!email || !password) {
        return c.json({ error: "email and password are required" }, 400);
      }

      // Auth: magic token OR PROVISIONING_TOKEN header
      let authenticated = false;

      if (magicToken) {
        if (!provisioningToken) {
          return c.json(
            { error: "PROVISIONING_TOKEN not configured on pod" },
            500
          );
        }
        try {
          const decoded = jwt.verify(magicToken, provisioningToken, {
            algorithms: ["HS256"],
          }) as Record<string, unknown>;
          if (decoded.purpose === "first_admin_setup") {
            authenticated = true;
          }
        } catch {
          return c.json({ error: "Invalid or expired magic token" }, 401);
        }
      } else {
        const authHeader = c.req.header("authorization") ?? "";
        const token = authHeader.startsWith("Bearer ")
          ? authHeader.slice(7).trim()
          : null;
        if (
          token &&
          provisioningToken &&
          safeTokenEqual(token, provisioningToken)
        ) {
          authenticated = true;
        }
      }

      if (!authenticated) {
        return c.json(
          {
            error:
              "Unauthorized — PROVISIONING_TOKEN or valid magic token required",
          },
          401
        );
      }

      // Guard: bootstrap-only — the one bootstrap reading (D9).
      const refusal = await refuseProvisioningTokenAfterBootstrap(c);
      if (refusal) return refusal;

      try {
        // D7: no auto-created blank workspace — the owner starts with the
        // pod-admin console and installs domain templates in onboarding.
        // `workspaceId` in the response is therefore null on a new pod.
        const result = await createAdminUser(email, password, name, {
          createWorkspace: false,
        });

        logger.info(
          { userId: result.userId, workspaceId: result.workspaceId, email },
          "setup/first-admin: first human admin created"
        );

        return c.json({
          userId: result.userId,
          workspaceId: result.workspaceId,
          email,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error(
          { err, email },
          "setup/first-admin: createAdminUser failed"
        );
        if (msg.includes("already exists") || msg.includes("duplicate")) {
          return c.json({ error: "Admin user already exists" }, 409);
        }
        return c.json(
          { error: "Failed to create admin user", detail: msg.slice(0, 200) },
          httpStatusForTrpcError(err) as never
        );
      }
    }
  );

  // ── POST /setup/accept-invite ──────────────────────────────────────────────
  //
  // Public endpoint — no auth required. Validates an invite token, creates a
  // Kratos identity + users row for the invitee, accepts the invite (adds
  // workspace membership), and deletes the used token.
  //
  // On success the caller should redirect to /login so the user can sign in.
  app.post("/setup/accept-invite", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return c.json({ error: "Invalid request body" }, 400);
    }

    const email =
      typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const name =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim()
        : email.split("@")[0];
    const inviteToken =
      typeof body.inviteToken === "string" ? body.inviteToken.trim() : "";

    if (!email || !password || !inviteToken) {
      return c.json(
        { error: "email, password, and inviteToken are required" },
        400
      );
    }
    if (password.length < 8) {
      return c.json({ error: "Password must be at least 8 characters" }, 400);
    }

    const invite = await findInviteByToken(inviteToken);
    if (!invite)
      return c.json({ error: "Invite not found or already used" }, 404);
    if (invite.expiresAt < new Date())
      return c.json({ error: "Invite has expired" }, 410);
    if (invite.email && invite.email.toLowerCase() !== email) {
      return c.json(
        { error: "This invite was sent to a different email address" },
        403
      );
    }

    // Before any account is made: the accept door would refuse it after.
    if (!isKnownInviteType(invite.type)) {
      return c.json(
        { error: UNKNOWN_INVITE_TYPE_MESSAGE, code: "INVITE_TYPE_UNKNOWN" },
        409
      );
    }

    // A page whose share is over gives nothing: no account is made for it.
    if (invite.type === "page" && !(await readPageInviteSubject(invite))) {
      return c.json({ error: "Invite not found or already used" }, 404);
    }

    // An invite whose role its inviter can no longer give: the same, before
    // any account is made.
    try {
      await assertInviteStillGives(invite);
    } catch (err) {
      // Duck-typed, as every REST route reads a router's refusal.
      const refusal = err as { name?: string; message?: string };
      if (refusal?.name !== "TRPCError") throw err;
      return c.json(
        { error: refusal.message, code: INVITE_ROLE_NOT_GIVEN },
        409
      );
    }

    // Create Kratos identity. On 409, tell the user to sign in — do NOT reuse
    // an existing identity as that would let an attacker accept an invite on
    // behalf of a user who owns that email.
    let identityId: string;
    try {
      const { data: identity } = await kratosAdmin.createIdentity({
        createIdentityBody: {
          schema_id: "default",
          traits: { email, name },
          credentials: { password: { config: { password } } },
          verifiable_addresses: [
            { value: email, verified: true, via: "email", status: "completed" },
          ],
        },
      });
      identityId = identity.id;
      logger.info(
        { identityId, email },
        "accept-invite: Kratos identity created"
      );
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response
        ?.status;
      if (status === 409) {
        // An account with this email already exists on this pod. It is never
        // deleted or re-passworded here: whoever holds the invite token (the
        // inviter included) would otherwise choose the password of an account
        // that is not theirs, and an account with no workspace membership can
        // still be a pod member, a linked Synap account or the author of data.
        // The person signs in with that account and accepts.
        return c.json(
          {
            error:
              "An account with this email already exists on this pod. Sign in with it to accept the invite.",
            code: "ACCOUNT_EXISTS",
          },
          409
        );
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error({ err, email }, "accept-invite: createIdentity failed");
        return c.json(
          { error: "Failed to create account", detail: msg.slice(0, 200) },
          httpStatusForTrpcError(err) as never
        );
      }
    }

    // The user row, then the one accept door, all or nothing, as a sign-up
    // through Synap Cloud: an invite that gives nothing any more, or a failed
    // write, takes the new identity back, so the email is free for the next one.
    let outcome: "accepted" | "gone";
    try {
      outcome = await acceptInviteAtSignUp({
        token: inviteToken,
        kratosIdentityId: identityId,
        email,
        name,
      });
    } catch (err) {
      await kratosAdmin.deleteIdentity({ id: identityId });
      if (invite.type !== "page") throw err;
      logger.warn(
        { err, identityId, inviteId: invite.id },
        "accept-invite: the page share ended meanwhile; the new identity was removed"
      );
      return c.json({ error: "Invite not found or already used" }, 404);
    }
    if (outcome === "gone") {
      await kratosAdmin.deleteIdentity({ id: identityId });
      logger.warn(
        { identityId, inviteId: invite.id },
        "accept-invite: the invite gives nothing any more; the new identity was removed"
      );
      return invite.type === "page"
        ? c.json({ error: "Invite not found or already used" }, 404)
        : c.json(
            {
              error:
                "This invite changed while you were joining, so no account was made. Ask for a new one.",
              code: INVITE_ROLE_NOT_GIVEN,
            },
            409
          );
    }
    logger.info(
      { identityId, email, inviteId: invite.id },
      "accept-invite: account created and invite accepted"
    );

    return c.json({ userId: identityId, success: true });
  });

  // ─── Pending-approval flow (requireApproval: true in POST /setup/agent) ──────
  // CLI creates key as isActive=false, opens browser to /review, polls for status.

  /**
   * Resolve the Kratos browser session to a POD user id (or null). The
   * pending-agent decider is authorized against this — not merely "someone is
   * signed in".
   */
  async function resolveKratosPodUserId(c: {
    req: { header(name: string): string | undefined };
  }): Promise<string | null> {
    try {
      const { getSession } = await import("@synap/auth");
      const headers = new Headers();
      const cookie = c.req.header("cookie");
      const sessionToken = c.req.header("x-session-token");
      if (cookie) headers.set("cookie", cookie);
      if (sessionToken) headers.set("x-session-token", sessionToken);
      const session = await getSession(headers);
      const kratosId = session?.identity?.id;
      if (!kratosId) return null;
      const user = await db.query.users.findFirst({
        where: eq(users.kratosIdentityId, kratosId),
        columns: { id: true },
      });
      return user?.id ?? null;
    } catch {
      return null;
    }
  }

  /**
   * CSRF floor for the Kratos-COOKIE decision routes. A browser attaches the
   * parent-domain session cookie to any site's POST, and a `text/plain` form
   * POST needs no CORS preflight — so without this, any page the person
   * visited could approve (or reject) a pending agent key as them. When the
   * request carries a cookie, it must be JSON (forces a preflight cross-site)
   * AND come from this pod's pod-admin origin, where the approval pages live.
   * A request that authenticates with `x-session-token` and no cookie is not
   * ambient authority (a page cannot set that header without a preflight),
   * so it is not refused here. Returns the refusal, or null to proceed.
   */
  function refuseCrossSiteCookieRequest(c: Context): Response | null {
    if (!c.req.header("cookie")) return null;
    const contentType = (c.req.header("content-type") ?? "")
      .split(";", 1)[0]!
      .trim()
      .toLowerCase();
    if (contentType !== "application/json")
      return c.json(
        { error: "This request must be sent as application/json." },
        415
      );
    if (!isPodAdminOrigin(c.req.header("origin"), c.req.url))
      return c.json(
        {
          error:
            "Approve or reject this connection from your pod's admin page.",
        },
        403
      );
    return null;
  }

  /**
   * What a pending key would be allowed to do, as the approval pages show it:
   * its scopes, EVERY live grant scope (a key holds a set; one with no live
   * grant reads as one deny-all scope — it may touch nothing) and its real
   * expiry.
   */
  async function pendingKeyAccess(key: {
    id: string;
    scope: string[];
    expiresAt: Date | null;
  }) {
    const keyGrant = await new GrantRepository(db).resolveForKey(key.id);
    return {
      scopes: key.scope,
      expiresAt: key.expiresAt,
      grants: keyGrant.scopes.map((g) => ({
        permissions: [...g.permissions],
        workspaceIds: g.workspaceIds ?? null,
        projectIds: g.projectIds ?? null,
        entityIds: g.entityIds ?? null,
      })),
    };
  }

  // ─── One-click batch approval (V1 D5) ─────────────────────────────────────
  // `synap init` connects several harnesses at once (Claude Code, Codex, …),
  // each minting a PENDING key. The person approves them together in ONE step,
  // signed in (Kratos) — the same authority as the per-key door above, applied
  // per key. Static paths, registered before `/setup/agent/pending/:keyId`.

  const PendingBatchBodySchema = z.object({
    keyIds: z.array(z.string().uuid()).min(1).max(PENDING_BATCH_MAX),
    /** Proof of presence (W3), per key: connecting an AI is sensitive. */
    presenceByKey: z.record(z.string(), presenceProofSchema).optional(),
  });

  /**
   * POST /setup/agent/pending/lookup — what the batch approval page shows:
   * each requested key's name, agent type and instance label, whether it is
   * still pending, and what it would be allowed to do (`pendingKeyAccess`).
   * Only keys the signed-in person may decide are described; the rest come
   * back `forbidden` / `not_found` (never another person's agent details).
   */
  app.post("/setup/agent/pending/lookup", async (c) => {
    const refused = refuseCrossSiteCookieRequest(c);
    if (refused) return refused;
    const approverId = await resolveKratosPodUserId(c);
    if (!approverId) return c.json({ error: "Sign in to your pod first" }, 401);
    const parsed = PendingBatchBodySchema.safeParse(
      await c.req.json().catch(() => null)
    );
    if (!parsed.success) {
      return c.json(
        { error: "Invalid body", details: parsed.error.flatten() },
        400
      );
    }
    const rows = await db
      .select({
        id: apiKeys.id,
        userId: apiKeys.userId,
        keyName: apiKeys.keyName,
        instanceId: apiKeys.instanceId,
        instanceLabel: apiKeys.instanceLabel,
        createdAt: apiKeys.createdAt,
        isActive: apiKeys.isActive,
        revokedAt: apiKeys.revokedAt,
        linkedUserId: apiKeys.linkedUserId,
        scope: apiKeys.scope,
        expiresAt: apiKeys.expiresAt,
        agentType: users.agentType,
        agentName: users.name,
      })
      .from(apiKeys)
      .leftJoin(users, eq(users.id, apiKeys.userId))
      .where(inArray(apiKeys.id, parsed.data.keyIds));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const keys = [];
    for (const keyId of parsed.data.keyIds) {
      const r = byId.get(keyId);
      if (!r) {
        keys.push({ keyId, status: "not_found" as const });
        continue;
      }
      if (!(await canDecidePendingConnection(approverId, r.linkedUserId))) {
        keys.push({ keyId, status: "forbidden" as const });
        continue;
      }
      // A pending request with a NEWER one from the same computer is stale:
      // never offered — approving the newest expires it.
      const stale =
        !r.revokedAt && !r.isActive && (await newerPendingRequest(r)) !== null;
      keys.push({
        keyId,
        status: r.revokedAt
          ? ("rejected" as const)
          : r.isActive
            ? ("active" as const)
            : stale
              ? ("superseded" as const)
              : ("pending" as const),
        keyName: r.keyName,
        agentType: r.agentType ?? null,
        agentName: r.agentName ?? null,
        instanceId: r.instanceId ?? null,
        instanceLabel: r.instanceLabel ?? null,
        displayName: connectionDisplayName(
          r.agentType,
          r.agentName,
          r.instanceLabel
        ),
        createdAt: r.createdAt.toISOString(),
        ...(await pendingKeyAccess(r)),
      });
    }
    return c.json({ keys });
  });

  /**
   * POST /setup/agent/pending/approve-batch — approve several pending keys in
   * one step. Per key: the same gate as the single approve (the linked human
   * or a pod admin) and the same compound `isActive = false` guard, so a key a
   * concurrent reject revoked is never resurrected. Partial success is normal
   * and reported per key; the status is 200 whenever the request was valid.
   */
  app.post(
    "/setup/agent/pending/approve-batch",
    hubDoor({
      class: "person-only",
      act: "record.change",
      target: { on: "row", table: "api_keys", field: "keyIds", list: true },
    }),
    async (c) => {
      const refused = refuseCrossSiteCookieRequest(c);
      if (refused) return refused;
      const approverId = await resolveKratosPodUserId(c);
      if (!approverId)
        return c.json({ error: "Sign in to your pod first" }, 401);
      const parsed = PendingBatchBodySchema.safeParse(
        await c.req.json().catch(() => null)
      );
      if (!parsed.success) {
        return c.json(
          { error: "Invalid body", details: parsed.error.flatten() },
          400
        );
      }
      const results: Array<{
        keyId: string;
        outcome: PendingKeyOutcome | "refused";
        /** Why a key was refused (e.g. PRESENCE_REQUIRED: ask for its proof). */
        code?: string;
      }> = [];
      for (const keyId of [...new Set(parsed.data.keyIds)]) {
        try {
          results.push({
            keyId,
            outcome: await approvePendingAgentKey({
              keyId,
              approverId,
              presence: parsed.data.presenceByKey?.[keyId] ?? null,
            }),
          });
        } catch (err) {
          const code = (err as { cause?: { reasonCode?: unknown } }).cause
            ?.reasonCode;
          if (typeof code !== "string") throw err;
          results.push({ keyId, outcome: "refused", code });
        }
      }
      const approved = results.filter((r) => r.outcome === "approved").length;
      logger.info(
        { approverId, approved, requested: results.length },
        "setup/agent/pending: batch approved"
      );
      return c.json({ approved, results });
    }
  );

  /** Poll for approval status — authenticated with the human hub-protocol key. */
  app.get("/setup/agent/pending/:keyId", async (c) => {
    const keyId = requireUuidParam(c, "keyId");
    if (keyId instanceof Response) return keyId;
    const authHeader = c.req.header("authorization") ?? "";
    const token = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : null;
    if (!token) return c.json({ error: "Unauthorized" }, 401);
    const keyRecord = await apiKeyService.validateApiKey(token);
    if (!keyRecord) return c.json({ error: "Unauthorized" }, 401);
    // This route checks its own key (it sits under an auth-skipped prefix), so
    // it applies the hub's guest containment itself.
    if (keyRecord.userId && (await isGuestPrincipal(keyRecord.userId))) {
      return c.json(GUEST_REFUSED_BODY, 403);
    }
    // Pod-access floor, report mode (B1, access/pod-access.ts).
    if (keyRecord.userId) {
      await reportNoPodAccess(
        keyRecord.userId,
        c.req.raw,
        "hub:/setup/agent/pending"
      );
    }

    const key = await db.query.apiKeys.findFirst({
      where: eq(apiKeys.id, keyId),
      columns: { id: true, isActive: true, revokedAt: true },
    });
    if (!key) return c.json({ error: "Not found" }, 404);
    if (key.revokedAt) return c.json({ status: "rejected" });
    if (key.isActive) return c.json({ status: "active" });
    if (await settleRejectedAgentConnect(keyId))
      return c.json({ status: "rejected" });
    return c.json({ status: "pending" });
  });

  /**
   * The review link older CLIs open. Approval lives in pod-admin, which reads
   * the key's REAL access — this only forwards there.
   */
  app.get("/setup/agent/pending/:keyId/review", async (c) => {
    const keyId = requireUuidParam(c, "keyId");
    if (keyId instanceof Response) return keyId;
    return c.redirect(
      approvalPageUrl(c.req.url, keyId, c.req.query("agentType") ?? "agent"),
      302
    );
  });

  /**
   * Approve a pending key — only the connection's linked human, or a pod
   * admin. Body (optional): `{ alsoDisconnect: keyId[] }` — this agent's
   * other connections the person chose to switch off too (default none:
   * approving never disconnects another computer on its own).
   */
  const ApproveBodySchema = z
    .object({
      alsoDisconnect: z
        .array(z.string().uuid())
        .max(ALSO_DISCONNECT_MAX)
        .optional(),
      /** 0395 (D6/D7): how its changes land; omitted = it keeps its own. */
      writeMode: z.enum(AGENT_WRITE_MODES).optional(),
      /** Proof of presence (W3): connecting an AI is a sensitive approval. */
      presence: presenceProofSchema.optional(),
    })
    .strict();

  app.post(
    "/setup/agent/pending/:keyId/approve",
    hubDoor({
      class: "person-only",
      act: "record.change",
      target: { on: "row", table: "api_keys", field: "keyId" },
    }),
    async (c) => {
      const keyId = requireUuidParam(c, "keyId");
      if (keyId instanceof Response) return keyId;
      const refused = refuseCrossSiteCookieRequest(c);
      if (refused) return refused;
      const approverId = await resolveKratosPodUserId(c);
      if (!approverId)
        return c.json({ error: "Sign in to your pod first" }, 401);
      // An empty body is the old client: approve, disconnect nothing else. A
      // body that cannot be READ is not an empty one — approving then would
      // silently drop the person's `alsoDisconnect` choice.
      let raw: string;
      try {
        raw = await c.req.text();
      } catch {
        return c.json({ error: "Could not read the request body" }, 400);
      }
      let json: unknown = {};
      if (raw.trim()) {
        try {
          json = JSON.parse(raw);
        } catch {
          return c.json({ error: "Invalid body" }, 400);
        }
      }
      const parsed = ApproveBodySchema.safeParse(json);
      if (!parsed.success)
        return c.json(
          { error: "Invalid body", details: parsed.error.flatten() },
          400
        );

      let outcome: PendingKeyOutcome;
      try {
        outcome = await approvePendingAgentKey({
          keyId,
          approverId,
          alsoDisconnect: parsed.data.alsoDisconnect ?? [],
          writeMode: parsed.data.writeMode ?? null,
          presence: parsed.data.presence ?? null,
        });
      } catch (err) {
        // A typed refusal keeps its own status; anything else is a real fault.
        const status = httpStatusForTrpcError(err);
        // Status from the cause walk, never a class-identity check: in the
        // bundled pod that check was always false and a 400 answered 500
        // (no-instanceof-trpcerror-in-rest).
        if (status !== 500) {
          const code = (err as { cause?: { reasonCode?: unknown } }).cause
            ?.reasonCode;
          return c.json(
            {
              error: err instanceof Error ? err.message : String(err),
              ...(typeof code === "string" ? { code } : {}),
            },
            status
          );
        }
        throw err;
      }
      if (outcome === "forbidden")
        return c.json(
          { error: "Not authorized to decide this connection" },
          403
        );
      if (outcome === "superseded")
        return c.json(
          {
            error:
              "A newer request from this computer is waiting — approve that one instead.",
            code: "SUPERSEDED",
          },
          409
        );
      if (outcome !== "approved")
        return c.json(
          { error: "Pending key not found or already processed" },
          404
        );
      logger.info({ keyId, approverId }, "setup/agent/pending: approved");
      return c.json({ ok: true });
    }
  );

  /**
   * What a pending key would be allowed to do — for the approval page, so the
   * person approves the key's REAL scopes, grants and expiry, not a hard-coded
   * list. Same caller rule as approve/reject: the connection's linked human,
   * or a pod admin (a Kratos session on the pod). A key the caller may not
   * decide answers exactly like a missing one, so the route never says which
   * UUIDs are pending keys.
   */
  app.get("/setup/agent/pending/:keyId/details", async (c) => {
    const keyId = requireUuidParam(c, "keyId");
    if (keyId instanceof Response) return keyId;
    const approverId = await resolveKratosPodUserId(c);
    if (!approverId) return c.json({ error: "Sign in to your pod first" }, 401);

    const key = await db.query.apiKeys.findFirst({
      where: and(eq(apiKeys.id, keyId), eq(apiKeys.isActive, false)),
      columns: {
        id: true,
        userId: true,
        keyName: true,
        scope: true,
        expiresAt: true,
        revokedAt: true,
        linkedUserId: true,
        instanceId: true,
        instanceLabel: true,
        createdAt: true,
      },
    });
    if (
      !key ||
      key.revokedAt ||
      !(await canDecidePendingConnection(approverId, key.linkedUserId))
    )
      return c.json(
        { error: "Pending key not found or already processed" },
        404
      );

    const agent = await db.query.users.findFirst({
      where: eq(users.id, key.userId),
      columns: {
        name: true,
        agentType: true,
        agentRole: true,
        hostSeat: true,
        hostUserId: true,
      },
    });
    // 0395: what the page shows about the agent inside its computer — the
    // computer, its job and seat, whether it is NEW (no key before this one)
    // and how its changes land today (kept unless the person changes it).
    const computer = agent?.hostUserId
      ? await db.query.users.findFirst({
          where: eq(users.id, agent.hostUserId),
          columns: { name: true },
        })
      : undefined;
    const priorKey = await db.query.apiKeys.findFirst({
      where: and(eq(apiKeys.userId, key.userId), ne(apiKeys.id, key.id)),
      columns: { id: true },
    });
    const governance = await readAgentGovernance({
      db,
      agentUserId: key.userId,
    });
    const writeMode = governance
      ? resolveAgentWriteMode({
          posture: governance.posture,
          podDefaultEnabled: (await readReversibleDefault(db)).enabled,
          writesRequireProposal: governance.writesRequireProposal,
        })
      : null;
    // The agent's OTHER live connections: the page lists each, and what
    // approving does to it — replaced (same computer) or left alone unless
    // the person ticks "Also disconnect".
    const others = await liveAgentConnections(key.userId, {
      exceptKeyId: key.id,
    });
    return c.json({
      keyName: key.keyName,
      agentType: agent?.agentType ?? null,
      agentName: agent?.name ?? null,
      instanceId: key.instanceId ?? null,
      instanceLabel: key.instanceLabel ?? null,
      displayName: connectionDisplayName(
        agent?.agentType,
        agent?.name,
        key.instanceLabel
      ),
      createdAt: key.createdAt.toISOString(),
      agentRole: agent?.agentRole ?? null,
      hostSeat: agent?.hostSeat ?? null,
      computerName: computer?.name ?? null,
      isNewAgent: !priorKey,
      writeMode,
      connections: others.map((o) => ({
        ...o,
        sameComputer: sameComputer(o.instanceId, key.instanceId),
      })),
      // A newer request from this computer: this one is stale, not offered.
      supersededBy: await newerPendingRequest(key),
      ...(await pendingKeyAccess(key)),
    });
  });

  /** Reject a pending key — only the connection's linked human, or a pod admin. */
  app.post(
    "/setup/agent/pending/:keyId/reject",
    hubDoor({
      class: "person-only",
      act: "record.change",
      target: { on: "row", table: "api_keys", field: "keyId" },
    }),
    async (c) => {
      const keyId = requireUuidParam(c, "keyId");
      if (keyId instanceof Response) return keyId;
      const refused = refuseCrossSiteCookieRequest(c);
      if (refused) return refused;
      const approverId = await resolveKratosPodUserId(c);
      if (!approverId)
        return c.json({ error: "Sign in to your pod first" }, 401);

      const outcome = await rejectPendingAgentKey({ keyId, approverId });
      if (outcome === "forbidden")
        return c.json(
          { error: "Not authorized to decide this connection" },
          403
        );
      if (outcome !== "rejected")
        return c.json(
          { error: "Pending key not found or already processed" },
          404
        );
      logger.info({ keyId, approverId }, "setup/agent/pending: rejected");
      return c.json({ ok: true });
    }
  );
}
