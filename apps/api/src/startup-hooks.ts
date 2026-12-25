/**
 * Startup Hooks - Auto-configuration on Server Start
 *
 * Handles automatic setup from environment variables:
 * - N8N webhook subscription
 * - LangFlow configuration
 * - Default integrations
 */

import { createLogger, config } from "@synap-core/core";
import {
  db,
  webhookSubscriptions,
  eq,
  and,
  inArray,
  ensureSystemProfiles,
  reportEnsureSystemProfilesResult,
  ensureTeamMemberRoleProfile,
  ensureLibraryRoleProfile,
  users,
  workspaces,
  workspaceMembers,
  TrustedIssuerService,
  CONTROL_PLANE_ISSUER_SCOPES,
  podSettings,
} from "@synap/database";
import { recordSystemProfilesBootResult } from "./startup/boot-status.js";
import { randomUUID, randomBytes } from "crypto";
import { sql as drizzleSql } from "drizzle-orm";
import {
  setDynamicCorsOrigins,
  ensureSynapCoreCapability,
  ensureSystemSkills,
  adoptLegacyAppKeys,
  ensureCoreRenderers,
  ensureCaptureAgent,
  ensureImportPlaybookSafely,
  ensureSessionNarrativeRule,
  ensureDocumentRefresherRule,
  convergeActivatorsAtBoot,
  convergeReactionRulesSafely,
  reconcileBaseDefaults,
  reconcileCapabilitiesToTemplates,
  backfillSpaceNeedBindings,
  reconcileStandaloneConfigsToTemplates,
  installOfficialAgentTemplates,
  selfHealAgentTemplateLinks,
  backfillCapabilityEmits,
  notifyCapabilityUpdatesAvailable,
  syncSpaceUpdateNotices,
  normalizeIssuerUrl,
  fetchFederationMetadata,
  syncTrustedIssuerScopeRequest,
} from "@synap/api";
import { reconcileWorkspacesToTemplates } from "./startup/reconcile-workspaces-to-templates.js";
import { backfillAllWorkspacesTeamPersonBridge } from "./startup/backfill-team-person-bridge.js";
import {
  backfillWorkspaceIdentity,
  formatIdentityReport,
} from "./startup/backfill-workspace-identity.js";
import { backfillFederationOidcCredentials } from "./routers/federation.js";

import {
  createStartupTracker,
  type StartupHooksState,
} from "./status/startup-state.js";
import { controlPlaneBaseUrl } from "@synap-core/core/control-plane-url";
const logger = createLogger({ module: "startup-hooks" });

/**
 * Auto-subscribe N8N webhook from environment variables
 */
export async function configureN8NWebhook(): Promise<void> {
  const n8nUrl = process.env.N8N_WEBHOOK_URL?.trim();

  if (!n8nUrl) {
    logger.debug("N8N_WEBHOOK_URL not set - skipping auto-configuration");
    return;
  }

  logger.info({ url: n8nUrl }, "Configuring N8N webhook from environment...");

  try {
    // Parse event types from env
    const eventTypesStr =
      process.env.N8N_EVENT_TYPES ||
      "entities.create.validated,entities.update.validated,entities.delete.validated";
    const eventTypes = eventTypesStr
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const secret = process.env.N8N_WEBHOOK_SECRET || randomUUID();

    // Check if subscription already exists
    const existing = await db
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.url, n8nUrl))
      .limit(1);

    if (existing.length > 0) {
      // Update existing subscription
      await db
        .update(webhookSubscriptions)
        .set({
          eventTypes,
          secret,
          active: true,
          // updatedAt removed - managed by database
        })
        .where(eq(webhookSubscriptions.id, existing[0].id));

      logger.info(
        { id: existing[0].id },
        "✅ Updated existing N8N webhook subscription"
      );
    } else {
      // Create new subscription
      const result = await db
        .insert(webhookSubscriptions)
        .values({
          userId: "system", // System-level subscription
          name: "N8N Integration (Auto-configured)",
          url: n8nUrl,
          eventTypes,
          secret,
          // description removed - not in schema
          active: true,
          // createdAt/updatedAt removed - managed by database
        })
        .returning();

      logger.info(
        { id: result[0].id, eventTypes },
        "✅ Created N8N webhook subscription"
      );
    }

    logger.info(
      "🎉 N8N integration ready - events will be delivered to " + n8nUrl
    );
  } catch (error) {
    logger.error({ error }, "❌ Failed to configure N8N webhook");
    // Don't throw - allow server to start even if configuration fails
  }
}

/**
 * Configure LangFlow integration
 */
export async function configureLangFlow(): Promise<void> {
  const langflowUrl = process.env.LANGFLOW_URL?.trim();

  if (!langflowUrl) {
    logger.debug("LANGFLOW_URL not set - skipping");
    return;
  }

  logger.info({ url: langflowUrl }, "🤖 LangFlow configured");
  // TODO: Add LangFlow-specific setup when ready
}

/**
 * Auto-generate CHANNEL_GATEWAY_KEY if not set.
 *
 * The key is stored in process.env so both the REST handler
 * and the channel-gateway service can read it. In production
 * users should pre-set this via environment/docker-compose;
 * this auto-generation covers dev/local setups.
 */
function ensureChannelGatewayKey(): void {
  if (process.env.CHANNEL_GATEWAY_KEY) return;

  const generated = randomBytes(32).toString("hex");
  process.env.CHANNEL_GATEWAY_KEY = generated;
  logger.warn(
    "CHANNEL_GATEWAY_KEY was not set — auto-generated for this session. " +
      "Set it in your environment for production use."
  );
}

/**
 * Platform origins that every pod must allow so the Synap landing page and
 * developer dashboard (synap.dev) can reach the pod's tRPC from the browser.
 *
 * This runs once per pod lifecycle. If the origins are already present in
 * corsAllowedOrigins they are skipped — fully idempotent.
 */
