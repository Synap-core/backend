/**
 * Connectors tRPC Router
 *
 * Every connection operation goes through the ONE broker seam
 * (`resolveBroker`): the Control Plane broker on a CP-managed pod (no Nango key
 * on the pod; the CP brokers in the pod's namespace and enforces tier limits),
 * or this pod's own vault key when self-hosted. No procedure branches on which.
 *
 * Procedures:
 *   connectors.providers   — List available providers with connection status + limits
 *   connectors.connections — List user's active connections
 *   connectors.session     — Get Nango Connect session token for OAuth UI
 *   connectors.disconnect  — Revoke a connection
 *   connectors.entitySources — Get external links for an entity (local DB)
 */

import { presenceInput } from "../utils/presence-input.js";
import { z } from "zod";
import {
  router,
  protectedProcedure,
  podAdminProcedure,
  credentialProcedure,
  assertPodAdmin,
} from "../trpc.js";
import { doorMeta } from "../access/door-rule.js";
import {
  listSources,
  SourcesInputSchema,
} from "../services/sources/list-sources.js";
import {
  connectionsFor,
  ConnectionsForInputSchema,
  ConnectionsUnreadError,
} from "../services/sources/connections-for.js";
import {
  readConnection,
  ConnectionNotFoundError,
  ConnectionUnreadError,
} from "../services/sources/read-connection.js";
import {
  assertSignedInPerson,
  isSignedInPerson,
} from "../utils/signed-in-person.js";
import { isPodAdmin } from "../utils/workspace-role.js";
import { requireUserId } from "../utils/user-scoped.js";
import {
  APP_RETURN_MAX_CHARS,
  appReturnFor,
} from "../connectors/app-return.js";
import {
  readTeamTools,
  updateTeamTools,
  TEAM_TOOLS_MAX,
  TEAM_TOOL_KEY_MAX,
  teamToolRefusal,
  visibleProviders,
} from "../connectors/team-tools.js";
import { config, createLogger } from "@synap-core/core";
import { TRPCError } from "@trpc/server";
import {
  getDb,
  db,
  eq,
  and,
  inArray,
  isNull,
  isNotNull,
  entityExternalLinks,
  drizzleSql,
  upsertServiceSecret,
  getServiceSecret,
  isServerVaultAvailable,
  getWorkspaceMembership,
  readControlPlaneEntitlement,
  readControlPlaneLink,
} from "@synap/database";
import {
  capabilities,
  entities,
  links,
  liveLinkWhere,
  playbooks as playbooksTable,
  secrets,
  tools,
  workspaces,
} from "@synap/database/schema";
import { assertWorkspaceWrite } from "../utils/workspace-write-access.js";
import {
  describeMessagingService,
  UNIPILE_NOT_CONFIGURED_MESSAGE,
} from "../connectors/unipile-connection.js";
import {
  BrokerRefusalError,
  enrichmentProviderRegistry,
  getMessagingConnector,
  isControlPlaneBrokered,
  resolveBroker,
  resolveNangoConnector,
  migrateNangoEnvToVault,
  resolvePodConnectorWorkspace,
  type ConnectionBroker,
  type UnipileConnector,
} from "../connectors/index.js";
import {
  syncConnectionToImport,
  pullToImport,
} from "../services/connector-import-bridge.js";
import {
  annotatePendingInstall,
  annotateProviderPendingInstall,
  installedProviderRefs,
  materializeConnectorTools,
  type MaterializeResult,
} from "../connectors/materialize-tools.js";
import {
  disconnectOwnedConnection,
  enqueueManualConnectionSync,
  reconcileLiveConnections,
  setConnectionKeepSyncing,
} from "../services/capabilities/capability-nango-sync.js";
import { linksVisibleTo } from "../services/places/own-links.js";
import {
  cancelConnectionReplacements,
  requestConnectionReplacement,
} from "../services/capabilities/connection-replacement.js";
import { removeKeySource } from "../services/capabilities/capability-connections.js";
import { resolveCapabilityNangoProviderKeys } from "../services/capabilities/capability-provider-resolution.js";
import { refreshUnreadConnectionScopes } from "../services/capabilities/connection-scopes.js";
import { refreshStaleAccountLabels } from "../services/capabilities/connection-account-label.js";
import {
  deriveProviderConnection,
  providerConnectionMap,
} from "../services/capabilities/capability-catalog.js";
import { getConnectionSyncStatus } from "../services/event-sync/connection-sync.js";
import {
  INTAKE_DRY_RUN_MAX,
  dryRunConnectionIntake,
  feedVisibility,
  readConnectionFeed,
  readConnectionFeedTrail,
  readConnectionIntake,
  rereadConnectionKind,
  setConnectionIntakeRules,
  setConnectionLandingSpace,
  setConnectionPaused,
} from "../services/capabilities/connection-intake.js";
import { readConnectionLive } from "../services/capabilities/connection-live.js";
import { isAgentCaller } from "../services/library/agent-door.js";
import {
  SOURCE_FEED_MAX_LIMIT,
  SOURCE_FEED_OUTCOMES,
} from "../services/event-sync/source-feed.js";
import { AccessContext } from "../access/index.js";
import { entityReadVisibleWhere } from "../access/entity-read-floor.js";
import { loadProviderSyncKinds } from "../connectors/sync-kinds.js";
import {
  IntakeOffersInputSchema,
  listIntakeOffers,
} from "../services/sources/intake-offers.js";
import type { Context } from "../types/context.js";
import type { SyncConnectorConnection } from "../connectors/SyncConnector.js";
import {
  isCodeHostNotConfigured,
  readCodeHostConnections,
} from "../services/github/code-host.js";
import { isPersonSession } from "../services/capabilities/market-source-visibility.js";
import { findUserDefaultWorkspaceId } from "../utils/user-default-workspace.js";
import { assertKeyMayWrite } from "../utils/assert-key-may-write.js";
import {
  listSetupOffers,
  SetupOffersInputSchema,
} from "../services/capabilities/setup-offers.js";
import {
  applySetupOffers,
  ApplySetupOffersInputSchema,
} from "../services/capabilities/apply-setup-offers.js";
import {
  DeclineSetupOffersInputSchema,
  declineSetupOffers,
} from "../services/capabilities/declined-setup-offers.js";
import { ASK_INVALID_PREFIX } from "@synap-core/types/ask";
import {
  resolveServiceName,
  sourceDisplayName,
} from "@synap-core/types/service-marks";
import {
  collapseSharedConnections,
  connectionRowState,
} from "../services/event-sync/source-connection-rows.js";
import {
  describeProvideRefusal,
  loadOwedProvideAsk,
} from "../services/focus-sessions/provide-options.js";
import {
  matchIntegration,
  recordProvideConnectIntent,
} from "../services/focus-sessions/provide-connect.js";

/**
 * A pod brokered by its control plane must never take a LOCAL Nango key: it
 * would bypass the broker's per-pod namespace.
 */
function refuseOnBrokeredPod(): void {
  if (isControlPlaneBrokered()) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "This pod's connections are brokered by its control plane, so a local Nango key would bypass the broker. To self-host connectors instead, set SYNAP_CONNECTOR_BROKER=local on the pod.",
    });
  }
}

/**
 * First observation of a connection, reached by the client's post-OAuth refetch:
 * make sure its provider tool exists and carries its family template
 * (materialize), then mirror it into the connection registry — which enqueues
 * its first sync. Idempotent. A failure is logged and does not fail the list,
 * which the broker answered.
 *
 * Returns the providers whose template install is waiting on an approval: the
 * governed apply filed proposals instead of installing, so the connection has
 * no capability, no registry row and no sync until someone approves.
 */
async function mirrorObservedConnections(
  ctx: Parameters<typeof materializeConnectorTools>[0],
  broker: ConnectionBroker,
  connections: SyncConnectorConnection[]
): Promise<MaterializeResult["pendingInstall"]> {
  if (connections.length === 0) return [];
  let pendingInstall: MaterializeResult["pendingInstall"] = [];
  try {
    const refs = [...new Set(connections.map((c) => `nango://${c.provider}`))];
    // A tool without verbs is a template apply that has not landed (yet, or
    // pending approval): materialize again — the governed apply is idempotent.
    const installed = await installedProviderRefs(refs);
    if (installed.size < refs.length) {
      pendingInstall = (await materializeConnectorTools(ctx, broker))
        .pendingInstall;
    }
    await reconcileLiveConnections(ctx.userId!, connections);
  } catch (err) {
    logger.warn(
      { err },
      "connections: could not mirror newly observed connections (the list itself was returned)"
    );
  }
  return pendingInstall;
}

/**
 * This pod's OWN Nango key (vault → env → legacy settings), or null. Only the
 * Records-API import path (`syncToImport`) still needs the concrete local
 * connector; every connection operation goes through `requireBroker`.
 */
async function getLocalNango() {
  return resolveNangoConnector();
}

/**
 * The connection broker, or a TRPCError that names the real cause. "No broker"
 * is a precondition; a broker that is configured but unreadable is a fault.
 */
async function requireBroker(): Promise<ConnectionBroker> {
  const resolved = await resolveBroker("nango");
  if (resolved.ok) return resolved.broker;
  if (resolved.reason === "not-configured") {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "No connection broker is configured on this pod.",
    });
  }
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: `This pod's connection broker is unavailable (${resolved.reason}): ${resolved.error}`,
  });
}

/**
 * The checks `connectors.session` runs before starting a session that will
 * answer an ask (`answerFor`): a person (never an agent key, bounded by its
 * key grant like the answer door), the owner of a slot the answer door would
 * still take, whose ask is a `provide` for a connection, and an integration
 * on this pod that IS the asked service. A `providerId` the client named must
 * be that integration. Returns the slot's own label and the integration key.
 */
