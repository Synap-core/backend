/**
 * Hub Protocol REST Adapter (B1)
 *
 * Exposes hub protocol procedures as REST endpoints for the Intelligence Service.
 * Uses API key auth (Bearer). Mount at /api/hub in the app.
 *
 * This file is the thin orchestrator — it owns:
 *   1. The Hono app instance + the auth middleware
 *   2. The exact registration order of every route slice (Hono is first-match,
 *      so the order in which registers are called must be preserved).
 *
 * Per-resource handlers live under `routers/hub-protocol/rest/*.ts`.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { createLogger } from "@synap-core/core";

import { hubAuthMiddleware } from "./hub-protocol/_middleware/auth.js";
import { grantDenialCodeMiddleware } from "./hub-protocol/_middleware/grant-denial-code.js";
import { idempotencyMiddleware } from "./hub-protocol/_middleware/idempotency.js";
import { sessionMiddleware } from "./hub-protocol/_middleware/session.js";
import { supersedesMiddleware } from "./hub-protocol/_middleware/supersedes.js";
import { supersedesDoors } from "./mcp/define-tool.js";
import { hubRequestGuardMiddleware } from "../middleware/hub-request-guard.js";
import { AuthErrorEnvelopeSchema } from "./hub-protocol/rest/_codecs/auth.js";
import { registerOpenApiStubs } from "./hub-protocol/rest/_openapi-stubs.js";
import { hubValidationHook } from "./hub-protocol/rest/_validation-hook.js";
import {
  type HubHono,
  registerAgentConfigsRoutes,
  registerAgentPresetsRoutes,
  registerAgentUsersRoutes,
  registerAgentsRoutes,
  registerAuthRoutes,
  registerOperationsRoutes,
  registerAutomationsRoutes,
  registerCapabilitiesRoutes,
  registerCapabilitiesCatalogRoutes,
  registerCapabilitiesActionsRoutes,
  registerCapabilitiesExecuteRoutes,
  registerCapabilityConnectionsRoutes,
  registerLoopsRoutes,
  registerCaptureRoutes,
  registerImportUnitsRoutes,
  registerChannelConversationsRoutes,
  registerChannelsRoutes,
  registerEntityChannelsRoutes,
  registerChannelEgressRoutes,
  registerCommandsRoutes,
  registerDocumentsRoutes,
  registerEntitiesRoutes,
  registerEntityShareRoutes,
  registerEventsRoutes,
  registerHealthRoutes,
  registerHealthDependenciesRoutes,
  registerIdentityRoutes,
  registerKnowledgeRoutes,
  registerFindRoutes,
  registerMcpServersRoutes,
  registerMemoryRoutes,
  registerNotificationsRoutes,
  registerProactiveRoutes,
  registerProfilesRoutes,
  registerProjectsRoutes,
  registerTracksRoutes,
  registerWorkersRoutes,
  registerTrackParticipantsRoutes,
  registerSharesRoutes,
  registerFormsRoutes,
  registerAppsRoutes,
  registerPackagesRoutes,
  registerProposalsRoutes,
  registerRelationsRoutes,
  registerLinksRoutes,
  registerRoutingRoutes,
  registerRelationDefsRoutes,
  registerSearchRoutes,
  registerSessionsRoutes,
  registerPlaybooksRoutes,
  registerSetupRoutes,
  registerDeviceRoutes,
  registerDelegationRoutes,
  registerMcpRedeemRoutes,
  registerSkillsRoutes,
  registerSkillsCrudRoutes,
  registerBriefsRoutes,
  registerDesignsRoutes,
  registerCommentsRoutes,
  registerChatRoutes,
  registerLibraryRoutes,
  registerToolsRoutes,
  registerTerminalRoutes,
  registerThreadsRoutes,
  registerUsersRoutes,
  registerVaultRoutes,
  registerViewsRoutes,
  registerWidgetDefinitionsRoutes,
  registerCellsRoutes,
  registerRenderersRoutes,
  registerCellInstancesRoutes,
  registerWhiteboardsRoutes,
  registerRealtimeRoutes,
  registerWorkspacesRoutes,
  registerWorkspacesEnsureTemplateRoutes,
  registerWorkspaceOpsRoutes,
  registerInstalledRoutes,
  registerNeedsRoutes,
  registerPackageUpdatesRoutes,
  registerCatalogRefreshRoutes,
  registerMessagingRoutes,
  registerDiscordRoutes,
  registerDiscordIdentityRoutes,
  registerConnectorsRoutes,
  registerWebhooksRoutes,
  registerSubscriptionsRoutes,
  registerManifestRoutes,
  registerDiscoverRoutes,
  registerOrientRoutes,
  registerPodConfigRoutes,
  registerPodPurposeRoutes,
  registerPodAdoptRoutes,
  registerFederationRoutes,
  registerKeysRoutes,
  registerAiProvidersRoutes,
  registerAiProvidersAvailableRoute,
  registerFocusSessionsRoutes,
  registerIntentSurfacesRoutes,
  registerGuidelinesRoutes,
  registerBrandRoutes,
  registerSurfaceContextRoutes,
  registerSurfacesRoutes,
  registerFrameReadRoutes,
  registerAgentSkillsRoutes,
  registerRulesRoutes,
  registerUiRoutes,
  registerArtifactsRoutes,
  registerRunsRoutes,
  registerBoxRunsRoutes,
  registerComputerWakesRoutes,
  registerComputerReportRoutes,
  registerPersonalitiesRoutes,
  registerComputerAgentsRoutes,
  registerAgentTemplatesRoutes,
  registerHostJobsRoutes,
  registerInstallationsRoutes,
  registerDiagnoseRoutes,
  registerWorkflowsRoutes,
  registerResolveRoutes,
  registerGraphRoutes,
  registerCentralityRoutes,
  registerWorkReleaseRoutes,
  registerTimelineRoutes,
  registerObservabilityRoutes,
  registerPublicProjectionRoutes,
  registerPublicSharesRoutes,
  registerPublicSitesRoutes,
  registerPublicFormsRoutes,
  registerCalendarFeedRoutes,
} from "./hub-protocol/rest/index.js";

const logger = createLogger({ module: "hub-protocol-rest" });

// HubVariables is exported from `./hub-protocol/rest/_shared.ts` and includes
// the optional `parentKeyId` / `externalUserId` keys populated by the
// sub-token resolver below (gated by HUB_PROTOCOL_SUB_TOKENS).
//
// `defaultHook` shapes Zod validation failures emitted by `app.openapi(...)`
// routes into the canonical `HubError` envelope (`{ error, fieldErrors }`, see
// `hubValidationHook`). Without it, @hono/zod-openapi returns the raw ZodError
// object, which differs from `ErrorSchema` and would make response shapes
// inconsistent across migrated vs non-migrated routes.
const app: HubHono = new OpenAPIHono<{
  Variables: import("./hub-protocol/rest/_shared.js").HubVariables;
}>({
  defaultHook: hubValidationHook,
});

// Register the bearer-auth security scheme used by every protected route.
// Per-route OpenAPI configs reference this by name via `security: [{ bearerAuth: [] }]`.
app.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "API key",
  description:
    "Pod API key (Bearer) issued via /api/hub/setup/agent or pod admin tooling. " +
    "A Synap app signed in through this pod's OAuth door sends its device token " +
    "(Bearer synap_pd_...): the person, as a session. " +
    "Browser/web clients may use the X-Session-Token header instead. " +
    "See GET /api/hub/auth/status to introspect the calling key.",
});

// ── Standardized 401 envelope (AuthErrorEnvelope) ──────────────────────────
//
// Every gated route inherits the 401 contract from the auth middleware (see
// `utils/auth-error.ts`). Registering the schema + a reusable response means
// per-route configs can `$ref: "#/components/responses/Unauthorized"` instead
// of repeating the shape. The envelope replaces the legacy `{ error: string }`
// response on auth failures while keeping the 401 status and the `error` key
// for backwards compatibility — see `utils/auth-error.ts` for the migration
// notes.
app.openAPIRegistry.register("AuthErrorEnvelope", AuthErrorEnvelopeSchema);
app.openAPIRegistry.registerComponent("responses", "Unauthorized", {
  description: "Auth failed. See `reason` field for the specific cause.",
  content: {
    "application/json": {
      schema: { $ref: "#/components/schemas/AuthErrorEnvelope" },
    },
  },
});

// ── Health (no auth, must register before middleware) ──────────────────────
registerHealthRoutes(app);

// ── Auth middleware ────────────────────────────────────────────────────────
//
// The implementation lives in `./hub-protocol/_middleware/auth.ts` so the
// door can be exercised directly by tests without instantiating the whole
// route tree. Mount position (immediately after the unauthenticated health
// routes, before the session + idempotency middleware) is unchanged.
// ── Grant-denial code ──────────────────────────────────────────────────────
//
// OUTSIDE auth, so it wraps every route: a 403 carrying a denial of the key's
// grant gains `code`/`reasonCode` "GRANT_DENIED" and the refused `action`
// (`./hub-protocol/_middleware/grant-denial-code.ts`).
app.use("/*", grantDenialCodeMiddleware);
app.use("/*", hubAuthMiddleware);

// ── Request guard: timeout + per-key in-flight limit ───────────────────────
//
// A request still running after 30 s answers 503 REQUEST_TIMEOUT (its work
// may finish); a key already running 32 requests gets 429 TOO_MANY_IN_FLIGHT.
// Streams, long polls, uploads and model calls are exempt from the timeout
// (`../middleware/hub-request-guard.ts`). AFTER auth (it counts per key) and
// BEFORE session + idempotency, so those run inside the guarded time and a
// timed-out write with an Idempotency-Key replays its finished answer.
app.use("/*", hubRequestGuardMiddleware);

// ── Focus-session middleware ───────────────────────────────────────────────
//
// Reads the client-supplied `X-Session-Id` ONCE, VALIDATES that it names a
// focus session owned by the just-authenticated principal, and lands it on
// `c.set("sessionId")` (see `./hub-protocol/_middleware/session.ts` for the
// full security contract). Every route then inherits it through `getCaller`,
// instead of the four route files that used to read the raw header by hand.
//
// Mounted AFTER auth (it needs the resolved, remapped `userId`) and BEFORE
// idempotency — a replayed response is served without running the routes, and
// resolving a session for it would be a wasted round-trip.
app.use("*", sessionMiddleware);

// ── Idempotency middleware ─────────────────────────────────────────────────
//
// Opt-in HTTP `Idempotency-Key` support for all hub-protocol writes. Read more
// in `./hub-protocol/_middleware/idempotency.ts`. Summary:
//   - Header is OPT-IN. No header => pass-through. GET/HEAD/OPTIONS => pass-through.
//   - Cache key = (userId, idempotencyKey, sha256(body)). Same key + different
//     body => different entry, so a buggy retry can't be served a stale 200.
//   - 24h TTL. Only 2xx responses are cached (never 4xx/5xx).
//   - Replays come back with `X-Idempotent-Replay: true`.
//   - Durable: claimed in `write_receipts` BEFORE the handler runs, so a retry
//     sent while the first request still runs gets 409 IN_PROGRESS.
//   - Fails OPEN on cache errors — never breaks the request.
//
// Skip list (E1.1 — must stay aligned with `HUB_AUTH_SKIP_PATHS` above):
//   - `/setup/agent` returns a one-shot `hubApiKey`. With no auth running
//     before idempotency, two operators replaying the same body + key would
//     receive the same cached secret. NEVER cache.
//   - `/entity-share/deliver` is authed via CP JWT (also HUB_AUTH_SKIP_PATHS) and
//     would fall back to `userId = "anonymous"` for the cache key — same
//     cross-tenant replay risk. NEVER cache.
//
// Belt & suspenders: the middleware also tests every 2xx response body
// against `secretBodyPattern` (default covers `hubApiKey`, `apiKey`,
// `subToken`, etc.) and skips caching when it matches.
//
// Mounted AFTER auth (needs `userId`) and BEFORE route slices.
app.use(
  "/*",
  idempotencyMiddleware({
    skipPaths: [
      "/setup/agent",
      // /setup/service returns a one-shot `serviceKey` secret — same
      // replay-a-cached-secret hazard as /setup/agent. NEVER cache.
      "/setup/service",
      "/entity-share/deliver",
      // ── Unauthenticated setup/auth-bootstrap doors ───────────────────────
      // These fall to `userId = "anonymous"` (they are in `HUB_AUTH_SKIP_PATHS`), so
      // the cache key is NOT partitioned by a real user — a replayed
      // Idempotency-Key would serve one caller another caller's response.
      // `/setup/magic-link` is the sharpest: it returns `{ token, url }` where
      // `token` is a signed setup JWT (rest/setup.ts:1471), and the default
      // `secretBodyPattern` matches neither `token` nor `url`, so the
      // belt-and-suspenders body check does NOT save it either. `/mcp/redeem`
      // returns `apiKey` and is caught by that pattern — but one layer is not
      // a design. NEVER cache any of these.
      "/setup/magic-link",
      "/setup/first-admin",
      "/setup/accept-invite",
      "/federation/oidc-config",
      "/mcp/redeem",
      "/mcp/revoke",
      // Device door: unauthenticated (userId "anonymous") and the token
      // route returns one-shot keys — never cache either.
      "/setup/device",
      "/setup/device/token",
      // Key requests: the token route returns a one-shot key — never cache.
      // The request route returns the poll secret (`request_code`) — never
      // cache it either.
      "/keys/requests",
      "/keys/requests/token",
      // Mint/rotate return the plaintext feed URL once — never cache.
      "/calendar/feed",
      "/calendar/feed/rotate",
      // Returns a fresh IS delegation token — a credential, never cached.
      "/delegation/refresh",
    ],
    // secretBodyPattern uses the default — see middleware source.
  })
);

// ── `supersedes` on the filing doors (plan 8032a127 D3) ────────────────────
//
// The routes that file the same requests as the MCP tools taking
// `supersedes` (`supersedes` on each tool's definition) accept it too,
// through the one function MCP calls (`./hub-protocol/_middleware/
// supersedes.ts`). AFTER idempotency, so a replay serves the answer that
// already says what became of the failed proposal; before the routes.
for (const door of supersedesDoors()) {
  app.use(door.route, supersedesMiddleware(door.method));
}

// ── Mount route slices in EXACTLY the original order ───────────────────────
//
// Hono is first-match: the order in which routes are registered matters when
// patterns can collide (e.g. /entities/:id/connections must come before
// /entities/:id, /sessions/active must come before /sessions/:sessionId, etc.).
// The route-file boundaries below are aligned with the original line order in
// the previous monolithic file so behavior is preserved character-for-character.
registerAuthRoutes(app); // /auth/status — bearer introspection
registerDelegationRoutes(app); // /delegation/refresh — the IS renews its per-turn delegation (D4)
registerUsersRoutes(app); // /users/me
registerOperationsRoutes(app); // /operations/:id — a guarded write that answered pending
// Static `/workspaces/ensure-template` BEFORE the `/workspaces/:id` family.
registerWorkspacesEnsureTemplateRoutes(app); // /workspaces/ensure-template (Contract B)
registerWorkspacesRoutes(app); // /workspaces, /workspaces/:id/*, /users/:id/context
registerWorkspaceOpsRoutes(app); // governed archive/restore/rename, /entities/move, /profiles/grant-access (R8a)
registerInstalledRoutes(app); // /installed — the ONE read door over the install ledgers
registerNeedsRoutes(app); // /workspaces/:id/needs — a space's needs, each filled once (0426)
registerPackageUpdatesRoutes(app); // /package-updates — one update's plan and its apply (S2/S3)
registerCatalogRefreshRoutes(app); // POST /catalog/refresh — the official catalog sync now (pod admins)
registerThreadsRoutes(app); // /threads* — combines GET-list, context, link, branches, messages, etc.
registerEventsRoutes(app); // /events
registerEntitiesRoutes(app); // /users/:id/entities + /entities*
registerEntityChannelsRoutes(app); // GET /entities/:id/channels — a person's channels
registerIdentityRoutes(app); // /identity/resolve — read-only identity pre-check
registerCaptureRoutes(app); // /capture/*
registerImportUnitsRoutes(app); // /import/unit-uploads, /import/enqueue-units, /import/units-job/:jobId
registerSearchRoutes(app); // /search*, /vector-search
registerDocumentsRoutes(app); // /documents*
registerProposalsRoutes(app); // /proposals*
registerSkillsRoutes(app); // /skills/system (static doc)
registerBriefsRoutes(app); // GET /briefs (AI Teaching Substrate composed teaching briefs)
registerChatRoutes(app); // /chat/turns (+ events, cancel: an app's durable chat turn) and /chat/stream (deprecated), bounded by its grant
registerLibraryRoutes(app); // /library/{add,list,search} — first-party Library doors (never agents)
registerSkillsCrudRoutes(app); // POST/GET /skills (capability-substrate CRUD seam)
registerToolsRoutes(app); // POST/GET /tools, GET /tools/:id (capability-substrate CRUD seam)
registerCapabilitiesRoutes(app); // POST /capabilities/apply (capability-template applier)
registerCapabilitiesCatalogRoutes(app); // GET /capabilities/catalog (pack-grouped, status-computed cards)
registerCapabilitiesActionsRoutes(app); // GET /capabilities/actions (honestly executable action projection)
registerCapabilitiesExecuteRoutes(app); // POST /capabilities/execute (agnostic capability launcher)
registerCapabilityConnectionsRoutes(app); // GET/POST/PATCH/DELETE /capabilities/:capabilityId/credentials (W4 credential CRUD)
registerLoopsRoutes(app); // POST /loops/apply (loop / autonomy-template applier)
registerMemoryRoutes(app); // /memory*
registerKnowledgeRoutes(app); // /knowledge*, /graph/traverse
registerFindRoutes(app); // GET /find (the one find door, as MCP synap_find)
registerCommandsRoutes(app); // /commands*, /commands/execute
registerAgentUsersRoutes(app); // /agent-users
registerAgentConfigsRoutes(app); // /agent-configs
registerAgentPresetsRoutes(app); // /agent-users/:id/presets
registerViewsRoutes(app); // /views*
registerProfilesRoutes(app); // /profiles*, /property-defs*
registerProjectsRoutes(app); // /projects*
registerTracksRoutes(app); // /tracks*
registerWorkersRoutes(app); // /workers* (a goal's workers: list, enable, pause, run)
registerTrackParticipantsRoutes(app); // /tracks/:id/participants* (W3)
registerSharesRoutes(app); // /shares* (Sites W2 S3 owner share doors)
registerFormsRoutes(app); // /forms* (Sites W4 owner public-form doors)
registerAppsRoutes(app); // /apps* (App Connect v1 — register/connect/key/revoke)
registerPackagesRoutes(app); // /packages*
registerRelationsRoutes(app); // /relations*
registerLinksRoutes(app); // /links (config/runtime graph; knowledge↔config bridge)
registerRoutingRoutes(app); // /routing (centralised knowledge-routing SSoT — P7b)
registerRelationDefsRoutes(app); // /relation-defs*
registerSessionsRoutes(app); // /sessions*, /compacted-states*
registerPlaybooksRoutes(app); // /playbooks/promote-from-session (governed)
registerWidgetDefinitionsRoutes(app); // /widget-definitions
registerCellsRoutes(app); // /cells, /cells/install, /cells/:typeKey
registerRenderersRoutes(app); // /renderers/host-modules
registerCellInstancesRoutes(app); // /cell-instances, /cell-instances/html, /cell-instances/:id*
registerWhiteboardsRoutes(app); // /whiteboards/:viewId/{scene,placements,state}
registerRealtimeRoutes(app); // POST /realtime/room-ticket — a pod app opens a live room (0438)
registerMcpServersRoutes(app); // /mcp-servers
registerAutomationsRoutes(app); // /automations*
registerVaultRoutes(app); // /vault/request
// Static /channels/<word> routes before registerChannelsRoutes' /channels/:id.
registerChannelConversationsRoutes(app); // /channels/conversations, /channels/linkedin-reach/:personId, /channels/:channelId/send
registerChannelsRoutes(app); // /channels/*
registerChannelEgressRoutes(app); // /channel-egress/pending, /channel-egress/:id/ack
registerTerminalRoutes(app); // /terminal/logs
registerProactiveRoutes(app); // /proactive/post
registerNotificationsRoutes(app); // /notifications
registerEntityShareRoutes(app); // /entity-share/deliver (CP JWT auth)
registerDeviceRoutes(app); // /setup/device, /setup/device/token — RFC 8628 device door (unauthenticated, MACHINE-IDENTITY-PLAN W2)
registerSetupRoutes(app); // /setup/agent (provisioning auth)
registerMcpRedeemRoutes(app); // /mcp/redeem (CP-MCP consent-code → claude-web key), /mcp/revoke (disconnect)
registerAgentsRoutes(app); // /agents/sync, /agents/access-requests
registerMessagingRoutes(app); // /messaging/*
registerDiscordRoutes(app); // /discord/agent-turn
registerDiscordIdentityRoutes(app); // /discord/identity, /discord/identity/members, /discord/identity/link
registerConnectorsRoutes(app); // /connectors/*
registerWebhooksRoutes(app); // /webhooks
registerSubscriptionsRoutes(app); // /subscriptions*, /webhooks/:id/deliveries
registerManifestRoutes(app); // /manifest
registerDiscoverRoutes(app); // /discover
registerOrientRoutes(app); // /orient
registerPodConfigRoutes(app); // /pod/config
registerPodPurposeRoutes(app); // /pod/purpose — what the pod is for (R4)
registerPodAdoptRoutes(app); // /pod/adopt
registerFederationRoutes(app); // /federation/oidc-config — CP→pod OIDC federation push
registerKeysRoutes(app); // /keys/rotate-cli + key requests (/keys/templates, /keys/requests[/token], /keys/requested[/:keyId])
registerAiProvidersRoutes(app); // /ai-providers
registerAiProvidersAvailableRoute(app); // GET /ai-providers/available (the enabled models an app may pick)
registerFocusSessionsRoutes(app); // /focus-sessions*
registerIntentSurfacesRoutes(app); // /lifecycle/{board,throughput}, /attention/{needs-you,count}
registerGuidelinesRoutes(app); // GET /guidelines?workKind= — standing guidance for a kind of block
registerBrandRoutes(app); // GET /brand/kit — the caller's brand kit (project → workspace → pod default)
registerSurfaceContextRoutes(app); // GET /surfaces/context — a frame's anchor, space, project, goal and brand (frame contract v3)
registerSurfacesRoutes(app); // GET /surfaces — every surface one object carries (surfaces.forObject)
registerFrameReadRoutes(app); // POST /frame/read — the one frame read door: declared reads enforced, run as the viewer, logged
registerDesignsRoutes(app); // GET /designs/catalog, GET /designs/kit, POST /designs/apply (static, first), GET /designs/:id — the design door for apps
registerCommentsRoutes(app); // POST /comments, GET /comments, POST /comments/:messageId/resolved — comments on an object, for apps (the comments service)
registerAgentSkillsRoutes(app); // /agent-skills*
registerRulesRoutes(app); // /rules/classify (static, FIRST), /rules (create + list), PATCH /rules/:id (edit, LAST)
registerUiRoutes(app); // /ui/focus
registerArtifactsRoutes(app); // /artifacts*
registerRunsRoutes(app); // /runs/:runId/capture (playbook run capture-back)
registerBoxRunsRoutes(app); // /box-runs/lease (static first), /box-runs/:id/{heartbeat,uploads,finish} — computer + box.runner
registerComputerWakesRoutes(app); // /computers/me/wakes — a computer's waker: its lease + which agents to wake
registerComputerReportRoutes(app); // /computers/me/report — a computer describes itself (its device manifest)
registerPersonalitiesRoutes(app); // /personalities, /personalities/:slug — what Synap AI can wear on a chat turn
registerComputerAgentsRoutes(app); // /computers/me/agents/move — a computer binds a computer-less agent it runs
registerAgentTemplatesRoutes(app); // /agent-templates(/:slug) — the installed agent templates a computer runs
registerInstallationsRoutes(app); // /installations/request (static first), GET /installations — person/agent; governed installation/request
registerHostJobsRoutes(app); // /host-jobs/lease (static first), /host-jobs/:id/{heartbeat,report,finish} — computer + host.runner; GET /:id/logs — the owner
registerDiagnoseRoutes(app); // /diagnose — the THIRD door (mode from payload shape)
registerWorkflowsRoutes(app); // /workflows/:kind/:id/place + /feed (workflow place)
registerResolveRoutes(app); // /resolve/:id — universal ID resolver
registerGraphRoutes(app); // /graph/:type/:id — object + typed neighbour graph
registerCentralityRoutes(app); // /centrality/status, /centrality/recompute — PageRank centrality window
registerWorkReleaseRoutes(app); // /work-release — Work › Ship, the release read
registerTimelineRoutes(app); // /timeline — what happened to a goal, a session or a PR
registerObservabilityRoutes(app); // /observability/routing-health — decision/correction routing analysis
// /health/dependencies — AUTHENTICATED readiness probe (IS reachability).
// Deliberately registered HERE, after the auth middleware, and NOT next to the
// unauthenticated `/health` liveness probe above: it makes an outbound network
// call and discloses the resolved IS host. See the file header for the full
// argument for a second door over a `?deps=1` flag on /health.
registerHealthDependenciesRoutes(app);
registerPublicProjectionRoutes(app); // /public/projection — UNAUTH facet-scoped public read (HUB_AUTH_SKIP_PATHS)
registerPublicSharesRoutes(app); // /public/shares/:token — credentialless read of a PUBLISHED share (public-doors.ts)
registerPublicSitesRoutes(app); // /public/sites/:token — credentialless manifest of a published SITE (public-doors.ts)
registerPublicFormsRoutes(app); // /public/forms/:token — credentialless guest form (GET definition, POST → constant 202)
registerCalendarFeedRoutes(app); // /calendar/feed — personal ICS (GET :token.ics is UNAUTH)

// ── OpenAPI stubs for routes not yet annotated inline ──────────────────────
//
// High-priority routes (entities, threads, memory, knowledge) carry full Zod
// schemas inside their per-resource files. Everything else gets minimal
// metadata here so the spec at `/openapi.json` is at least discoverable
// without forcing schema design across all 95+ endpoints in one shot.
registerOpenApiStubs(app);

// ── OpenAPI doc endpoint (3.1) ─────────────────────────────────────────────
//
// `doc31` emits an OpenAPI 3.1 document. Routes registered via either
// `app.openapi(routeDef, handler)` OR
// `app.openAPIRegistry.registerPath(routeConfig)`
// appear here. Vanilla `app.get`/`app.post` calls are reachable but not
// documented — a deliberate trade-off so we can migrate incrementally.
app.doc31("/openapi.json", {
  openapi: "3.1.0",
  info: {
    title: "Synap Hub Protocol",
    version: "1.0.0",
    description:
      "REST surface for IS, agents, sidecars (OpenWebUI pipelines, any agent), CLI, " +
      "and external integrations. Auth: Bearer API key OR X-Session-Token. " +
      "Idempotency-Key is supported on all writes.",
  },
  servers: [{ url: "/api/hub", description: "Pod-relative base URL" }],
  // Global security requirement — every operation inherits `bearerAuth`
  // unless it explicitly sets `security: []` (currently: /health, /openapi.json,
  // /docs, /entity-share/deliver, /setup/agent — all listed in `HUB_AUTH_SKIP_PATHS`
  // above and registered with `security: []` in their stubs/route defs).
  security: [{ bearerAuth: [] }],
});

// ── Swagger UI (DEV ONLY) ──────────────────────────────────────────────────
//
// Mounted only when NODE_ENV !== "production". The dynamic import keeps the
// swagger-ui bundle out of the production footprint when tree-shaking allows.
if (process.env.NODE_ENV !== "production") {
  import("@hono/swagger-ui")
    .then(({ swaggerUI }) => {
      app.get("/docs", swaggerUI({ url: "/api/hub/openapi.json" }));
    })
    .catch((err) => {
      logger.warn({ err }, "Failed to mount /docs (swagger-ui not available)");
    });
}

export const hubProtocolRestApp = app;