const PLATFORM_CORS_ORIGINS = [
  "https://synap.dev",
  "https://www.synap.dev",
  "https://app.synap.live",
] as const;

async function seedDefaultCorsOrigins(): Promise<void> {
  try {
    const { workspaces } = await import("@synap/database/schema");
    const ws = await db.query.workspaces.findFirst({
      orderBy: (ws, { asc }) => [asc(ws.createdAt)],
    });
    if (!ws) return;

    const current: string[] = (ws.settings as any)?.corsAllowedOrigins ?? [];
    const toAdd = PLATFORM_CORS_ORIGINS.filter((o) => !current.includes(o));
    if (toAdd.length === 0) return; // Already seeded — nothing to do

    const merged = [...current, ...toAdd];
    await db
      .update(workspaces)
      .set({
        settings: drizzleSql`settings || ${JSON.stringify({ corsAllowedOrigins: merged })}::jsonb`,
      })
      .where(eq(workspaces.id, ws.id));

    logger.info({ added: toAdd }, "Seeded default platform CORS origins");
  } catch (err) {
    logger.warn({ err }, "Failed to seed default CORS origins (non-fatal)");
  }
}

/**
 * Seed the Control Plane as a built-in trusted issuer.
 *
 * Without this, a self-hosted pod never auto-trusts the CP: federated sign-in
 * only works if the issuer happened to be provisioned by luck.
 *
 * The CP's federation issuer identity is DELIBERATELY independent from the
 * pod's CONTROL_PLANE_URL (its outbound transport URL): the CP signs assertions
 * with `getControlPlaneIssuerUrl()` (CP_ISSUER_URL / api.${APP_DOMAIN}), which
 * legitimately differs under multi-region / custom-domain / internal-hostname /
 * self-hosted-split deployments. So we DISCOVER the declared issuer by fetching
 * `${CONTROL_PLANE_URL}/federation/metadata` over the SSRF-safe client and seed
 * THAT `iss`. On ANY failure — fetch error,
 * non-2xx, malformed body, or a CP too old to serve the endpoint — we fall back
 * to the historical behavior: derive the issuer from CONTROL_PLANE_URL and use
 * the hardcoded bootstrap scope set. We do NOT require issuer == transport
 * origin; decoupling them is the whole point.
 *
 * SCOPES ARE PINNED (security decision D7). The CP never grants itself power
 * on this pod: the row gets the release-pinned `CONTROL_PLANE_ISSUER_SCOPES`,
 * whatever the metadata declares. A declared scope beyond the row's grant is
 * recorded as a PENDING request and filed as ONE `trusted_issuer.widen_scopes`
 * proposal in the owner's review queue (`syncTrustedIssuerScopeRequest`),
 * granted only when a pod admin approves it (or through the admin
 * `trustedIssuers.approve` door) — or here, when the pod opted in with the
 * `trust.autoAcceptCpScopes` pod setting (default false; a managed pod may
 * set it): then nothing is filed and the granted scopes are logged.
 *
 * Skipped silently when CONTROL_PLANE_URL is unset — a self-hosted pod with no
 * Control Plane is a legitimate configuration. Idempotent (`seedBuiltIn` only
 * adds missing built-in scopes, never removes operator-approved ones) and
 * non-fatal, exactly like the neighbouring seedDefaultCorsOrigins hook.
 */
/**
 * The pod's `trust.autoAcceptCpScopes` setting (pod_settings singleton).
 * Default false. A failed read answers false — the fail-safe direction: an
 * unreadable setting can only leave a CP scope pending, never grant it.
 */
async function readAutoAcceptCpScopes(): Promise<boolean> {
  try {
    const [row] = await db
      .select({ settings: podSettings.settings })
      .from(podSettings)
      .orderBy(podSettings.createdAt)
      .limit(1);
    const trust = (row?.settings as Record<string, unknown> | null | undefined)
      ?.trust as Record<string, unknown> | undefined;
    return trust?.autoAcceptCpScopes === true;
  } catch (err) {
    logger.warn(
      { err },
      "Could not read trust.autoAcceptCpScopes — Control Plane scope requests stay pending"
    );
    return false;
  }
}