async function resolveConnectAnswerFor(
  ctx: { userId: string; agentUserId?: string | null },
  broker: ConnectionBroker,
  input: {
    sessionId: string;
    expectedLabel: string;
    askFingerprint: string;
    askVersion?: number;
    providerId?: string;
  }
): Promise<{
  sessionId: string;
  expectedLabel: string;
  askFingerprint: string;
  askVersion?: number;
  providerId: string;
}> {
  if (ctx.agentUserId) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the person can answer — an agent key cannot.",
    });
  }
  await assertKeyMayWrite({ subjectType: "focus_session", action: "update" });
  const owed = await loadOwedProvideAsk({
    sessionId: input.sessionId,
    userId: ctx.userId,
    expectedLabel: input.expectedLabel,
    askFingerprint: input.askFingerprint,
    askVersion: input.askVersion,
  });
  if ("status" in owed) {
    throw new TRPCError(
      describeProvideRefusal(owed, input.expectedLabel, input.sessionId)
    );
  }
  if (owed.provide.kind !== "connection") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${ASK_INVALID_PREFIX} This question asks for ${owed.provide.kind === "secret" ? "a secret" : "a file"}, not a connection.`,
    });
  }
  const serviceName = resolveServiceName(owed.provide.service);
  const declared = await broker.listIntegrationsResult();
  if (!declared.ok) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Could not read which connections this pod offers (${declared.reason}).`,
    });
  }
  const match = matchIntegration(owed.provide.service, declared.integrations);
  if (!match) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `This pod does not offer a ${serviceName} connection yet. A pod admin can add it.`,
    });
  }
  if (input.providerId && input.providerId !== match.uniqueKey) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `${ASK_INVALID_PREFIX} The agent asked for ${serviceName}, not this connection.`,
    });
  }
  return {
    sessionId: owed.session.id,
    expectedLabel: owed.expectedLabel,
    askFingerprint: owed.askFingerprint,
    ...(input.askVersion !== undefined ? { askVersion: input.askVersion } : {}),
    providerId: match.uniqueKey,
  };
}

/**
 * Resolve the workspace an import proposal lands in. A client-supplied
 * `workspaceId` is NEVER trusted as a write scope: the caller must be an editor+
 * member of THAT workspace (else a cross-workspace write-leak). With none named,
 * resolve the user's OWN workspace. Single source of truth for both the
 * connector→import sync and the enrichment→import sink.
 */
async function resolveImportWorkspaceId(
  userId: string,
  requestedWorkspaceId?: string
): Promise<string> {
  const database = await getDb();
  if (requestedWorkspaceId) {
    await assertWorkspaceWrite(database, userId, {
      workspaceId: requestedWorkspaceId,
    });
    return requestedWorkspaceId;
  }
  // Never the pod-admin console, never archived (the ONE fallback).
  const fallback = await findUserDefaultWorkspaceId(database, userId);
  if (!fallback) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "No workspace found to scope the import proposal.",
    });
  }
  return fallback;
}

/**
 * Resolve the pod's connector-config workspace.
 *
 * A connector credential is POD infrastructure, not workspace content: one
 * Nango key serves every workspace. So membership in a workspace is the WRONG
 * gate — `workspaces.create` sets `ownerId: ctx.userId` and auto-adds the
 * creator as owner, so any authenticated user could self-grant owner and clear
 * a per-workspace check. These procedures are `podAdminProcedure` instead, and
 * the identity is pinned to the same workspace the resolver reads
 * (`resolvePodConnectorWorkspace`) so the two cannot disagree.
 */
async function requirePodConnectorWorkspace(): Promise<{
  id: string;
  ownerId: string | null;
  settings: unknown;
}> {
  const ws = await resolvePodConnectorWorkspace();
  if (!ws)
    throw new TRPCError({ code: "NOT_FOUND", message: "No workspace found" });
  return ws;
}

/**
 * The user the vault stores a workspace's pod-infra credentials under.
 * Convention: `workspace.ownerId` (see `connectors/index.ts:215,232`).
 */
function vaultOwnerFor(ws: { ownerId: string | null }): string {
  if (!ws.ownerId) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Workspace has no owner; cannot store connector credentials in the vault.",
    });
  }
  return ws.ownerId;
}

/**
 * Fail LOUDLY when the server vault is unavailable rather than silently
 * writing a plaintext credential into `workspace.settings` — silent fallback is
 * exactly the bug class this wave removes. `VAULT_SERVER_KEY` is strict-required
 * in deploy (`${VAULT_SERVER_KEY:?…}`), so this only trips on a misconfigured pod.
 */
function assertVaultWritable(): void {
  if (!isServerVaultAvailable()) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Server vault unavailable (VAULT_SERVER_KEY unset) — refusing to store credentials in plaintext workspace settings.",
    });
  }
}

async function getEnrichmentKeys(): Promise<{
  apolloApiKey?: string | null;
  apifyToken?: string | null;
}> {
  try {
    const database = await getDb();
    const ws = await database.query.workspaces.findFirst({
      columns: { settings: true },
    });
    const enrichment = ((ws?.settings as Record<string, unknown>)?.enrichment ??
      {}) as Record<string, unknown>;
    return {
      apolloApiKey:
        (enrichment.apolloApiKey as string | null | undefined) || null,
      apifyToken: (enrichment.apifyToken as string | null | undefined) || null,
    };
  } catch {
    return {};
  }
}

const logger = createLogger({ module: "connectors-trpc" });

// ─── Shared input schema ──────────────────────────────────────────────────────

/**
 * Accepted for backward compatibility and IGNORED: the pod no longer forwards a
 * client-named Control Plane URL (the broker's CP URL is server config).
 * Added 2026-09-13; remove once no shipped client sends `cpUrl` (relay and
 * browser stopped on 2026-09-13), no earlier than 2026-12-01.
 */
const cpUrlInput = z.object({ cpUrl: z.string().url().optional() }).optional();

/**
 * `connectors.providers`' `configured`, OPTIONAL on the wire (spread from this
 * type, so the inferred output keeps it optional): a client typed before the
 * field, and the app's sample world that stands in for the door, still
 * typecheck. Readers treat an absent value as "not said", never as "no broker".
 */
function brokerConfigured(configured: boolean): { configured?: boolean } {
  return { configured };
}

/** The body of `connectors.providers`, also read by `connectors.intakeOffers`. */
/**
 * Whether the person has a GitHub installation connected (the code host's
 * verified record). No code host configured for this pod is "not connected",
 * not a fault; any other failure throws.
 */
async function readCodeHostState(userId: string) {
  try {
    const r = await readCodeHostConnections({
      podUserId: userId,
      repositories: false,
    });
    return { connected: r.connections.length > 0 };
  } catch (err) {
    if (isCodeHostNotConfigured(err)) return { connected: false };
    throw err;
  }
}

async function listProviders(ctx: Context & { userId: string }) {
  // The pod does not know its plan: the broker enforces limits. `tier` says
  // only who brokers — "managed" (the control plane) or "local".
  const tier = isControlPlaneBrokered() ? "managed" : "local";
  const resolved = await resolveBroker("nango");

  if (!resolved.ok) {
    // Genuinely nothing configured is the ONE state that may render as an
    // empty list. A configured-but-unreadable broker is a fault, reported as
    // such — never as "this pod has no connectors".
    if (resolved.reason === "not-configured") {
      return {
        providers: [],
        connectorLimit: -1,
        tier,
        ...brokerConfigured(false),
        nangoStatus: "ok" as const,
      };
    }
    return {
      providers: [],
      connectorLimit: -1,
      tier,
      ...brokerConfigured(true),
      nangoStatus: "error" as const,
      nangoError: { reason: resolved.reason, message: resolved.error },
    };
  }

  const [declared, listed] = await Promise.all([
    resolved.broker.listIntegrationsResult(),
    resolved.broker.listConnectionsResult(ctx.userId),
  ]);
  if (!declared.ok || !listed.ok) {
    const fault = !declared.ok
      ? declared
      : (listed as Extract<typeof listed, { ok: false }>);
    return {
      providers: [],
      connectorLimit: -1,
      tier,
      ...brokerConfigured(true),
      nangoStatus: "error" as const,
      nangoError: { reason: fault.reason, message: fault.error },
    };
  }
  const providerConn = providerConnectionMap(listed.connections);
  // What each connection brings, before connecting. `undefined` = unknown
  // (template unreadable), `[]` = brings nothing.
  const syncKindsByProvider = await loadProviderSyncKinds(
    declared.integrations.map((i) => i.uniqueKey)
  );
  // A connection whose install waits for an admin is not "connected": the
  // same mirror source `connections` annotates its rows from (idempotent;
  // re-applies only while a provider tool has no verbs yet).
  const pendingInstall = await mirrorObservedConnections(
    ctx,
    resolved.broker,
    listed.connections
  );
  // The team's choice of tools (`connectors/team-tools.ts`): a member sees the
  // offered tools and the accounts they already hold; an owner or admin, all.
  const teamTools = await readTeamTools();
  const admin = teamTools.restricted && (await isPodAdmin(ctx.userId));
  return {
    providers: annotateProviderPendingInstall(
      visibleProviders(
        declared.integrations.map((i) => ({
          id: i.uniqueKey,
          provider: i.provider,
          displayName: i.displayName,
          // The ONE name a surface shows: the service, never the broker
          // (Sources wave 9783abbc, defect 6).
          sourceName: sourceDisplayName({
            provider: i.uniqueKey,
            capabilityName: i.displayName,
            fallback: i.provider,
          }),
          ...deriveProviderConnection(providerConn, i.uniqueKey),
          syncKinds: syncKindsByProvider.get(i.uniqueKey),
        })),
        teamTools,
        admin
      ),
      pendingInstall
    ),
    connectorLimit: -1,
    tier,
    ...brokerConfigured(true),
    nangoStatus: "ok" as const,
  };
}

// ─── Router ───────────────────────────────────────────────────────────────────