async function seedControlPlaneIssuer(): Promise<void> {
  const controlPlaneUrl = controlPlaneBaseUrl();
  if (!controlPlaneUrl) return; // self-hosted without a CP — nothing to trust

  try {
    // Prefer the CP-DECLARED issuer (transport URL may differ from signing iss).
    let issuerUrl: string | null = null;
    // What the CP ASKS for — never what it gets (see D7 above). Undefined
    // while unknown: a failed discovery is not "the CP asks for nothing", and
    // must not clear (or withdraw) a request the owner is still deciding.
    let requestedScopes: string[] | undefined;
    let source: "declared" | "transport" = "declared";

    try {
      const metadata = await fetchFederationMetadata(controlPlaneUrl);
      issuerUrl = metadata.issuer;
      requestedScopes = metadata.scopes;
    } catch (discoveryErr) {
      // CP too old, unreachable, or malformed metadata — fall back to deriving
      // the issuer from the transport URL (historical behavior).
      source = "transport";
      issuerUrl = normalizeIssuerUrl(controlPlaneUrl);
      logger.warn(
        {
          controlPlaneUrl,
          err:
            discoveryErr instanceof Error
              ? discoveryErr.message
              : String(discoveryErr),
        },
        "Federation metadata discovery failed — falling back to CONTROL_PLANE_URL as the issuer"
      );
    }

    if (!issuerUrl) {
      logger.warn(
        { controlPlaneUrl },
        "CONTROL_PLANE_URL is not a valid HTTPS issuer URL — skipping CP trusted-issuer seed"
      );
      return;
    }

    const autoAcceptRequestedScopes = await readAutoAcceptCpScopes();
    const [seeded] = await new TrustedIssuerService().seedBuiltIn([
      {
        issuerUrl,
        displayName: "Synap Control Plane",
        description:
          source === "declared"
            ? "Built-in issuer for the Synap Control Plane (federated sign-in and identity linking). Discovered from /federation/metadata."
            : "Built-in issuer for the Synap Control Plane (federated sign-in and identity linking). Seeded from CONTROL_PLANE_URL.",
        // Canonical bootstrap scopes: the ONE CP scope list (@synap/database).
        allowedScopes: CONTROL_PLANE_ISSUER_SCOPES,
        requestedScopes,
        autoAcceptRequestedScopes,
      },
    ]);

    if (seeded && autoAcceptRequestedScopes && seeded.grantedScopes.length) {
      logger.warn(
        { issuerUrl, grantedScopes: seeded.grantedScopes },
        "Control Plane scopes granted without review (trust.autoAcceptCpScopes)"
      );
    }
    if (seeded && seeded.pendingScopes.length > 0) {
      logger.warn(
        { issuerUrl, pendingScopes: seeded.pendingScopes },
        "Control Plane declares scopes this pod has not granted — pending owner approval"
      );
    }
    // D7: the owner SEES the request — one pending proposal in their review
    // queue, kept in step with the row (filed, unchanged, declined after a
    // rejection, or withdrawn when the ask changed). Its own failure must not
    // undo the seed above.
    if (seeded) {
      try {
        const outcome = await syncTrustedIssuerScopeRequest(issuerUrl);
        if (outcome.action !== "none" && outcome.action !== "unchanged") {
          logger.info(
            { issuerUrl, ...outcome },
            "Control Plane scope request synced to the owner's review queue"
          );
        }
      } catch (err) {
        logger.warn(
          { err, issuerUrl },
          "Could not file the Control Plane scope request for review (non-fatal) — retried next start"
        );
      }
    }
    logger.info(
      {
        issuerUrl,
        source,
        pinnedScopeCount: CONTROL_PLANE_ISSUER_SCOPES.length,
        autoAcceptRequestedScopes,
      },
      "Seeded Control Plane as built-in trusted issuer"
    );
  } catch (err) {
    logger.warn(
      { err },
      "Failed to seed Control Plane trusted issuer (non-fatal)"
    );
  }
}

/**
 * Load CORS allowed origins from the first workspace's settings into the in-memory cache.
 * Called at startup so dynamically configured origins are available immediately.
 */
async function loadCorsOrigins(): Promise<void> {
  try {
    const ws = await db.query.workspaces.findFirst({
      orderBy: (ws, { asc }) => [asc(ws.createdAt)],
    });
    const dbOrigins: string[] = (ws?.settings as any)?.corsAllowedOrigins ?? [];
    if (dbOrigins.length > 0) {
      const envOrigins = process.env.ALLOWED_ORIGINS
        ? process.env.ALLOWED_ORIGINS.split(",")
            .map((o) => o.trim())
            .filter(Boolean)
        : [];
      setDynamicCorsOrigins([...new Set([...envOrigins, ...dbOrigins])]);
      logger.info(
        { count: dbOrigins.length },
        "Loaded CORS origins from workspace settings"
      );
    }
  } catch (err) {
    logger.warn({ err }, "Failed to load CORS origins from DB (non-fatal)");
  }
}

// ---------------------------------------------------------------------------
// Critical secrets validation — fail fast before accepting traffic
// ---------------------------------------------------------------------------

// In LOCAL_MODE, Kratos is not running — its cookie secret is irrelevant.
// We keep the list dynamic so the check remains a single function.
const REQUIRED_SECRETS_ALL: string[] = [
  "JWT_SECRET",
  // POSTGRES_PASSWORD is NOT checked here — it's interpolated into DATABASE_URL
  // by docker-compose and not passed as a separate env var to the container.
  "SYNAP_SERVICE_ENCRYPTION_KEY",
  "KRATOS_SECRETS_COOKIE",
  // VAULT_SERVER_KEY is REQUIRED in production: the secret vault (connector
  // tokens, API keys) is non-functional without it, and an EMPTY key makes the
  // pod boot "healthy" with a silently-dead vault — exactly the failure that
  // turned a config gap into a redeem crash-loop. Fail loud at boot instead.
  "VAULT_SERVER_KEY",
];

const REQUIRED_SECRETS_LOCAL_MODE: string[] = [
  "JWT_SECRET",
  "SYNAP_SERVICE_ENCRYPTION_KEY",
  // KRATOS_SECRETS_COOKIE intentionally omitted — Kratos is not used in local mode
  // VAULT_SERVER_KEY intentionally omitted — local dev may run without the vault.
];

const RECOMMENDED_SECRETS: string[] = ["KRATOS_SECRETS_CIPHER"];

/**
 * Validate required secrets — FAIL-FAST, exits the process if any are missing.
 *
 * MUST run BEFORE `serve()` (from the pre-listen config block in index.ts), not
 * inside the post-listen startup hooks: `process.exit(1)` after the health port
 * is already open makes the orchestrator see a healthy-then-crash flap. Exported
 * so index.ts can call it in the same pre-serve fatal-config gate as the other
 * `validateConfig(...)` checks.
 */
export function validateCriticalSecrets(): void {
  // CI smoke tests set this to skip secret validation — they only verify the image starts.
  if (process.env.SKIP_SECRET_VALIDATION === "true") {
    logger.warn(
      "SKIP_SECRET_VALIDATION is set — skipping critical secrets check (CI smoke test)"
    );
    return;
  }

  const REQUIRED_SECRETS = config.server.localMode
    ? REQUIRED_SECRETS_LOCAL_MODE
    : REQUIRED_SECRETS_ALL;

  const missing = REQUIRED_SECRETS.filter((key) => !process.env[key]?.trim());

  if (missing.length > 0) {
    logger.error(
      { missing },
      "FATAL: Required environment variables are not set. " +
        "The pod cannot start safely without these secrets. " +
        "Run install.sh to generate them, or set them manually in .env."
    );
    process.exit(1);
  }

  const missingRecommended = RECOMMENDED_SECRETS.filter(
    (key) => !process.env[key]?.trim()
  );
  if (missingRecommended.length > 0) {
    logger.warn(
      { missingRecommended },
      "Some optional but recommended secrets are not set. " +
        "Vault features and Hub Protocol may be unavailable."
    );
  }
}