export const connectorsRouter = router({
  /**
   * List available providers with their connection status for this pod.
   *
   * `connectorLimit` is always -1: the pod never enforces a limit. The broker is
   * the ONE enforcement point and refuses an over-limit session
   * (`FORBIDDEN`, broker code `CONNECTOR_LIMIT`).
   *
   * `configured` — whether this pod has a connection broker at all (the
   * control plane, or its own broker key). `false` ONLY when nothing is
   * configured; a configured broker that faulted is `true` with
   * `nangoStatus: "error"`. Without it, "no broker" and "a broker that offers
   * no integration" were the same empty list, so no page could say plainly
   * that the pod has no broker (customers bring their own: decision 31365424).
   */
  providers: protectedProcedure
    .input(cpUrlInput)
    .query(({ ctx }) => listProviders(ctx)),

  /**
   * "Outils proposés à l'équipe": the tools the pod's owner or admin lets the
   * team connect their own accounts to (`connectors/team-tools.ts`).
   * `restricted: false` = never chosen, every tool is offered. Any signed-in
   * member reads it (they see only what is offered to them anyway);
   * `canManage` says whether this caller may change it.
   */
  teamTools: protectedProcedure.query(async ({ ctx }) => ({
    ...(await readTeamTools()),
    canManage: await isPodAdmin(requireUserId(ctx.userId)),
  })),

  /**
   * Where an APP asked to send the person back after they connect a tool
   * (`connect?return=<https>&app=<id>`, built by the pod's providers door for
   * an app). The address is followed only when it is one the app registered
   * (`connectors/app-return.ts`: https, its origin equal to the origin of a
   * registered redirect URI); `href: null` = stay in pod admin.
   */
  appReturn: protectedProcedure
    .input(
      z.object({
        app: z.string().min(1).max(200),
        return: z.string().min(1).max(APP_RETURN_MAX_CHARS),
      })
    )
    .query(async ({ input }) => ({
      href: await appReturnFor(input.app, input.return),
    })),

  /**
   * Choose the offered tools: `offered` = the provider keys (`providers[].id`),
   * `null` = offer every tool again. A pod admin signed in in person (never an
   * agent, a key or a Hub call, as the dictation engines).
   */
  setTeamTools: podAdminProcedure
    .input(
      z.object({
        offered: z
          .array(z.string().min(1).max(TEAM_TOOL_KEY_MAX))
          .max(TEAM_TOOLS_MAX)
          .nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(
        ctx,
        "Only a pod admin signed in to pod admin can choose the tools offered to the team."
      );
      return {
        ...(await updateTeamTools(requireUserId(ctx.userId), input.offered)),
        canManage: true,
      };
    }),

  /**
   * List the user's live connections. A failed read THROWS — an empty array
   * means the broker answered and the user has no connections.
   *
   * A deliberately SIDE-EFFECTING read: it is the client's post-OAuth refetch,
   * so it also materializes a missing provider tool, mirrors new connections
   * into the registry and enqueues their first sync. Every step is idempotent
   * (about four queries in steady state), and a mirror failure is logged
   * without failing the list the broker answered.
   */
  connections: protectedProcedure.input(cpUrlInput).query(async ({ ctx }) => {
    const broker = await requireBroker();
    const listed = await broker.listConnectionsResult(ctx.userId);
    if (!listed.ok) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: `Could not list connections (${listed.reason}): ${listed.error}`,
      });
    }
    const pendingInstall = await mirrorObservedConnections(
      ctx,
      broker,
      listed.connections
    );
    // A self-hosted pod gets no control-plane poke after an OAuth flow: this
    // refetch is where it learns what a (re)authorised connection may reach.
    if (broker.mode === "local") {
      await refreshUnreadConnectionScopes(broker, ctx.userId!).catch(
        (err: unknown) =>
          logger.warn(
            { err },
            "connections: could not refresh granted scopes (the list itself was returned)"
          )
      );
    }
    // Which account each connection is, by name: read for those with none (an
    // existing connection needs no reconnect) or a day-old one. Not awaited:
    // it calls a provider, and the list the broker answered must not wait.
    void refreshStaleAccountLabels(ctx.userId!);
    return annotatePendingInstall(listed.connections, pendingInstall);
  }),

  /**
   * Materialize the user's connected providers into canonical `tools` rows
   * (+ apply each provider's family capability template).
   *
   * A provider connection (Nango) IS a capability the AI/user can wield, so it
   * belongs in the `tools` table like every other capability. The actual logic
   * lives in the shared `materializeConnectorTools` (also called by the Hub-REST
   * connect door) — this procedure is the browser's trigger: the frontend calls
   * it on the Capabilities mount and after returning from the Connect flow.
   *
   * Intentionally NOT routed through checkPermissionOrPropose(): that gate exists
   * for AI/agent mutations. This is an operator-triggered reconciliation that only
   * materializes facts Nango already holds (the OAuth connection already happened),
   * and it runs on every window-focus — gating it would spam proposals for a no-op.
   * Race-safety + idempotency live in the materializer (pod-wide unique index on
   * `credential_ref`, mig 0132/0140; `hasVerbs` guard on template re-apply).
   */
  syncToolRows: protectedProcedure
    .input(cpUrlInput)
    .mutation(async ({ ctx }) => {
      const resolved = await resolveBroker("nango");
      if (!resolved.ok && resolved.reason === "not-configured") {
        // No broker on this pod — nothing to materialize (no-op).
        return { synced: 0, toolIds: [] as string[] };
      }
      const broker = await requireBroker();
      // Delegate to the ONE shared materializer (also used by the Hub-REST
      // connect door) so the browser and the CLI/agent take identical paths.
      const { synced, toolIds } = await materializeConnectorTools(ctx, broker);
      return { synced, toolIds };
    }),

  /**
   * Get a Connect session for the OAuth UI, through the broker. On a CP-managed
   * pod the CP stamps the pod's namespace and enforces the plan's connector
   * limit; an over-limit request is FORBIDDEN.
   *
   * `answerFor` — CONNECT-AND-ANSWER (`provide-connect.ts`): the session is
   * started to answer one owed `provide` ask for a connection. The person must
   * own the slot (the answer door's floor; never an agent key), the session is
   * pinned to the integration that IS the asked service, and when the new
   * connection appears in the registry the pod answers the slot itself —
   * wherever the OAuth finished (a phone's system browser included).
   */
  session: protectedProcedure
    .input(
      z
        .object({
          cpUrl: z.string().url().optional(),
          /** Restrict session to a single provider (skips Nango picker). */
          providerId: z.string().min(1).optional(),
          /**
           * RECONNECT: the caller's connection (broker id) this session
           * replaces. It is revoked once the new one appears; every other
           * account stays. Omitted = the session ADDS an account.
           */
          replaces: z.string().min(1).optional(),
          /** Workspace context for metadata (optional, defaults to user's primary workspace). */
          workspaceId: z.string().optional(),
          /** Answer this owed `provide` (connection) ask with the new connection. */
          answerFor: z
            .object({
              sessionId: z.string().uuid(),
              expectedLabel: z.string().min(1).max(500),
              /** `askFingerprint(ask)` of the ask the person is answering. */
              askFingerprint: z.string().min(1).max(64),
              /** The `askVersion` of that ask (absent on the slot = 1). */
              askVersion: z.number().int().positive().optional(),
            })
            .optional(),
        })
        .optional()
    )
    .mutation(async ({ ctx, input }) => {
      const broker = await requireBroker();
      const answerFor = input?.answerFor
        ? await resolveConnectAnswerFor(ctx, broker, {
            ...input.answerFor,
            providerId: input.providerId,
          })
        : null;

      let workspaceId = input?.workspaceId ?? "";
      if (!workspaceId) {
        // Resolve from DB when not supplied by client
        const database = await getDb();
        const ws = await database.query.workspaces.findFirst();
        workspaceId = ws?.id ?? "unknown";
      }

      // Validate the requested integration key is declared before passing it as
      // allowed_integrations — Nango rejects unknown keys. Fall back to "*" (the
      // picker) ONLY when the broker answered and genuinely doesn't declare it;
      // a failed lookup proves nothing about the key.
      let effectiveProvider = answerFor?.providerId ?? input?.providerId ?? "*";
      if (effectiveProvider !== "*" && !answerFor) {
        const declared = await broker.listIntegrationsResult();
        if (declared.ok) {
          const exists = declared.integrations.some(
            (i) => i.uniqueKey === effectiveProvider
          );
          if (!exists) effectiveProvider = "*";
        }
      }

      // A reconnect is pinned to the replaced account's own provider.
      let replacing: SyncConnectorConnection[] | null = null;
      if (input?.replaces) {
        const listed = await broker.listConnectionsResult(ctx.userId);
        if (!listed.ok) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: `Could not verify the connection (${listed.reason}): ${listed.error}`,
          });
        }
        const own = listed.connections.find(
          (c) => c.connectionId === input.replaces
        );
        if (!own) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Connection not found",
          });
        }
        if (effectiveProvider !== "*" && effectiveProvider !== own.provider) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "That connection is for another service.",
          });
        }
        effectiveProvider = own.provider;
        replacing = listed.connections;
      }

      // The team's choice of tools (`connectors/team-tools.ts`): a member
      // starts a NEW connection only to an offered tool. A reconnect of an
      // account they hold, and an owner or admin, are never refused.
      if (!replacing) {
        const notOffered = await teamToolRefusal(ctx.userId, effectiveProvider);
        if (notOffered) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: notOffered.error,
            cause: { reasonCode: notOffered.code },
          });
        }
      }

      let session: Awaited<ReturnType<ConnectionBroker["createSession"]>>;
      try {
        session = await broker.createSession(
          ctx.userId,
          effectiveProvider,
          workspaceId
        );
      } catch (err) {
        if (err instanceof BrokerRefusalError) {
          throw new TRPCError({
            code:
              err.code === "CONNECTOR_LIMIT"
                ? "FORBIDDEN"
                : "PRECONDITION_FAILED",
            message: err.message,
          });
        }
        logger.error(
          { err, providerId: input?.providerId, mode: broker.mode },
          "Connect session failed"
        );
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message:
            "Could not start a connection session. A pod admin needs to check that the integration is fully configured.",
        });
      }
      if (replacing) {
        // The replaced account needs its registry row to carry the request.
        await reconcileLiveConnections(ctx.userId, replacing);
        await requestConnectionReplacement(
          ctx.userId,
          input!.replaces!,
          replacing
        );
      } else {
        // Adding an account: an abandoned reconnect must not claim it.
        await cancelConnectionReplacements(
          ctx.userId,
          effectiveProvider === "*" ? undefined : effectiveProvider
        );
      }
      if (answerFor) {
        await recordProvideConnectIntent({
          sessionId: answerFor.sessionId,
          userId: ctx.userId,
          label: answerFor.expectedLabel,
          provider: answerFor.providerId,
          askFingerprint: answerFor.askFingerprint,
          askVersion: answerFor.askVersion,
        });
      }
      return {
        token: session.sessionToken,
        // The public-facing Connect URL for browser use, never an internal API
        // host the browser cannot reach. The CP broker returns a full link.
        nangoHost: broker.getConnectUrl() ?? undefined,
        connectLink: session.redirectUrl,
        ...(answerFor
          ? {
              answerFor: {
                sessionId: answerFor.sessionId,
                expectedLabel: answerFor.expectedLabel,
                providerId: answerFor.providerId,
              },
            }
          : {}),
      };
    }),

  /**
   * Disconnect one of the caller's own connections through the broker.
   */
  disconnect: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().min(1),
        cpUrl: z.string().url().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const broker = await requireBroker();
      const outcome = await disconnectOwnedConnection({
        broker,
        userId: ctx.userId,
        connectionId: input.connectionId,
      });
      if (!outcome.ok) {
        throw new TRPCError({
          code:
            outcome.reason === "not_found"
              ? "NOT_FOUND"
              : "INTERNAL_SERVER_ERROR",
          message: outcome.error,
        });
      }
      return {
        success: true,
        ...(outcome.alreadyGone ? { alreadyGone: true as const } : {}),
      };
    }),

  /**
   * Remove a key-only source (`connectors.sources` row with `keyOnly`): the
   * keys of one capability held by one owner. Its id is a `secrets` id, never a
   * broker connection id, so `disconnect` (broker list only) cannot find it.
   * Each key goes through the capability credential-remove door. NOT_FOUND =
   * no such live key (already removed); FORBIDDEN = not the owner and not pod
   * admin, nothing removed.
   */
  removeKeySource: protectedProcedure
    .input(z.object({ sourceId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const out = await removeKeySource({
        sourceId: input.sourceId,
        actorUserId: ctx.userId,
      });
      if (!out.ok) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This key source was not found. It may already be removed.",
        });
      }
      return { success: true as const, removed: out.removed };
    }),

  /**
   * On-demand "sync this connection now → proposal" (Universal Intake P4).
   *
   * Pulls records for a connected Nango source (connection + model) and routes
   * them through the canonical import ENGINE so the sync lands as ONE governed
   * `import.graph` proposal (review-gated), never a direct write. This is the
   * connector→import bridge — the missing caller for `fetchRecords`.
   *
   * On-demand only; no scheduling (a later phase). Local-Nango only: requires a
   * configured self-hosted Nango on this pod (same gate as the sibling
   * connection procedures).
   */
  syncToImport: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().min(1),
        model: z.string().min(1),
        /** Workspace the resulting proposal is scoped to (defaults to primary). */
        workspaceId: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const localNango = await getLocalNango();
      if (!localNango) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Connector→import sync requires self-hosted Nango configured on this pod.",
        });
      }

      const workspaceId = await resolveImportWorkspaceId(
        ctx.userId,
        input.workspaceId
      );

      const result = await syncConnectionToImport({
        ctx: {
          workspaceId,
          userId: ctx.userId,
          trpcCtx: ctx as unknown as Record<string, unknown>,
        },
        connectionId: input.connectionId,
        model: input.model,
        connector: localNango,
      });

      return result;
    }),

  /**
   * Returns the configured/not-configured status of each enrichment provider.
   * Checks workspace settings first (user-configured keys), then env vars.
   */
  enrichmentProviders: protectedProcedure.query(async () => {
    const keys = await getEnrichmentKeys();
    return [
      {
        name: "apollo" as const,
        displayName: "Apollo.io",
        description: "People & company search",
        envVar: "APOLLO_API_KEY",
        capabilities: ["person", "company"] as const,
        configured:
          enrichmentProviderRegistry
            .get("apollo")
            ?.isConfigured(keys.apolloApiKey ?? undefined) ?? false,
        hasCustomKey: !!keys.apolloApiKey,
      },
      {
        name: "apify" as const,
        displayName: "Apify",
        description: "Web scraping & lead generation",
        envVar: "APIFY_API_TOKEN",
        capabilities: ["person", "company", "leads"] as const,
        configured:
          enrichmentProviderRegistry
            .get("apify")
            ?.isConfigured(keys.apifyToken ?? undefined) ?? false,
        hasCustomKey: !!keys.apifyToken,
      },
    ];
  }),

  /**
   * Save enrichment provider API keys.
   * Pass undefined to leave an existing key unchanged; pass empty string to clear it.
   *
   * SECURITY: requires admin/owner of the named workspace — see
   * `requirePodConnectorWorkspace`.
   *
   * ⚠️ STORAGE DEBT: these keys still land in the PLAINTEXT `settings.enrichment`
   * blob. Unlike nango/messaging, enrichment has NO established vault serviceId
   * or vault-reading resolver, so moving it is a design decision (new serviceId
   * convention + a rewrite of `getEnrichmentKeys` and the providers status
   * endpoint) rather than a mirror of an existing pattern — deliberately left
   * for a follow-up wave. The read-door projection (`CLIENT_SAFE_SETTINGS_KEYS`
   * in workspaces.ts) already stops these keys reaching clients; this gate stops
   * arbitrary users writing them.
   */
  saveEnrichmentKeys: podAdminProcedure
    .meta(doorMeta({ class: "admin", target: { on: "pod" } }))
    .input(
      z.object({
        apolloApiKey: z.string().optional(),
        apifyToken: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const database = await getDb();
      const ws = await requirePodConnectorWorkspace();

      const existing = ((ws.settings as Record<string, unknown>)?.enrichment ??
        {}) as Record<string, unknown>;
      const merged = {
        ...existing,
        ...(input.apolloApiKey !== undefined
          ? { apolloApiKey: input.apolloApiKey || null }
          : {}),
        ...(input.apifyToken !== undefined
          ? { apifyToken: input.apifyToken || null }
          : {}),
      };

      await database
        .update(workspaces)
        .set({
          settings: drizzleSql`COALESCE(settings, '{}'::jsonb) || ${JSON.stringify({ enrichment: merged })}::jsonb`,
        })
        .where(eq(workspaces.id, ws.id));

      return { success: true };
    }),

  /**
   * The messaging service's connection state (never a key). The ONE Unipile
   * connection is the installed `unipile-linkedin` capability's v2 key — set
   * on the capability, so there is no save door here.
   */
  getMessagingConfig: protectedProcedure.query(() =>
    describeMessagingService()
  ),

  /**
   * Probe for sibling services on the same parent domain as PUBLIC_URL.
   * e.g. pod at https://pod.team.acme.xyz → checks https://nango.team.acme.xyz
   * No user-supplied URLs — derived from the pod's own PUBLIC_URL env var only.
   */
  autodiscover: protectedProcedure.query(async () => {
    const publicUrl = process.env.PUBLIC_URL?.trim();
    // "Configured" here means a LOCAL Nango key — a CP-brokered pod has none.
    const resolvedBroker = await resolveBroker("nango");
    const localNango =
      resolvedBroker.ok && resolvedBroker.source !== "control-plane"
        ? true
        : null;

    let nangoCandidate: {
      url: string;
      reachable: boolean;
      configured: boolean;
    } | null = null;

    if (publicUrl) {
      let parsed: URL | null = null;
      try {
        parsed = new URL(publicUrl);
      } catch {
        // invalid PUBLIC_URL — skip discovery
      }

      if (parsed) {
        const parts = parsed.hostname.split(".");
        // Need at least 3 parts (sub.domain.tld) to swap the first label
        if (parts.length >= 3) {
          const parent = parts.slice(1).join(".");
          const candidateUrl = `${parsed.protocol}//nango.${parent}`;

          let reachable = false;
          try {
            // Try /healthz first, then root — accept any HTTP response (even 401/403)
            const res = await fetch(`${candidateUrl}/healthz`, {
              method: "HEAD",
              signal: AbortSignal.timeout(3000),
            }).catch(() =>
              fetch(candidateUrl, {
                method: "HEAD",
                signal: AbortSignal.timeout(3000),
              })
            );
            reachable = res.status < 500;
          } catch {
            reachable = false;
          }

          nangoCandidate = {
            url: candidateUrl,
            reachable,
            configured: localNango !== null,
          };
        }
      }
    }

    return {
      nango: nangoCandidate ?? {
        url: null,
        reachable: false,
        configured: localNango !== null,
      },
    };
  }),

  /**
   * Get Nango self-hosted configuration status (secrets never returned).
   *
   * Reads VAULT → env → `settings.nango`, the same precedence as
   * `resolveNangoConnector()`. Keeping this in step with the resolver is what
   * stops the "saved but not configured" ghost: `saveNangoConfig` now writes to
   * the vault, so a settings-only status check would report "not configured"
   * immediately after a successful save.
   *
   * `workspaceId` is optional for backwards compatibility with existing callers;
   * when omitted this keeps the legacy unordered `findFirst()` behaviour. Pass
   * it to get a status that matches the workspace you saved to.
   */
  getNangoConfig: protectedProcedure
    .input(z.object({ workspaceId: z.string().uuid().optional() }).optional())
    .query(async ({ input, ctx }) => {
      const database = await getDb();
      // A caller-supplied workspaceId is a lens, never a grant: require
      // membership of THAT workspace before reporting its connector status
      // (host / connectUrl / fromEnv is infrastructure detail).
      if (input?.workspaceId) {
        const membership = await getWorkspaceMembership(
          database,
          input.workspaceId,
          ctx.userId
        );
        if (!membership) throw new TRPCError({ code: "FORBIDDEN" });
      }
      const ws = await database.query.workspaces.findFirst({
        ...(input?.workspaceId
          ? { where: eq(workspaces.id, input.workspaceId) }
          : {}),
        columns: { settings: true, ownerId: true },
      });

      const vaultCfg = ws?.ownerId
        ? await getServiceSecret("nango-connector", ws.ownerId)
        : null;
      const cfg = ((ws?.settings as Record<string, unknown>)?.nango ??
        {}) as Record<string, unknown>;

      const hasSecretKey =
        !!vaultCfg?.secretKey ||
        !!process.env.NANGO_SECRET_KEY ||
        !!(cfg.secretKey as string | undefined);
      const fromEnv =
        !vaultCfg?.secretKey &&
        !cfg.secretKey &&
        !!process.env.NANGO_SECRET_KEY;
      return {
        configured: hasSecretKey,
        hasSecretKey,
        host:
          vaultCfg?.host ??
          process.env.NANGO_HOST ??
          (cfg.host as string | undefined) ??
          null,
        connectUrl:
          vaultCfg?.connectUrl ??
          process.env.NANGO_CONNECT_URL ??
          (cfg.connectUrl as string | undefined) ??
          null,
        fromEnv,
      };
    }),

  /**
   * Save self-hosted Nango credentials to the VAULT (server-encrypted).
   * Pass undefined to leave a key unchanged; pass empty string to clear it.
   *
   * SECURITY: requires admin/owner of the named workspace. Previously this was
   * an ungated `protectedProcedure` writing to an arbitrary workspace picked by
   * an unordered `findFirst()` — see `resolvePodConnectorWorkspace`.
   *
   * STORAGE: writes to the vault under `(workspace.ownerId, "nango-connector")`,
   * NOT into the plaintext `settings.nango` JSONB blob. Existing `settings.nango`
   * values are deliberately left in place (no migration in this wave) — the
   * resolver still falls back to them, so live/self-hosted pods keep working.
   */
  saveNangoConfig: podAdminProcedure
    .meta(doorMeta({ class: "admin", target: { on: "pod" } }))
    .input(
      z.object({
        secretKey: z.string().optional(),
        host: z.string().optional(),
        connectUrl: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      refuseOnBrokeredPod();
      const ws = await requirePodConnectorWorkspace();
      assertVaultWritable();
      const ownerId = vaultOwnerFor(ws);

      // Merge over what the vault already holds, so an omitted field is
      // "leave unchanged" and an empty string clears it — same contract as before.
      const existing =
        (await getServiceSecret("nango-connector", ownerId)) ?? {};
      const merged: Record<string, string> = { ...existing };
      for (const key of ["secretKey", "host", "connectUrl"] as const) {
        const value = input[key];
        if (value === undefined) continue;
        if (value === "") delete merged[key];
        else merged[key] = value;
      }

      await upsertServiceSecret(
        "nango-connector",
        ownerId,
        "Nango (self-hosted)",
        merged
      );

      return { success: true };
    }),

  /**
   * Migrate the pod's `NANGO_*` env credential into the vault (idempotent).
   *
   * The path off the deprecated env tier: copies the existing env key into the
   * vault so it hot-reloads and the `.env` value can be removed on the next
   * deploy without stranding the pod. No-op when the vault already holds a key
   * or env supplies none — safe to run any number of times.
   */
  migrateNangoToVault: podAdminProcedure
    .meta(doorMeta({ class: "admin", target: { on: "pod" } }))
    .mutation(async () => {
      // No cache bust needed: the Nango credential is resolved fresh from the
      // vault on every call (`resolveNangoConnectorResult`), so the freshly-
      // vaulted key wins on the very next resolve.
      return migrateNangoEnvToVault();
    }),

  /**
   * Enrich an entity using an external enrichment provider (Apify, Apollo.io).
   * Returns structured data that the caller can merge into entity properties.
   */
  enrich: protectedProcedure
    .input(
      z.object({
        provider: z.enum(["apify", "apollo"]),
        capability: z.enum(["person", "company", "leads"]),
        input: z.record(z.string(), z.unknown()),
        /**
         * When true, the enrichment results ALSO flow into the unified governed
         * import sink (one reviewable `import.graph` proposal) — the SAME path
         * Nango records take. The raw `results` are still returned so callers
         * that merge inline keep working; `proposalId` carries the sink proposal.
         */
        landInPod: z.boolean().optional(),
        /** Workspace to land the proposal in (asserted as a write scope). */
        workspaceId: z.string().optional(),
        /** Session to attach the landed proposal to. */
        sessionId: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const keys = await getEnrichmentKeys();
      const apiKey =
        input.provider === "apollo"
          ? (keys.apolloApiKey ?? undefined)
          : (keys.apifyToken ?? undefined);

      const provider = enrichmentProviderRegistry.get(input.provider);
      if (!provider) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `Enrichment provider "${input.provider}" not registered`,
        });
      }
      if (!provider.isConfigured(apiKey)) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `Enrichment provider "${input.provider}" is not configured — add an API key in Settings → Enrichment`,
        });
      }
      if (!provider.capabilities.includes(input.capability)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Provider "${input.provider}" does not support capability "${input.capability}"`,
        });
      }

      let results: Awaited<ReturnType<typeof provider.enrich>>;
      try {
        results = await provider.enrich(input.input, apiKey);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Enrichment request failed";
        logger.warn(
          { provider: input.provider, err },
          "Enrichment provider error"
        );
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message });
      }

      // Enrichment results land through the governed import sink (a reviewable
      // proposal). Opt-in via `landInPod`; without the flag the inline-merge
      // caller's behaviour is unchanged.
      let proposalId: string | null = null;
      if (input.landInPod) {
        const workspaceId = await resolveImportWorkspaceId(
          ctx.userId,
          input.workspaceId
        );
        const landed = await pullToImport({
          ctx: {
            workspaceId,
            userId: ctx.userId,
            trpcCtx: ctx as unknown as Record<string, unknown>,
            sessionId: input.sessionId ?? null,
          },
          // Read via the registry-keyed enrichment connector (apify/apollo).
          connector: input.provider,
          request: {
            kind: "enrichment",
            capability: input.capability,
            input: input.input,
            apiKey,
          },
        });
        proposalId = landed.proposalId;
      }

      return { results, proposalId };
    }),

  /**
   * Probe every external service and return real health status.
   * Used by the settings health panel so users can see exactly what's
   * failing and why without reading server logs.
   */
  diagnose: protectedProcedure.query(async () => {
    type ServiceHealth = {
      configured: boolean;
      reachable: boolean;
      authenticated: boolean;
      error: string | null;
    };

    async function probeNango(): Promise<ServiceHealth> {
      const resolved = await resolveBroker("nango");
      if (!resolved.ok) {
        const notConfigured = resolved.reason === "not-configured";
        return {
          configured: !notConfigured,
          reachable: false,
          authenticated: false,
          error: notConfigured
            ? "No connection broker configured"
            : `${resolved.reason}: ${resolved.error}`,
        };
      }
      const result = await resolved.broker.probe();
      return { configured: true, ...result };
    }

    async function probeUnipile(): Promise<ServiceHealth> {
      // An installed key the pod cannot read throws: report it, never as
      // "not configured" and never by failing every other row.
      const connector = await getMessagingConnector().catch(
        (err: unknown) => err as Error
      );
      if (connector instanceof Error)
        return {
          configured: true,
          reachable: false,
          authenticated: false,
          error: connector.message,
        };
      if (!connector)
        return {
          configured: false,
          reachable: false,
          authenticated: false,
          error: UNIPILE_NOT_CONFIGURED_MESSAGE,
        };
      // TODO: becomes a capability cast (Credentialed/probe()).
      const result = await (connector as UnipileConnector).probe();
      return { configured: true, ...result };
    }

    async function probeApollo(
      apiKey: string | null | undefined
    ): Promise<ServiceHealth> {
      if (!apiKey)
        return {
          configured: false,
          reachable: false,
          authenticated: false,
          error: "No API key configured",
        };
      try {
        const res = await fetch("https://api.apollo.io/v1/auth/health", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ api_key: apiKey }),
          signal: AbortSignal.timeout(8000),
        });
        if (res.status === 401 || res.status === 403) {
          return {
            configured: true,
            reachable: true,
            authenticated: false,
            error: "Invalid API key",
          };
        }
        if (!res.ok) {
          return {
            configured: true,
            reachable: true,
            authenticated: false,
            error: `Apollo returned ${res.status}`,
          };
        }
        return {
          configured: true,
          reachable: true,
          authenticated: true,
          error: null,
        };
      } catch (err) {
        return {
          configured: true,
          reachable: false,
          authenticated: false,
          error: `Cannot reach Apollo: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    async function probeApify(
      token: string | null | undefined
    ): Promise<ServiceHealth> {
      if (!token)
        return {
          configured: false,
          reachable: false,
          authenticated: false,
          error: "No token configured",
        };
      try {
        const res = await fetch(
          `https://api.apify.com/v2/users/me?token=${token}`,
          {
            signal: AbortSignal.timeout(8000),
          }
        );
        if (res.status === 401 || res.status === 403) {
          return {
            configured: true,
            reachable: true,
            authenticated: false,
            error: "Invalid token",
          };
        }
        if (!res.ok) {
          return {
            configured: true,
            reachable: true,
            authenticated: false,
            error: `Apify returned ${res.status}`,
          };
        }
        return {
          configured: true,
          reachable: true,
          authenticated: true,
          error: null,
        };
      } catch (err) {
        return {
          configured: true,
          reachable: false,
          authenticated: false,
          error: `Cannot reach Apify: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    const keys = await getEnrichmentKeys();
    const [nango, unipile, apollo, apify] = await Promise.all([
      probeNango(),
      probeUnipile(),
      probeApollo(keys.apolloApiKey),
      probeApify(keys.apifyToken),
    ]);

    return { nango, unipile, apollo, apify };
  }),

  /**
   * Diagnostic: returns what the pod sees for CP connection settings.
   * Helps debug provisioning issues.
   */
  status: protectedProcedure.query(async () => {
    // The pod's Control Plane link and plan — pod-level records
    // (`@synap/database` utils/control-plane-link.ts), never a workspace's.
    const [link, plan] = await Promise.all([
      readControlPlaneLink(),
      readControlPlaneEntitlement(),
    ]);
    const allowedUrls: string[] = [];
    if (link?.url) allowedUrls.push(link.url);
    if (config.server.controlPlaneUrl)
      allowedUrls.push(config.server.controlPlaneUrl);
    return {
      controlPlane: {
        url: link?.url ?? null,
        podId: link?.podId ?? null,
        tier: plan?.tier ?? null,
        hasSettings: !!link,
      },
      allowedCpUrls: allowedUrls,
      envVar: config.server.controlPlaneUrl ?? null,
    };
  }),

  /**
   * Sync status per connection × kind, from the ONE sync door.
   * `lastSyncedAt` / `entityCount` are kept for existing connector cards.
   */
  syncStatus: protectedProcedure.query(async ({ ctx }) => {
    // Scoped to the caller's OWN connections inside the door: a per-connection
    // row carries another member's error / proposal / counts.
    const rows = await getConnectionSyncStatus({ userId: ctx.userId });
    return rows.map((r) => ({
      ...r,
      lastSyncedAt: r.lastRunAt ? new Date(r.lastRunAt) : null,
      entityCount: r.counts ? r.counts.created + r.counts.merged : 0,
    }));
  }),

  /**
   * ONE list of the connections the caller may see, over the five stores that
   * each mean "an outside service sends data in" (broker connections, inbound
   * webhook sources, token-URL tool webhooks, feed pollers, and the signed-in
   * person's own GitHub installations). Each row:
   * `{id, store, provider, name, binding, workspaceId, ownerUserId,
   * intakes[{type, mode, state, lastArrivalAt}], state, href}`.
   * `whose: "mine"` (default) = the caller's own; `"everyone"` = pod admin only
   * (FORBIDDEN otherwise). A store whose read failed is named in `unavailable`:
   * its rows are missing, not zero. `services` is the same rows grouped, one
   * entry per service (or per unattached address) with each way in as a
   * `connections[{kind: account|key|webhook|feed, ...}]` entry. Additive: the
   * doors above are unchanged.
   */
  sources: protectedProcedure
    .input(SourcesInputSchema)
    .query(async ({ ctx, input }) => {
      if (input.whose === "everyone") await assertPodAdmin(ctx.userId);
      return listSources({
        userId: ctx.userId,
        access: AccessContext.from(ctx),
        signedInPerson: isSignedInPerson(ctx),
        whose: input.whose,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        ...(input.landedConnectionId
          ? { landedConnectionId: input.landedConnectionId }
          : {}),
      });
    }),

  /**
   * ONE connection (account, key, webhook or feed): its row from the same
   * unified rows as `sources`, what uses it (`usedBy`, `unavailable` when that
   * read failed, never an empty list), the moves that apply (`actions`) and
   * when it was last used. A member reads their own; a pod admin every row
   * `sources({whose: "everyone"})` lists; anyone else gets NOT_FOUND.
   */
  connection: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      try {
        return await readConnection({
          id: input.id,
          userId: ctx.userId,
          scope: {
            access: AccessContext.from(ctx),
            signedInPerson: isSignedInPerson(ctx),
          },
        });
      } catch (err) {
        if (err instanceof ConnectionNotFoundError)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "This connection was not found.",
          });
        if (err instanceof ConnectionUnreadError)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Connections could not be read.",
          });
        throw err;
      }
    }),

  /**
   * The connections of ONE anchor (a service, or a tool / capability page):
   * the same connection rows as `sources`, narrowed, so a page can list them
   * as a row. A member reads their own; a pod admin every row `everyone`
   * lists. `unavailable` names a store whose read failed (its connections are
   * missing); with nothing to show and a failed store this is an error, never
   * an empty list.
   */
  connectionsFor: protectedProcedure
    .input(ConnectionsForInputSchema)
    .query(async ({ ctx, input }) => {
      try {
        return await connectionsFor({
          anchor: input.anchor,
          userId: ctx.userId,
          scope: {
            access: AccessContext.from(ctx),
            signedInPerson: isSignedInPerson(ctx),
          },
        });
      } catch (err) {
        if (err instanceof ConnectionsUnreadError)
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Connections could not be read.",
          });
        throw err;
      }
    }),

  /**
   * Who can bring one INTAKE type in (`mail`, `booking`, or an alias such as
   * `email.thread`): one list, connected first, then installed, then
   * installable from the catalog. A source whose read failed is named in
   * `unavailable`: its offers are missing, not zero.
   */
  intakeOffers: protectedProcedure
    .input(IntakeOffersInputSchema)
    .query(async ({ ctx, input }) => {
      const result = await listIntakeOffers({
        userId: ctx.userId,
        caller: ctx,
        intake: input.intake,
        readProviders: () => listProviders(ctx),
        ...(isPersonSession(ctx)
          ? { readCodeHost: () => readCodeHostState(ctx.userId) }
          : {}),
      });
      // The team's choice of tools: an offer a member may not start is not
      // drawn (what they already hold stays). `listProviders` already
      // narrowed the broker's own; this narrows the installed and catalog
      // offers that name the same provider.
      const teamTools = await readTeamTools();
      if (!teamTools.restricted || (await isPodAdmin(ctx.userId))) {
        return result;
      }
      return {
        ...result,
        offers: result.offers.filter(
          (o) =>
            o.state === "connected" ||
            !o.providerId ||
            teamTools.offered.includes(o.providerId)
        ),
      };
    }),

  /**
   * "Set up for you" after a tool is connected: the automations and playbooks
   * that USE it (by `{ toolId }` or `{ provider }`). `inPod` = the caller's own
   * that are not on (draft, paused, off) plus `alreadyOn`; `catalog` = packages
   * not on the pod whose definition requires the tool's capability. Each level
   * is `{ ok: false, reason }` when its read failed, never an empty list;
   * `catalog.unmatchable` counts catalog rows that carry no definition.
   * NOT_FOUND for a tool the caller cannot see.
   *
   * Also by `{ sourceConfigId }` (a followed feed or API) or `{ webhookSourceId }`
   * (an incoming webhook): the automations whose trigger is an arrival from
   * that source or that kind of source, and the catalog automations that
   * declare it by tag (`arrives:feed`; `arrives:webhook` + `source:<name>`).
   * `source` names what was read; `tool` is empty. NOT_FOUND for a source the
   * caller cannot see.
   */
  setupOffers: protectedProcedure
    .input(SetupOffersInputSchema)
    .query(async ({ ctx, input }) => {
      const result = await listSetupOffers(ctx, input);
      if (result === "not_found")
        throw new TRPCError({ code: "NOT_FOUND", message: "Tool not found" });
      return result;
    }),

  /**
   * Switch on the setup offers the person kept (`setupOffers` names them), each
   * through its own existing door: `automations.activate`, `playbooks.update`
   * (status active), `marketplace.install`. Every offer is re-matched against
   * the offers the read returns now. Per offer: `applied`, `proposed` (a door
   * filed a proposal: that is success, `proposalId` names it) or `failed`
   * (`reason`). One failing never stops the others. NOT_FOUND for a tool the
   * caller cannot see. What an applied offer does once on is judged per verb
   * at run time (see `apply-setup-offers.ts`); `readOnly` echoes the read's claim.
   */
  applySetupOffers: protectedProcedure
    .input(ApplySetupOffersInputSchema)
    .mutation(async ({ ctx, input }) => {
      const [
        { automationsRouter },
        { playbooksRouter },
        { marketplaceRouter },
      ] = await Promise.all([
        import("./automations.js"),
        import("./playbooks.js"),
        import("./marketplace.js"),
      ]);
      const result = await applySetupOffers(ctx, input, {
        activateAutomation: async (id, mode) => {
          const caller = automationsRouter.createCaller(ctx);
          if (mode) {
            // The stamp first, so no run happens unasked. Not "updated" (an
            // agent's edit proposes): that outcome is the answer, nothing is
            // switched on.
            const stamped = (await caller.update({
              id,
              metadata: {
                governance: { forceProposeWrites: mode === "ask_first" },
              },
            })) as { status: string; proposalId?: string };
            if (stamped.status !== "updated") return stamped;
          }
          return (await caller.activate({ id })) as {
            status: string;
            proposalId?: string;
          };
        },
        activatePlaybook: async (id, mode) => {
          let metadata: Record<string, unknown> | undefined;
          if (mode) {
            const [row] = await db
              .select({ metadata: playbooksTable.metadata })
              .from(playbooksTable)
              .where(eq(playbooksTable.id, id))
              .limit(1);
            const governance =
              (row?.metadata as { governance?: Record<string, unknown> } | null)
                ?.governance ?? {};
            metadata = {
              governance: {
                ...governance,
                forceProposeWrites: mode === "ask_first",
              },
            };
          }
          const out = (await playbooksRouter.createCaller(ctx).update({
            id,
            status: "active",
            ...(metadata ? { metadata } : {}),
          })) as { status?: string; proposalId?: string };
          return {
            status: out.status ?? "applied",
            proposalId: out.proposalId,
          };
        },
        installPackage: ({ kind, slug, workspaceId }) =>
          marketplaceRouter.createCaller(ctx).install({
            kind: kind as never,
            slug,
            ...(workspaceId ? { workspaceId } : {}),
          }) as Promise<{
            status: string;
            proposalId?: string;
          }>,
      });
      if (result === "not_found")
        throw new TRPCError({ code: "NOT_FOUND", message: "Tool not found" });
      return result;
    }),

  /**
   * "Not now" on the setup offers (decision 6fa8eb11): remembers these offers
   * as declined for the caller, so `setupOffers` leaves them out from now on,
   * including after a second account of the same tool. Nothing is switched off
   * or removed: the automation or playbook keeps its own page, a package stays
   * in the market. The caller's own preferences row only.
   */
  declineSetupOffers: protectedProcedure
    .input(DeclineSetupOffersInputSchema)
    .mutation(({ ctx, input }) =>
      declineSetupOffers({ userId: ctx.userId }, input.offers)
    ),

  /**
   * "Keep syncing automatically" for one of the caller's connections
   * (`connectionId` = the registry row id). On mints the connection's `auto`
   * rule from its approved first import; off revokes it. NOT_FOUND for another
   * user's or a deleted row; PRECONDITION_FAILED before any import was approved.
   */
  setKeepSyncing: credentialProcedure
    .input(presenceInput)
    .input(z.object({ connectionId: z.string().min(1), enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const outcome = await setConnectionKeepSyncing({
        userId: ctx.userId,
        connectionId: input.connectionId,
        enabled: input.enabled,
      });
      if (!outcome.ok) {
        throw new TRPCError({
          code:
            outcome.reason === "not_found"
              ? "NOT_FOUND"
              : "PRECONDITION_FAILED",
          message: outcome.error,
        });
      }
      return {
        enabled: outcome.enabled,
        ...(outcome.ruleId ? { ruleId: outcome.ruleId } : {}),
      };
    }),

  /**
   * "Sync now" for the caller's own connections. `connectionId` is the registry
   * row id (the id `syncStatus` rows carry); with only `provider`, every one of
   * the caller's connections for it. Another user's or a deleted row is
   * NOT_FOUND. A queue fault surfaces as an error, never as `enqueued`.
   */
  syncNow: protectedProcedure
    .input(
      z
        .object({
          connectionId: z.string().min(1).optional(),
          provider: z.string().min(1).optional(),
        })
        .refine((v) => !!v.connectionId || !!v.provider, {
          message: "connectionId or provider is required",
        })
    )
    .mutation(async ({ ctx, input }) => {
      const outcome = await enqueueManualConnectionSync({
        userId: ctx.userId,
        connectionId: input.connectionId,
        provider: input.provider,
      });
      if (!outcome.ok) {
        throw new TRPCError({ code: "NOT_FOUND", message: outcome.error });
      }
      // A debounced connection already has a sync queued or running — a normal
      // state, reported in `debounced`, never thrown. Only real failures throw.
      return {
        enqueued: outcome.queued > 0,
        count: outcome.queued,
        debounced: outcome.debounced,
      };
    }),

  /**
   * Intake rules of one of the caller's connections (Sources design S3): per
   * kind it brings, the person's rules (what it does NOT take, applied before
   * anything is written) and the rules the tool's author suggests (off until
   * accepted). `connectionId` is the registry row id; another user's or a
   * deleted row is NOT_FOUND.
   */
  intakeRules: protectedProcedure
    .input(z.object({ connectionId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const outcome = await readConnectionIntake({
        userId: ctx.userId,
        connectionId: input.connectionId,
      });
      if (!outcome.ok) {
        throw new TRPCError({ code: "NOT_FOUND", message: outcome.error });
      }
      return {
        connectionId: outcome.connectionId,
        provider: outcome.provider,
        kinds: outcome.kinds,
      };
    }),

  /**
   * Replace the caller's intake rules for one kind of one connection (accepting
   * a suggested rule = sending it in `exclude`). The next run applies them;
   * nothing already in the pod changes. Invalid rules are BAD_REQUEST, a kind
   * this connection does not map is BAD_REQUEST, another user's row NOT_FOUND.
   */
  setIntakeRules: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().min(1),
        kind: z.string().min(1),
        exclude: z.array(z.unknown()).max(50),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const outcome = await setConnectionIntakeRules({
        userId: ctx.userId,
        connectionId: input.connectionId,
        kind: input.kind,
        exclude: input.exclude,
      });
      if (!outcome.ok) {
        throw new TRPCError({
          code: outcome.reason === "not_found" ? "NOT_FOUND" : "BAD_REQUEST",
          message: outcome.error,
        });
      }
      return { kind: outcome.kind, exclude: outcome.exclude };
    }),

  /**
   * Choose the space ONE declared record kind (`record.<kind>`) of the caller's
   * connection lands in; `spaceId: null` clears the choice. A PERSON's act: an
   * agent key is refused (FORBIDDEN). The stored intake rules stay. Another
   * user's row is NOT_FOUND; a key the tool does not declare, a space the
   * caller cannot write in, or one without the kind is BAD_REQUEST.
   */
  setLandingSpace: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().min(1),
        kind: z.string().min(1),
        spaceId: z.string().uuid().nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (isAgentCaller(ctx)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person can choose where a source's records land: an agent key cannot.",
        });
      }
      const outcome = await setConnectionLandingSpace({
        userId: ctx.userId,
        connectionId: input.connectionId,
        kind: input.kind,
        spaceId: input.spaceId,
      });
      if (!outcome.ok) {
        throw new TRPCError({
          code: outcome.reason === "not_found" ? "NOT_FOUND" : "BAD_REQUEST",
          message: outcome.error,
        });
      }
      return { kind: outcome.kind, spaceId: outcome.spaceId };
    }),

  /**
   * Pause or resume ONE of the caller's connected sources: a paused source's
   * scheduled sync reads nothing and writes nothing, for every kind it brings;
   * resuming continues where it stopped. The person's rules and the "lands
   * without asking" permission are untouched. A PERSON's act: an agent or an
   * API key is refused (FORBIDDEN). Another user's or a deleted row is
   * NOT_FOUND.
   */
  setPaused: protectedProcedure
    .input(z.object({ connectionId: z.string().min(1), paused: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      if (!isPersonSession(ctx)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person can pause or resume a source: an agent or a key cannot.",
        });
      }
      const outcome = await setConnectionPaused({
        userId: ctx.userId,
        connectionId: input.connectionId,
        paused: input.paused,
      });
      if (!outcome.ok) {
        throw new TRPCError({ code: "NOT_FOUND", message: outcome.error });
      }
      return { paused: outcome.paused };
    }),

  /**
   * "Try before saving": one page (at most 50) of the kind read the way its
   * first import reads it, through the given rules (else the stored ones):
   * what would come in and what each rule would skip. Writes nothing. A
   * mutation because it calls the provider, never refetched on its own.
   */
  intakeDryRun: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().min(1),
        kind: z.string().min(1),
        exclude: z.array(z.unknown()).max(50).optional(),
        limit: z.number().int().min(1).max(INTAKE_DRY_RUN_MAX).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const outcome = await dryRunConnectionIntake({
        userId: ctx.userId,
        connectionId: input.connectionId,
        kind: input.kind,
        ...(input.exclude !== undefined ? { exclude: input.exclude } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });
      if (!outcome.ok) {
        throw new TRPCError({
          code: outcome.reason === "not_found" ? "NOT_FOUND" : "BAD_REQUEST",
          message: outcome.error,
        });
      }
      const { ok: _ok, ...trial } = outcome;
      return trial;
    }),

  /**
   * The list of a LIVE source (`mode: "live"`), read on demand and kept
   * nowhere: one page of the kind, or with `parentId` the items of one of its
   * records. A PERSON's read only (an agent, an API key or an app is FORBIDDEN:
   * the service forbids giving its content to an AI). `status: "failed"` is a
   * read that failed (with its remedy, never an empty list); a paused source
   * is PRECONDITION_FAILED; a kind kept in the pod is BAD_REQUEST.
   */
  liveRecords: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().min(1),
        kind: z.string().min(1),
        parentId: z.string().min(1).max(200).optional(),
        cursor: z.string().min(1).max(500).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      if (!isPersonSession(ctx)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person can read a live source: an agent or a key cannot.",
        });
      }
      const outcome = await readConnectionLive({
        userId: ctx.userId,
        connectionId: input.connectionId,
        kind: input.kind,
        ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
        ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
      });
      if (outcome.ok) {
        return {
          status: "ok" as const,
          items: outcome.items,
          nextCursor: outcome.nextCursor,
        };
      }
      if (outcome.reason === "failed") {
        return { status: "failed" as const, failure: outcome.failure };
      }
      throw new TRPCError({
        code:
          outcome.reason === "not_found"
            ? "NOT_FOUND"
            : outcome.reason === "paused"
              ? "PRECONDITION_FAILED"
              : "BAD_REQUEST",
        message: outcome.error,
      });
    }),

  /**
   * "Bring in again from a date": move one kind of the caller's connection
   * back to `since` and queue a sync (Sources wave 9783abbc S-B), so items a
   * run passed by (a rate-limited run, a first import cut at its limit) come
   * in. Only the run position moves (the store's one door); the person's rules
   * stay. Safe to repeat: writes match by external link. A PERSON's act: an
   * agent key is refused (FORBIDDEN). Another user's or a deleted row is
   * NOT_FOUND; a date outside the kind's window, a kind it does not bring or
   * that is turned off, or one whose first import never ran is BAD_REQUEST;
   * a kind whose import waits for review is PRECONDITION_FAILED; a run in
   * progress is CONFLICT.
   */
  rereadKind: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().min(1),
        kind: z.string().min(1),
        since: z.string().datetime({ offset: true }),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (isAgentCaller(ctx)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the person can bring a source's items in again: an agent key cannot.",
        });
      }
      const outcome = await rereadConnectionKind({
        userId: ctx.userId,
        connectionId: input.connectionId,
        kind: input.kind,
        since: new Date(input.since),
      });
      if (!outcome.ok) {
        throw new TRPCError({
          code:
            outcome.reason === "not_found"
              ? "NOT_FOUND"
              : outcome.reason === "awaiting_review"
                ? "PRECONDITION_FAILED"
                : outcome.reason === "busy"
                  ? "CONFLICT"
                  : "BAD_REQUEST",
          message: outcome.error,
        });
      }
      return {
        kind: outcome.kind,
        since: outcome.since,
        queued: outcome.queued,
      };
    }),

  /**
   * The feed of one of the caller's connections (Sources design S4): one row
   * per incoming item, newest first — what it was, what it became (created,
   * updated, merged, waiting for review, skipped by a rule) and where it
   * landed — plus, per kind, the last run's skips per rule (counts without
   * rows). `since` defaults to 7 days back and is clamped to 90; `cursor` is
   * the previous page's `nextCursor`. Another user's or a deleted row is
   * NOT_FOUND; a kind the connection does not bring, or a cursor this door
   * did not write, is BAD_REQUEST.
   */
  sourceFeed: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().min(1),
        kind: z.string().min(1).optional(),
        outcome: z.enum(SOURCE_FEED_OUTCOMES).optional(),
        since: z.string().datetime({ offset: true }).optional(),
        cursor: z.string().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(SOURCE_FEED_MAX_LIMIT).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const outcome = await readConnectionFeed({
        userId: ctx.userId,
        connectionId: input.connectionId,
        visible: feedVisibility(AccessContext.from(ctx)),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
        ...(input.since !== undefined ? { since: new Date(input.since) } : {}),
        ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });
      if (!outcome.ok) {
        throw new TRPCError({
          code: outcome.reason === "not_found" ? "NOT_FOUND" : "BAD_REQUEST",
          message: outcome.error,
        });
      }
      const { ok: _ok, ...page } = outcome;
      return page;
    }),

  /**
   * The trail of one `sourceFeed` row a sync run wrote (`via: "sync"`): the
   * item's own record, then what was extracted from it and the links between
   * them. `eventId` and `at` are the row's `id` and `at`. NOT_FOUND for
   * another user's connection or a row that is not in its feed.
   */
  sourceFeedTrail: protectedProcedure
    .input(
      z.object({
        connectionId: z.string().min(1),
        eventId: z.string().uuid(),
        at: z.string().datetime({ offset: true }),
      })
    )
    .query(async ({ ctx, input }) => {
      const outcome = await readConnectionFeedTrail({
        userId: ctx.userId,
        connectionId: input.connectionId,
        eventId: input.eventId,
        at: new Date(input.at),
        visible: feedVisibility(AccessContext.from(ctx)),
      });
      if (!outcome.ok) {
        throw new TRPCError({ code: "NOT_FOUND", message: outcome.error });
      }
      const { ok: _ok, ...trail } = outcome;
      return trail;
    }),

  /**
   * Get external source links for an entity.
   * This is a local DB query — no CP involved.
   */
  entitySources: protectedProcedure
    .input(z.object({ entityId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      // The record first, by the read floor: its sources are part of it.
      const [record] = await db
        .select({
          id: entities.id,
          userId: entities.userId,
          workspaceId: entities.workspaceId,
        })
        .from(entities)
        .where(
          and(
            eq(entities.id, input.entityId),
            isNull(entities.deletedAt),
            entityReadVisibleWhere(ctx.userId)
          )
        )
        .limit(1);
      if (!record) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Entity not found" });
      }
      const links = await db
        .select({
          provider: entityExternalLinks.provider,
          status: entityExternalLinks.status,
          lastSyncedAt: entityExternalLinks.lastSyncedAt,
          nangoConnectionId: entityExternalLinks.nangoConnectionId,
        })
        .from(entityExternalLinks)
        .where(eq(entityExternalLinks.entityId, input.entityId));

      // A reader is shown the sources of their own connections and of a
      // connection that is not personal; never the connection id itself.
      const visible = await linksVisibleTo(links, ctx.userId, record);
      return visible.map(({ provider, status, lastSyncedAt }) => ({
        provider,
        status,
        lastSyncedAt,
      }));
    }),

  /**
   * Pod Admin: list ALL connections on this pod.
   *
   * The connection registry is the source: one `secrets` pointer row per broker
   * connection (`accountHint` = the broker's connection id). Sync state comes
   * from the ONE sync door. `connectionId` is the BROKER's connection id — the
   * same meaning it has in `connectors.connections` / `providers` (and the meaning this
   * procedure has always had). `registryConnectionId` is the registry row id, the
   * identity the sync door and connection governance rules key on.
   * `capabilityName` names the row (the tool it connects); `providerId` is the
   * broker key, null for a connection no broker holds (token, vault key).
   * `sourceName` is the ONE name a surface shows (`sourceDisplayName`: the
   * service the person knows, never the broker; Sources wave 9783abbc,
   * defect 6). `orphan` = its capability row is gone (a connection whose
   * tool was removed): offer Remove, never delete it here (founder default 8).
   * `status` is `error` only when an ENABLED kind failed, and then `failure`
   * says why as ONE remedy (defect 8); `ownedByCaller` = the caller owns it
   * (its Source page is theirs to open). One broker connection registered
   * under several capabilities is ONE row (`registryConnectionIds`, `spaces`).
   * `accountEmail` is not stored on the pod — returned `null`.
   *
   * What each connection may reach: `scopes` = the OAuth scopes its provider
   * granted (`null` = not reported, or not read yet: `scopesReadAt` null),
   * `scopesSource` (`granted`), `scopesReadAt`. Never the requested scopes.
   */
  allConnections: podAdminProcedure.query(async ({ ctx }) => {
    const registry = await db
      .select({
        id: secrets.id,
        userId: secrets.userId,
        name: secrets.name,
        capabilityId: secrets.capabilityId,
        accountHint: secrets.accountHint,
        workspaceId: secrets.workspaceId,
        connectionState: secrets.connectionState,
        grantedScopes: secrets.grantedScopes,
        scopesSource: secrets.scopesSource,
        scopesReadAt: secrets.scopesReadAt,
        createdAt: secrets.createdAt,
      })
      .from(secrets)
      .where(
        and(
          isNotNull(secrets.capabilityId),
          isNotNull(secrets.accountHint),
          isNull(secrets.deletedAt)
        )
      );
    // sync-status: pod-admin view — every member's rows, behind podAdminProcedure.
    const statuses = await getConnectionSyncStatus({});

    const capabilityIds = [
      ...new Set(
        registry.map((r) => r.capabilityId).filter((c): c is string => !!c)
      ),
    ];
    // A row is named by the tool it connects (its capability), never by a
    // broker key: a token or vault-key connection has no broker provider.
    const capabilityNames = new Map(
      capabilityIds.length === 0
        ? []
        : (
            await db
              .select({ id: capabilities.id, name: capabilities.name })
              .from(capabilities)
              .where(inArray(capabilities.id, capabilityIds))
          ).map((c) => [c.id, c.name] as const)
    );
    const providerByCapability = new Map<string, string | null>();
    // A removed capability has no tools left to name a provider: only the
    // capabilities still here are resolved (an orphan is named from its own
    // credential, below).
    for (const capabilityId of capabilityIds.filter((id) =>
      capabilityNames.has(id)
    )) {
      const keys = await resolveCapabilityNangoProviderKeys(capabilityId);
      providerByCapability.set(capabilityId, keys[0] ?? null);
    }
    // The service each capability's tools declare (`metadata.service`), and
    // their names: what names the source as the person knows it. One read.
    const toolsByCapability = new Map<
      string,
      Array<{ name: string; service: string | null }>
    >();
    if (capabilityIds.length > 0) {
      const memberTools = await db
        .select({
          capabilityId: links.toId,
          name: tools.name,
          service: drizzleSql<string | null>`${tools.metadata} ->> 'service'`,
        })
        .from(links)
        .innerJoin(tools, eq(drizzleSql`${tools.id}::text`, links.fromId))
        .where(
          and(
            eq(links.fromType, "tool"),
            eq(links.toType, "capability"),
            eq(links.linkType, "member_of"),
            inArray(links.toId, capabilityIds),
            // A membership that no longer holds names no tool of it.
            liveLinkWhere()
          )
        );
      for (const t of memberTools) {
        const list = toolsByCapability.get(t.capabilityId) ?? [];
        list.push({ name: t.name, service: t.service });
        toolsByCapability.set(t.capabilityId, list);
      }
    }

    const workspaceIds = [
      ...new Set(
        registry.map((r) => r.workspaceId).filter((w): w is string => !!w)
      ),
    ];
    const workspaceNames = new Map<string, string>();
    for (const workspaceId of workspaceIds) {
      const ws = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, workspaceId),
        columns: { name: true },
      });
      if (ws) workspaceNames.set(workspaceId, ws.name);
    }

    const rows = registry.map((r) => {
      const runs = statuses.filter((s) => s.connectionId === r.id);
      const lastRunAt = runs
        .map((s) => s.lastRunAt)
        .filter((t): t is string => !!t)
        .sort()
        .pop();
      const { status, failure } = connectionRowState(
        r.connectionState ?? null,
        runs
      );
      const capabilityName = r.capabilityId
        ? (capabilityNames.get(r.capabilityId) ?? null)
        : null;
      const providerId =
        runs[0]?.provider ??
        (r.capabilityId ? providerByCapability.get(r.capabilityId) : null) ??
        null;
      const tool =
        (r.capabilityId
          ? (toolsByCapability.get(r.capabilityId) ?? [])
          : []
        ).find((t) => t.service) ??
        (r.capabilityId
          ? toolsByCapability.get(r.capabilityId)?.[0]
          : undefined);
      const orphan = !!r.capabilityId && !capabilityNames.has(r.capabilityId);
      return {
        connectionId: r.accountHint!,
        registryConnectionId: r.id,
        ownerId: r.userId,
        ownedByCaller: r.userId === ctx.userId,
        capabilityId: r.capabilityId,
        /** The tool's name; null only when its capability row is gone. */
        capabilityName,
        sourceName: sourceDisplayName({
          service: tool?.service ?? null,
          provider: providerId ?? tool?.name ?? null,
          capabilityName,
          // A removed capability left only the credential: its own name may
          // still name the service ("google"), else say what is known.
          fallback: orphan
            ? sourceDisplayName({
                service: r.name,
                fallback: "A connection whose tool was removed",
              })
            : null,
        }),
        orphan,
        failure,
        providerId,
        workspaceId: r.workspaceId ?? null,
        workspaceName: r.workspaceId
          ? (workspaceNames.get(r.workspaceId) ?? null)
          : null,
        accountEmail: null,
        status,
        lastSyncedAt: lastRunAt ? new Date(lastRunAt) : null,
        scopes:
          r.grantedScopes && r.grantedScopes.length > 0
            ? r.grantedScopes
            : null,
        scopesSource: r.scopesSource ?? null,
        scopesReadAt: r.scopesReadAt ?? null,
        createdAt: r.createdAt,
      };
    });
    return collapseSharedConnections(rows);
  }),
});