/**
 * Pod-admin invariant check.
 *
 * The pod-admin invariant: there exists a `workspaces` row with
 * `settings->>'systemSlug' = 'pod-admin'` AND at least one
 * `workspace_members` row with role in (owner, admin) for that workspace.
 *
 * Without this, every `podAdminProcedure` returns 403 — operators sign in
 * but find every admin surface gated as "access required". Most common cause
 * is partial-state data loss (kratos identities survive, synap rows wiped),
 * which the previous `createAdminUser` could not repair on rerun.
 *
 * This check is **non-fatal**: a fresh install legitimately has no admin
 * yet (the first admin gets created in the install or bootstrap step). We
 * surface a structured warning the operator can follow to recover, and
 * record the state on a globally readable signal for the doctor route.
 */
let podAdminInvariantState: {
  healthy: boolean;
  reason: string;
  checkedAt: number;
} = { healthy: false, reason: "not yet checked", checkedAt: 0 };

export function getPodAdminInvariantState(): typeof podAdminInvariantState {
  return podAdminInvariantState;
}

export async function verifyPodAdminInvariant(): Promise<void> {
  try {
    const podAdminWorkspace = await db.query.workspaces.findFirst({
      where: drizzleSql`${workspaces.settings}->>'systemSlug' = 'pod-admin'`,
      columns: { id: true },
    });

    if (!podAdminWorkspace) {
      // No workspace at all → check whether ANY users exist. If there are
      // users but no pod-admin workspace, this is a real broken state. If
      // there are zero users, this is a legitimate fresh install pre-bootstrap.
      const anyUser = await db.query.users.findFirst({ columns: { id: true } });
      if (!anyUser) {
        podAdminInvariantState = {
          healthy: false,
          reason: "no users yet — pre-bootstrap install",
          checkedAt: Date.now(),
        };
        logger.info("Pod-admin invariant: pre-bootstrap (no users yet)");
        return;
      }
      podAdminInvariantState = {
        healthy: false,
        reason: "users exist but no pod-admin system workspace",
        checkedAt: Date.now(),
      };
      logger.error(
        "⚠️  Pod-admin invariant BROKEN: users exist but no pod-admin workspace.\n" +
          "    Recovery: ADMIN_EMAIL=<your-email> ADMIN_PASSWORD=<password> \\\n" +
          "              pnpm tsx scripts/create-admin-cli.ts\n" +
          "    Or via the synap CLI:\n" +
          "              synap setup admin --email <your-email> --password <password>"
      );
      return;
    }

    const owners = await db.query.workspaceMembers.findFirst({
      where: and(
        eq(workspaceMembers.workspaceId, podAdminWorkspace.id),
        inArray(workspaceMembers.role, ["owner", "admin"])
      ),
      columns: { userId: true },
    });

    if (!owners) {
      podAdminInvariantState = {
        healthy: false,
        reason: `pod-admin workspace ${podAdminWorkspace.id} exists but has no owner/admin member`,
        checkedAt: Date.now(),
      };
      logger.error(
        "⚠️  Pod-admin invariant BROKEN: pod-admin workspace exists but has no owners.\n" +
          "    Recovery: synap setup admin --email <your-email> --password <password>"
      );
      return;
    }

    // Check the user actually has a `users` row matching the membership.
    // This catches the "kratos identity exists, synap users wiped" case.
    const userRow = await db.query.users.findFirst({
      where: eq(users.id, owners.userId),
      columns: { id: true, email: true },
    });

    if (!userRow) {
      podAdminInvariantState = {
        healthy: false,
        reason: `pod-admin owner ${owners.userId} has no users row (orphan membership)`,
        checkedAt: Date.now(),
      };
      logger.error(
        "⚠️  Pod-admin invariant BROKEN: orphan workspace_members row references missing user.\n" +
          "    The synap users table appears to have been wiped while keeping " +
          "Kratos identities and workspace_members.\n" +
          "    Recovery: synap setup admin --email <your-email> --password <password>"
      );
      return;
    }

    podAdminInvariantState = {
      healthy: true,
      reason: `pod-admin owned by ${userRow.email}`,
      checkedAt: Date.now(),
    };
    logger.info(
      { adminEmail: userRow.email, workspaceId: podAdminWorkspace.id },
      "Pod-admin invariant: healthy"
    );
  } catch (err) {
    podAdminInvariantState = {
      healthy: false,
      reason: `check failed: ${err instanceof Error ? err.message : String(err)}`,
      checkedAt: Date.now(),
    };
    logger.warn(
      { err },
      "Pod-admin invariant check failed (non-fatal — will retry next boot)"
    );
  }
}

/**
 * Ensure the local operator user and a personal workspace exist in local mode.
 *
 * Uses the same idempotent `seedAdminUser` path as the normal handshake flow,
 * keyed on the stable LOCAL_USER_ID constant. Safe to call on every boot.
 */
async function ensureLocalUser(): Promise<void> {
  if (!config.server.localMode) return;

  try {
    const { LOCAL_USER_ID } = await import("@synap/auth");
    const { seedAdminUser } = await import("@synap/database");
    const result = await seedAdminUser({
      kratosIdentityId: LOCAL_USER_ID,
      email: "operator@local",
      name: "Local Operator",
      emailVerified: true,
    });
    for (const workspaceId of [
      result.generalSpaceCreated && result.workspaceId,
      result.podAdminSpaceCreated,
    ])
      if (workspaceId)
        await reconcileBaseDefaults({ workspaceId, userId: LOCAL_USER_ID });
    logger.info(
      {
        userId: LOCAL_USER_ID,
        workspaceId: result.workspaceId,
        alreadyExisted: result.alreadyExisted,
      },
      "Local mode: operator user ensured"
    );
  } catch (err) {
    // Fatal in local mode — without a user row the pod cannot serve any request.
    logger.error(
      { err },
      "Local mode: failed to ensure operator user row — aborting"
    );
    process.exit(1);
  }
}

const startupTracker = createStartupTracker();
/**
 * Resolves once `runStartupHooks` has finished (or failed). For a boot pass
 * that must read what the seeders / reconciles wrote — e.g. the media-copy
 * backfill reads each kind's `uiHints.presentation`, which the template
 * reconcile stamps — but that also needs pg-boss, which starts elsewhere.
 */
export const startupHooksSettled: Promise<void> = startupTracker.settled;
/** How the boot hooks ended — running | settled | failed — for /health's `readiness`. */
export const startupHooksState = (): StartupHooksState =>
  startupTracker.state();

/**
 * Run all startup hooks. A throw is recorded (`failed`) and rethrown to the
 * caller, which logs it; /health then reads `readiness: "failed"`.
 */
export async function runStartupHooks(): Promise<void> {
  await startupTracker.run(runStartupHooksInner);
}

async function runStartupHooksInner(): Promise<void> {
  logger.info("🚀 Running startup hooks...");

  // NOTE: required-secret validation now runs PRE-`serve()` in index.ts's config
  // block (a missing secret must fail BEFORE the health port opens, so the
  // orchestrator never sees a healthy-then-crash flap). Do NOT re-add
  // validateCriticalSecrets() here — that would double-run it post-listen.

  ensureChannelGatewayKey();
  await seedDefaultCorsOrigins(); // Ensure synap.dev can reach this pod
  await seedControlPlaneIssuer(); // Deterministically trust the CP for federated sign-in
  // Self-heal existing federated identities: attach the `cp` OIDC credential so
  // "Continue with Synap Cloud" completes silently (no Kratos account-linking).
  // Idempotent + best-effort.
  await backfillFederationOidcCredentials();
  await loadCorsOrigins();
  await configureN8NWebhook();
  await configureLangFlow();

  // Inbound webhook secrets still in plain text (made before 0561) move into
  // their owner's vault, same value. Bounded per boot, one transaction per
  // row, safe beside a second process. A pod with no vault key moves nothing
  // and pod health says so. Non-fatal; retried at the next boot.
  try {
    const { moveLegacyInboundSecrets } = await import("@synap/api");
    const result = await moveLegacyInboundSecrets();
    if (result.moved > 0 || result.failed > 0) {
      logger.info(result, "Moved inbound webhook secrets into the vault");
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to move inbound webhook secrets into the vault (non-fatal; retried at the next boot)"
    );
  }

  // Pending proposals filed before every proposal bound a session get one,
  // through the live filing's door. Idempotent: a bound row is never read
  // again. Non-fatal; what is left is retried at the next boot.
  try {
    const { bindLegacyPendingProposals } = await import("@synap/api");
    const result = await bindLegacyPendingProposals();
    if (result.scanned > 0) {
      logger.info(result, "Bound pending proposals that had no session");
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to bind pending proposals with no session (non-fatal; retried at the next boot)"
    );
  }

  // Seed system profiles and property definitions on every startup.
  // This is idempotent — it only creates what's missing.
  // Ensures existing installations pick up new property defs added in code updates.
  try {
    const result = await ensureSystemProfiles();
    reportEnsureSystemProfilesResult(logger, result, {
      ok: "System profiles seeded on startup",
      failed:
        "System profile reconciliation FAILED on startup (seeder returned status:error) — schema upgrades did not apply",
    });
    recordSystemProfilesBootResult(result);
  } catch (err) {
    recordSystemProfilesBootResult({ thrown: err });
    logger.warn(
      { err },
      "Failed to seed system profiles on startup (non-fatal)"
    );
  }

  // Seed the `team-member` ROLE profile — load-bearing substrate for the team
  // roster → person bridge (`ensureTeamPersonForMember`), which otherwise
  // silently no-ops when the profile is absent. Idempotent; must run before
  // the team-person-bridge backfill pass below.
  try {
    const result = await ensureTeamMemberRoleProfile();
    logger.info({ ...result }, "team-member role profile seeded on startup");
  } catch (err) {
    logger.warn(
      { err },
      "Failed to seed team-member role profile on startup (non-fatal)"
    );
  }

  // Seed the `library` ROLE (Libraries design b6ad886c): any entity wearing it
  // is a library that find lists and synap_search_library searches.
  // Idempotent; a pod holding a KIND slugged `library` keeps it (status error,
  // logged), and a person's own `library` role is left as it is.
  try {
    const result = await ensureLibraryRoleProfile();
    if (result.status === "error") {
      logger.warn({ ...result }, "library role NOT seeded on startup");
    } else {
      logger.info({ ...result }, "library role seeded on startup");
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to seed the library role on startup (non-fatal)"
    );
  }

  // OPT-IN ONLY — recover workspaces that carry NO template identity at all, so
  // the reconcile pass immediately below can actually see them. This is NEVER
  // automatic: without `WORKSPACE_IDENTITY_BACKFILL` it does not run, and even
  // `=report` only prints. `=stamp` writes an identity for UNAMBIGUOUS
  // fingerprint matches only, logging the evidence for each; it is idempotent
  // (an identity that exists is never overwritten) so leaving the flag on is
  // harmless. Placed BEFORE the reconcile so a stamp converges the SAME boot.
  // See `startup/backfill-workspace-identity.ts` for why inference is confined
  // to this gated pass and never allowed inside the reconciler.
  const identityMode = process.env.WORKSPACE_IDENTITY_BACKFILL?.trim();
  if (identityMode === "report" || identityMode === "stamp") {
    try {
      const result = await backfillWorkspaceIdentity({
        stamp: identityMode === "stamp",
      });
      logger.info(
        { report: formatIdentityReport(result) },
        "Workspace identity backfill"
      );
    } catch (err) {
      logger.warn(
        { err },
        "Workspace identity backfill failed on startup (non-fatal)"
      );
    }
  }

  // Converge every workspace to its canonical template (crm.yaml, content-studio.yaml,
  // …) — additively creates missing profiles / overlay properties / entity links.
  // Must run AFTER ensureSystemProfiles so templates can overlay onto system profiles.
  // Server-side + idempotent: a template change (e.g. a new `partner` profile) lands on
  // EXISTING workspaces on the next boot, with no dependency on any frontend loading.
  try {
    await reconcileWorkspacesToTemplates();
  } catch (err) {
    logger.warn(
      { err },
      "Failed to reconcile workspaces to templates on startup (non-fatal)"
    );
  }

  // Activators compiled at an older compile version (D4: every activator now
  // carries the worker spec), and enters_status ones whose subject lifecycle
  // may have moved: recompile pod-local playbooks' activator rules through the
  // governed rule door (installed ones converged in the reconcile above).
  try {
    const r = await convergeActivatorsAtBoot();
    if (r.failed > 0) {
      logger.warn(r, "Some playbook activators did not converge (non-fatal)");
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to converge playbook activators on startup (non-fatal)"
    );
  }

  // Every rule the reactions reactor applies (the pod defaults, the roll-ups
  // relations declare) has its row in the rule list, where its owner sees
  // and pauses it. Idempotent; the owner's edit wins.
  await convergeReactionRulesSafely();

  // Trusted issuers other than the Control Plane are established explicitly
  // through the generic federation bootstrap or by a local Pod owner — a fresh
  // Pod starts with no knowledge of any external issuer. The one exception is
  // the Control Plane itself, seeded above from CONTROL_PLANE_URL when set, so
  // a self-hosted pod deterministically trusts the CP for federated sign-in.

  // LOCAL MODE: ensure the operator user + personal workspace exist in the DB.
  // Must run before verifyPodAdminInvariant so the invariant check sees a user.
  await ensureLocalUser();

  // Pod-admin invariant — non-fatal, surfaces a loud warning if broken so
  // operators see exactly which recovery command to run.
  await verifyPodAdminInvariant();

  // Retrofit person entities + team-member facets for every EXISTING workspace
  // member (the team-person bridge only ran going-forward on membership
  // mutations until now). Idempotent; must run after ensureTeamMemberRoleProfile
  // above and after workspaces/owners exist (local-mode workspace included).
  try {
    await backfillAllWorkspacesTeamPersonBridge();
  } catch (err) {
    logger.warn(
      { err },
      "Failed to backfill team-person bridge on startup (non-fatal)"
    );
  }

  // Seed the synap-core built-in capability (Tier-0 verbs). Idempotent +
  // non-fatal; runs after the pod-owner invariant so an owner exists to attribute
  // the pod-wide skills to (pre-bootstrap pods are skipped and retried next boot).
  await ensureSynapCoreCapability();

  // Seed the AI-teaching-substrate baseline skills (the disk skill packages, as DB
  // rows) — idempotent + drift-healing + non-fatal, same shape as the seeder above.
  try {
    await ensureSystemSkills();
  } catch (err) {
    logger.warn({ err }, "Failed to seed system skills on startup (non-fatal)");
  }

  // Move pre-0313 app keys onto their app's own agent now, so the owner can set
  // its write mode before the app's first call. Idempotent + non-fatal; a key
  // it cannot adopt is refused on use, exactly as on the lazy path.
  try {
    const adopted = await adoptLegacyAppKeys();
    if (adopted > 0) logger.info({ adopted }, "Adopted legacy app keys");
  } catch (err) {
    logger.warn(
      { err },
      "Failed to adopt legacy app keys on startup (non-fatal)"
    );
  }

  // Install the first-party MCP-Apps renderers FROM THE CATALOG and bind them
  // pod-wide for outside AI hosts. Idempotent (installs only when missing or
  // behind the catalog version), never overrides an admin's binding, non-fatal;
  // a cell not yet in the catalog is skipped and retried next boot.
  try {
    await ensureCoreRenderers();
  } catch (err) {
    logger.warn(
      { err },
      "Failed to ensure core renderers on startup (non-fatal)"
    );
  }

  // Seed the pod-level CAPTURE AGENT — substrate, not surface. Fundamental
  // capture (text/photo → governed structured entity) needs a least-privilege
  // human-owned agent to attribute its writes to. Idempotent + drift-healing +
  // non-fatal; runs after ensureSynapCoreCapability so a pod owner exists to
  // own it (pre-bootstrap pods are skipped and retried next boot).
  try {
    await ensureCaptureAgent();
  } catch (err) {
    logger.warn({ err }, "Failed to seed capture agent on startup (non-fatal)");
  }

  // Seed the pod-wide Import playbook every import run follows (intake waves
  // 3+6, decision 1ca54306). Create-only: a person's edit or archive is never
  // overwritten. After ensureSynapCoreCapability, so a pod owner exists to
  // own it (a pre-bootstrap pod is skipped and seeded on a later boot).
  // Never throws.
  await ensureImportPlaybookSafely();

  // Seed the D10 governance rule: an agent's update to a narrative section of
  // its OWN session's document auto-applies (with undo). A stored rule, so a
  // person can revoke it; a revoked rule is never re-seeded. Non-fatal.
  try {
    await ensureSessionNarrativeRule();
  } catch (err) {
    logger.warn(
      { err },
      "Failed to seed the session narrative governance rule (non-fatal)"
    );
  }

  // Seed the D4 governance rule: a document's BOUND refresher rewriting its own
  // existing AI sections auto-applies (with undo). Same contract as D10: a
  // stored rule a person can revoke, never re-seeded after a revoke. Non-fatal.
  try {
    await ensureDocumentRefresherRule();
  } catch (err) {
    logger.warn(
      { err },
      "Failed to seed the document refresher governance rule (non-fatal)"
    );
  }

  // THE POD'S GOVERNANCE MODE, seeded ONCE for a new pod from the one default
  // in code (`DEFAULT_POD_GOVERNANCE_MODE`, founder 17 Dec 2026: optimistic).
  // A pod that already had a person kept its mode (migration 0540); a pod a
  // person has set is never moved. Idempotent; non-fatal.
  try {
    const { ensurePodGovernanceDefault } = await import("@synap/database");
    const result = await ensurePodGovernanceDefault(db);
    if (result.seeded) {
      logger.info(result, "Seeded the new pod's governance mode");
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to seed the new pod's governance mode (non-fatal; retried at the next boot)"
    );
  }

  // THE AI PRESET'S INSIDE CLASS (founder, 17 Dec 2026; finding af8320f0):
  // an AGENT whose capabilities still equal an untouched earlier preset moves
  // to the new one, and its keys only together with them (never a person's
  // or an app's key), so a connected AI's key stops refusing what the pod's
  // mode applies. A list or key a person narrowed never matches, so never
  // widens; an agent the one-limit fold holds (below) never moves. Idempotent
  // without a marker; non-fatal.
  try {
    const { upgradeUntouchedAiPreset } = await import("@synap/api");
    const moved = await upgradeUntouchedAiPreset();
    if (moved.agents > 0 || moved.keys > 0) {
      logger.info(moved, "Moved untouched AI preset copies to the new preset");
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to move untouched AI preset copies (non-fatal; retried at the next boot)"
    );
  }

  // A FRESH POD'S GENERAL SPACE (founder, 17 Dec 2026; finding 86b0b2c3):
  // the owner's seed makes it at install; a pod seeded before that gets it
  // here, only while it has never held a domain space. Non-fatal.
  try {
    const { ensurePodGeneralSpace } = await import("@synap/api");
    const general = await ensurePodGeneralSpace();
    if (general.created) {
      logger.info(general, "Made the pod's general space");
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to make the pod's general space (non-fatal; retried at the next boot)"
    );
  }

  // ONE-STORE BACKFILL (Governance Convergence Plan, Phase B) — seed
  // governance_rules from every existing workspace/agent autoApproveFor JSONB
  // list. Idempotent + standalone (NOT a pg-boss job); must run BEFORE the
  // pod starts serving writes so resolveAgentGovernanceDecision's rung 2.8
  // (which now drives the auto-approve decision instead of the JSONB — see
  // resolve-agent-governance-decision.ts) sees an equivalent rule for every
  // pre-existing override. Non-fatal: logged and skipped on failure, same as
  // every other startup seeder here.
  //
  // TRUE ONE-SHOT: this runs at most ONCE per pod. Past the first successful run
  // it short-circuits on a persisted converged marker and returns
  // `{ skipped: true }` WITHOUT re-reading the legacy JSONB — because diffing
  // that stale JSONB against the LIVE DEFAULT_AUTO_APPROVE floor made every
  // floor TIGHTENING self-undoing at the next boot (see the TRUE ONE-SHOT note
  // in backfill-governance-rules.ts).
  try {
    const { backfillGovernanceRules } = await import("@synap/database");
    const result = await backfillGovernanceRules(db);
    if (result.skipped) {
      logger.debug(
        "governance_rules backfill already converged — legacy autoApproveFor JSONB not re-read"
      );
    } else if (
      result.workspaceRulesInserted > 0 ||
      result.agentRulesInserted > 0 ||
      result.floorCoveredRevoked > 0
    ) {
      logger.info(
        result,
        "Converged governance_rules from autoApproveFor JSONB (diff-only widenings seeded; floor-covered flood revoked)"
      );
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to backfill governance_rules on startup (non-fatal)"
    );
  }

  // A MANAGED pod's members get their Synap AI's default reach ONCE (founder,
  // 15 Dec 2026, C5: their own spaces, no deletes), so chat from a pod app
  // works without a trip to "Your AI". Stamped in pod_settings; a self-serve
  // pod is left as it is; a member whose AI holds a grant keeps it.
  // Non-fatal: logged; a failed member is retried at the next boot.
  try {
    const { backfillManagedPodSynapAiReach } = await import("@synap/api");
    const result = await backfillManagedPodSynapAiReach();
    if ("failed" in result) {
      if (result.failed.length > 0) {
        logger.warn(
          result,
          "Managed pod: some members' Synap AI default reach was not given; retried at the next boot"
        );
      } else if (result.granted > 0) {
        logger.info(result, "Managed pod: Synap AI default reach given");
      }
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to backfill the managed pod's Synap AI default reach on startup (non-fatal)"
    );
  }

  // ONE LIMIT PER AI (founder decision 5, 19 Dec 2026): from this stamp on,
  // an agent's rung-1 limit is its key grant, not `agent_metadata.capabilities`.
  // ONCE per pod, after the preset upgrade (an agent's key moves only with
  // its capabilities, so the two copies agree) AND after the managed-pod Synap AI backfill above, so the keys
  // that backfill mints are judged here with the rest. Rewrites no key and no
  // capability: an agent whose key reaches a write its capabilities refuse
  // stays on them (listed in the stamp). An agent with no granted key yet is
  // judged at its first one (`readAgentLimit`). Until it stamps, rung 1 reads
  // capabilities as before. Non-fatal; retried.
  try {
    const { foldAgentLimitsIntoGrants } = await import("@synap/database");
    const fold = await foldAgentLimitsIntoGrants(db);
    if (!fold.skipped) {
      logger.info(
        {
          folded: fold.folded,
          heldByCapabilities: fold.heldByCapabilities.length,
        },
        "Folded each AI's limit into its key grant"
      );
      if (fold.heldByCapabilities.length > 0)
        logger.warn(
          { agents: fold.heldByCapabilities },
          "Agents whose key grant reaches writes their capabilities refuse stay limited by their capabilities until a person sets their access"
        );
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to fold agent limits into key grants (non-fatal; rung 1 keeps reading capabilities; retried at the next boot)"
    );
  }

  // The pod OWNER's Synap AI starts on the default reach (Normal) when it never held a grant: a claim whose grant
  // failed, or an owner seeded before this. A grant ever held (even revoked) is never given back. Never throws.
  try {
    const { grantPodOwnerSynapAiReachIfNeverSet } = await import("@synap/api");
    const result = await grantPodOwnerSynapAiReachIfNeverSet();
    if ("error" in result)
      logger.warn(
        result,
        "The pod owner's Synap AI default reach was not given on startup (non-fatal)"
      );
    else if ("result" in result && result.result === "granted")
      logger.info(result, "The pod owner's Synap AI default reach given");
  } catch (err) {
    logger.warn(
      { err },
      "Failed to give the pod owner's Synap AI default reach on startup (non-fatal)"
    );
  }

  // POSTURE ROWS FOLLOW THE CLASS. An agent's "Ask first" is stored as rows
  // that snapshot `REVERSIBLE_EVENT_KEYS` when it was applied; a key added to
  // the class since then acted while the agent's page said "Every change asks
  // you first". Re-applies the named posture through its one writer
  // (`applyAgentPosture`) wherever the rows differ from it today, pod
  // postures and space postures (named by their rows' `posture` marker,
  // 0536); stamps nothing else. Idempotent; non-fatal.
  try {
    const { reconcileAgentPostures } =
      await import("@synap/database/agent-governance");
    const result = await reconcileAgentPostures({ db });
    if (
      result.reapplied.length > 0 ||
      result.leftAlone.length > 0 ||
      result.spacesReapplied.length > 0 ||
      result.spacesLeftAlone.length > 0
    ) {
      logger.info(
        result,
        "Re-applied agent postures whose rules fell behind their class"
      );
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to reconcile agent postures on startup (non-fatal)"
    );
  }

  // ONE-TIME MIGRATION of the pre-July `workspaces.settings.controlPlane`
  // record (lane cp-link): its tier/trial seed the pod's plan until the first
  // pull from the CP replaces it, and the block is removed from every workspace
  // once the pod's link lives in its enrollment record. Idempotent; non-fatal.
  try {
    const { migrateLegacyControlPlaneRecord } = await import("@synap/database");
    const result = await migrateLegacyControlPlaneRecord();
    if (result.planSeeded || result.workspacesCleared > 0) {
      logger.info(
        result,
        "Migrated the legacy workspace Control Plane record to the pod-level link and plan"
      );
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to migrate the legacy Control Plane record on startup (non-fatal)"
    );
  }

  // What still waits after the pass above: the pod's admins are told. Never throws.
  await syncSpaceUpdateNotices();

  // Converge every installed capability CONTAINER to its Control-Plane template
  // (the capability-layer counterpart to reconcileWorkspacesToTemplates above) —
  // additively re-projects drifted skills (e.g. a `providerSpec.baseUrlOverride`
  // fix) onto pods that already installed an older version of the template.
  // Must run AFTER ensureSynapCoreCapability so synap-core itself is present to
  // be enumerated (though it self-converges via its own guard either way).
  try {
    const report = await reconcileCapabilitiesToTemplates();
    // Drift the engine deferred to a human (`updatePolicy:"notify"`) surfaces as
    // ONE grouped bell item. Idempotent — no duplicate on an unchanged restart.
    await notifyCapabilityUpdatesAvailable(report);
  } catch (err) {
    logger.warn(
      { err },
      "Failed to reconcile capabilities to templates on startup (non-fatal)"
    );
  }

  // A space's NEEDS (0426): record, as rows, the needs exactly one installed
  // capability fills (its `metadata.fills`, stamped by the reconcile above),
  // so a playbook converted to `need:` refs shows "filled" with its provider.
  // Records only: never proposes an install, never picks between providers.
  try {
    const report = await backfillSpaceNeedBindings();
    if (report.recorded > 0 || report.failed > 0) {
      logger.info(report, "Backfilled the spaces' need bindings");
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to backfill the spaces' need bindings on startup (non-fatal)"
    );
  }

  // Converge every standalone-installed VIEW / SKILL / AUTOMATION to its source
  // marketplace template (the lighter-config counterpart to the capability +
  // workspace reconciles above). Field-level 3-way merge — never overwrites a
  // user-edited field; a cache miss (private package) is skipped, not an error.
  // Idempotent + non-fatal, same stance as every reconcile here.
  // Each package it updates gets a receipt marked "on its own", so History
  // shows what changed and offers Undo (D3).
  try {
    await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "automatic" },
    });
  } catch (err) {
    logger.warn(
      { err },
      "Failed to reconcile standalone configs to templates on startup (non-fatal)"
    );
  }

  // The catalog installs every official agent template on every pod (founder
  // decision D8) — from the cached catalog, so a restart installs what the
  // last sync listed even before the next sync runs. Never throws.
  try {
    await installOfficialAgentTemplates();
    // Then link the agents whose program is clear; ask once for the rest (D10).
    await selfHealAgentTemplateLinks();
  } catch (err) {
    logger.warn(
      { err },
      "Failed to install the official agent templates on startup (non-fatal)"
    );
  }

  // Light up the rules-ecosystem "WHEN" menu: declare `metadata.emits` for genuine
  // event producers (standing/channel bridges) that carry no explicit declaration
  // yet. Idempotent + non-fatal; MUST run AFTER the capability reconcile above so
  // freshly-installed capabilities and their `produced-->channel` edges exist to be
  // classified. NEVER overwrites an explicit `emits` declaration.
  try {
    const emitsReport = await backfillCapabilityEmits();
    if (emitsReport.litUp.length > 0) {
      logger.info(
        {
          litUp: emitsReport.litUp.map((c) => ({
            name: c.name,
            emits: c.emits,
          })),
        },
        "Declared metadata.emits for standing (bridge) capabilities — honest WHEN menu"
      );
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to backfill capability emits on startup (non-fatal)"
    );
  }

  logger.info("✅ Startup hooks complete");
}
