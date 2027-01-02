import { router, mergeRouters } from "./trpc.js";
import { setupRouter } from "./routers/setup.js";
import { eventsRouter } from "./routers/events.js";
import { captureRouter } from "./routers/capture.js";
import { entitiesRouter } from "./routers/entities.js";
import { resourceStateRouter } from "./routers/resource-state.js";
import { channelsRouter as chatRouter } from "./routers/channels.js";
import { proposalsRouter } from "./routers/proposals.js";
import { suggestionsRouter } from "./routers/suggestions.js";
import { systemRouter } from "./routers/system.js";
import { hubRouter } from "./routers/hub.js";
import { apiKeysRouter } from "./routers/api-keys.js";
import { accessRouter } from "./routers/access.js";
import { grantRolesRouter } from "./routers/grant-roles.js";
import { appsRouter } from "./routers/apps.js";
import { healthRouter } from "./routers/health.js";
import { webhooksRouter } from "./routers/webhooks.js";
import { documentsRouter } from "./routers/documents.js";
import { capturesRouter } from "./routers/captures.js";
import { filesRouter } from "./routers/files.js";
import { inboxRouter } from "./routers/inbox.js";
import { intelligenceRegistryRouter } from "./routers/intelligence-registry.js";
import { capabilitiesRouter } from "./routers/capabilities.js";
import { needsRouter } from "./routers/needs.js";
import { relationsRouter } from "./routers/relations.js";
import { graphRouter } from "./routers/graph.js";
import {
  workspacesRouter,
  workspaceCatalogRouter,
} from "./routers/workspaces.js";
import { viewsRouter } from "./routers/views.js";
import { preferencesRouter } from "./routers/preferences.js";
import { rolesRouter } from "./routers/roles.js";
import { sharesRouter } from "./routers/shares.js";
import { formsRouter } from "./routers/forms.js";
import { templatesRouter } from "./routers/templates.js";
import { whiteboardsRouter } from "./routers/whiteboards.js";
import { skillsRouter } from "./routers/skills.js";
import { toolsRouter } from "./routers/tools.js";
import { messageLinksRouter } from "./routers/message-links.js";
import { commentsRouter } from "./routers/comments.js";
import { profilesRouter } from "./routers/profiles.js";
import { surfacesRouter } from "./routers/surfaces.js";
import { surfaceContextRouter } from "./routers/surface-context.js";
import { surfaceFrameReadRouter } from "./routers/surface-frame-read.js";
import { realtimeRouter } from "./routers/realtime.js";
import { propertyDefsRouter } from "./routers/property-defs.js";
import { profilePropertiesRouter } from "./routers/profile-properties.js";
import { relationDefsRouter } from "./routers/relation-defs.js";
import { profileRelationsRouter } from "./routers/profile-relations.js";
import { intelligenceRouter } from "./routers/intelligence.js";
import { agentUsersRouter } from "./routers/agent-users.js";
import { machinesRouter } from "./routers/machines.js";
import { scriptOnceRouter } from "./routers/script-once.js";
import { installationsRouter } from "./routers/installations.js";
import { devicesRouter } from "./routers/devices.js";
import { fleetRouter } from "./routers/fleet.js";
import { personalitiesRouter } from "./routers/personalities.js";
import { knowhowRouter } from "./routers/knowhow.js";
import { presenceRouter } from "./routers/presence.js";
import { governanceRulesRouter } from "./routers/governance-rules.js";
import { handsOffWindowsRouter } from "./routers/hands-off-windows.js";
import { governanceCeilingsRouter } from "./routers/governance-ceilings.js";
import { guidelinesRouter } from "./routers/guidelines.js";
import { govConfigRouter } from "./routers/gov-config.js";
import { mcpServersRouter } from "./routers/mcp-servers.js";
import { agentConfigsRouter } from "./routers/agent-configs.js";
import { widgetDefinitionsRouter } from "./routers/widget-definitions.js";
import { cellsRouter } from "./routers/cells.js";
import { renderersRouter } from "./routers/renderers.js";
import { cellInstancesRouter } from "./routers/cell-instances.js";
import { channelGatewayRouter } from "./routers/channel-gateway.js";
import { importRouter } from "./routers/import.js";
import { libraryRouter } from "./routers/library.js";
import { connectorsRouter } from "./routers/connectors-trpc.js";
import { notifCenterRouter } from "./routers/notif-center.js";
import { connectionPrefsRouter } from "./routers/connection-prefs.js";
import { proactiveRouter } from "./routers/proactive.js";
import { consoleThemeRouter } from "./routers/console-theme.js";
import { podHealthRouter } from "./routers/pod-health.js";
import { podPurposeRouter } from "./routers/pod-purpose.js";
import { podContentLanguageRouter } from "./routers/pod-content-language.js";
import { backupsRouter } from "./routers/backups.js";
import { syncManagementRouter } from "./routers/sync-management.js";
import { trustedIssuersRouter } from "./routers/trusted-issuers.js";
import { applicationConnectionsRouter } from "./routers/application-connections.js";
import { oauthClientsRouter } from "./routers/oauth-clients.js";
import { sourceConfigsRouter } from "./routers/source-configs.js";
import { sourceSubscriptionsRouter } from "./routers/source-subscriptions.js";
import { feedsRouter } from "./routers/feeds.js";
import { agentsRouter } from "./routers/agents.js";
import { devplaneRouter } from "./routers/devplane.js";
import { auditRouter } from "./routers/audit.js";
import { secretsVaultRouter } from "./routers/secrets-vault.js";
import { subscriptionsRouter } from "./routers/subscriptions.js";
import { aiProvidersRouter } from "./routers/ai-providers.js";
import { aiProviderCredentialsRouter } from "./routers/ai-provider-credentials.js";
import { synapAiRouter } from "./routers/synap-ai.js";
import { focusSessionsRouter } from "./routers/focus-sessions.js";
import { playbooksRouter } from "./routers/playbooks.js";
import { playbookRunsRouter } from "./routers/playbook-runs.js";
import { agentRunsRouter } from "./routers/agent-runs.js";
import { activityRouter } from "./routers/activity.js";
import { runsRouter } from "./routers/runs.js";
import { workflowsRouter } from "./routers/workflows.js";
import { artifactsRouter } from "./routers/artifacts.js";
import { projectsRouter } from "./routers/projects.js";
import { outputsRouter } from "./routers/outputs.js";
import { tracksRouter } from "./routers/tracks.js";
import { sendLineRouter } from "./routers/send-line.js";
import { lifecycleRouter } from "./routers/lifecycle.js";
import { flowRouter } from "./routers/flow.js";
import { workersRouter } from "./routers/workers.js";
import { automationsRouter } from "./routers/automations.js";
import { knowledgeRouter } from "./routers/knowledge.js";
import { onboardingRouter } from "./routers/onboarding.js";
import { onboardingMilestonesRouter } from "./routers/onboarding-milestones.js";
import { transcriptionRouter } from "./routers/transcription.js";
import { aiAvailabilityRouter } from "./routers/ai-availability.js";
// Previously mounted ONLY via the dynamic `registerRouter` registry (so they
// were served but invisible to codegen). Folded into coreRouter so root.ts is
// the SINGLE source of truth for the served + typed API surface.
import { diagnoseRouter } from "./routers/diagnose.js";
import { signalRouter } from "./routers/signal.js";
import { signalsRouter } from "./routers/signals.js";
import { workReleaseRouter } from "./routers/work-release.js";
import { typesenseRouter } from "./routers/typesense.js";
import { n8nActionsRouter } from "./routers/n8n/actions.js";
import { usersRouter } from "./routers/users.js";
import { placesRouter } from "./routers/places.js";
import { brandRouter } from "./routers/brand.js";
import { marketplaceRouter } from "./routers/marketplace.js";
import { packageUpdatesRouter } from "./routers/package-updates.js";

/**
 * Core API Router
 */
export const coreRouter = router({
  setup: setupRouter,
  events: eventsRouter,
  capture: captureRouter,
  entities: entitiesRouter,
  resourceState: resourceStateRouter,
  chat: chatRouter,
  proposals: proposalsRouter,
  suggestions: suggestionsRouter,
  system: systemRouter,
  hub: hubRouter,
  apiKeys: apiKeysRouter,
  // What one holder can do, read and changed in one place (Access P1).
  access: accessRouter,
  grantRoles: grantRolesRouter,
  apps: appsRouter,
  health: healthRouter,
  integrations: webhooksRouter,
  documents: documentsRouter,
  captures: capturesRouter,
  storage: filesRouter,
  notifications: inboxRouter,
  intelligenceRegistry: intelligenceRegistryRouter,
  intelligence: intelligenceRouter,
  knowledge: knowledgeRouter,
  capabilities: capabilitiesRouter,
  // A space's needs, each filled once by one provider (0426).
  needs: needsRouter,
  relations: relationsRouter,
  graph: graphRouter,
  // Merge the workspace CATALOG procedures (browse + slug-install the
  // marketplace) into the `workspaces` namespace. Separate router only to break
  // a TS self-reference cycle (see workspaces.ts); same namespace to the client.
  workspaces: mergeRouters(workspacesRouter, workspaceCatalogRouter),
  views: viewsRouter,
  preferences: preferencesRouter,
  roles: rolesRouter,
  // Sites W2 S3 — the owner's share doors (services/sharing).
  shares: sharesRouter,
  // Sites W4 — the owner's public-form doors (services/forms).
  forms: formsRouter,
  templates: templatesRouter,
  whiteboards: whiteboardsRouter,
  skills: skillsRouter,
  tools: toolsRouter,
  messageLinks: messageLinksRouter,
  // Documents v2 — comments are anchored messages in the object's ONE room.
  comments: commentsRouter,
  // Dynamic Schema System
  profiles: profilesRouter,
  // Surfaces plane — renderer usage-health (how each record type is displayed),
  // `surfaces.context`: what a frame is about and its brand (contract v3), and
  // `surfaces.frameRead`: the one frame read door (declared reads).
  surfaces: mergeRouters(
    surfacesRouter,
    surfaceContextRouter,
    surfaceFrameReadRouter
  ),
  // A signed-in session's ticket to one document's live room (0470).
  realtime: realtimeRouter,
  propertyDefs: propertyDefsRouter,
  profileProperties: profilePropertiesRouter,
  relationDefs: relationDefsRouter,
  profileRelations: profileRelationsRouter,
  agentUsers: agentUsersRouter,
  // Computers (MACHINE-IDENTITY-PLAN W5): Connected › Computers.
  machines: machinesRouter,
  scriptOnce: scriptOnceRouter,
  // What is installed on the person's computers, and the one install flow
  // of a tool onto one of them (decision 8023c577): pod admin's door.
  installations: installationsRouter,
  // Signed-in devices of the Synap apps.
  devices: devicesRouter,
  // The devices registry: the Devices page. `fleet`, because `devices`
  // above is the signed-in apps.
  fleet: fleetRouter,
  // Stored ways Synap AI works, picked on a chat turn (design 880e6ec7,
  // decision 5c657b30).
  personalities: personalitiesRouter,
  // What reaches an agent, and which agents a skill or rule reaches now
  // (Know-how, founder 11 Dec 2026). Read-only.
  knowhow: knowhowRouter,
  presence: presenceRouter,
  governanceRules: governanceRulesRouter,
  // The person's hands-off window over deploy approvals (0595).
  handsOffWindows: handsOffWindowsRouter,
  governanceCeilings: governanceCeilingsRouter,
  guidelines: guidelinesRouter,
  govConfig: govConfigRouter,
  mcpServers: mcpServersRouter,
  agentConfigs: agentConfigsRouter,
  agents: agentsRouter,
  widgetDefinitions: widgetDefinitionsRouter,
  cells: cellsRouter,
  // Renderer bundles: the host modules and the cells a host draws with.
  renderers: renderersRouter,
  cellInstances: cellInstancesRouter,
  channelGateway: channelGatewayRouter,
  import: importRouter,
  // The Library — everything the person keeps (capture-vs-library decision, wave L2).
  library: libraryRouter,
  connectors: connectorsRouter,
  notifCenter: notifCenterRouter,
  connectionPrefs: connectionPrefsRouter,
  proactive: proactiveRouter,
  // Pod admin › Settings › Appearance: the one stylesheet that re-skins the console.
  consoleTheme: consoleThemeRouter,
  // Pod admin › Pod health: resource readings, alert thresholds, host actions.
  podHealth: podHealthRouter,
  podPurpose: podPurposeRouter,
  podContentLanguage: podContentLanguageRouter,
  backups: backupsRouter,
  sync: syncManagementRouter,
  trustedIssuers: trustedIssuersRouter,
  applicationConnections: applicationConnectionsRouter,
  oauthClients: oauthClientsRouter,
  sourceConfigs: sourceConfigsRouter,
  sourceSubscriptions: sourceSubscriptionsRouter,
  feeds: feedsRouter,
  automations: automationsRouter,
  devplane: devplaneRouter,
  audit: auditRouter,
  secretsVault: secretsVaultRouter,
  subscriptions: subscriptionsRouter,
  aiProviders: aiProvidersRouter,
  aiProviderCredentials: aiProviderCredentialsRouter,
  synapAi: synapAiRouter,
  focusSessions: focusSessionsRouter,
  playbooks: playbooksRouter,
  playbookRuns: playbookRunsRouter,
  agentRuns: agentRunsRouter,
  activity: activityRouter,
  runs: runsRouter,
  workflows: workflowsRouter,
  artifacts: artifactsRouter,
  projects: projectsRouter,
  outputs: outputsRouter,
  tracks: tracksRouter,
  sendLine: sendLineRouter,
  lifecycle: lifecycleRouter,
  flow: flowRouter,
  workers: workersRouter,
  onboarding: onboardingRouter,
  // Settings › Privacy: share setup milestones with the CP (plan §5, OQ3).
  onboardingMilestones: onboardingMilestonesRouter,
  // Dictation engines: their order and the cloud switch (WP6 S1); the
  // engines are read at GET /api/media/transcribe.
  transcription: transcriptionRouter,
  // This pod's AI availability for the caller, and the re-check an app
  // calls after a top-up (W3 C4).
  aiAvailability: aiAvailabilityRouter,
  diagnose: diagnoseRouter,
  signal: signalRouter,
  signals: signalsRouter,
  // Work › Ship — the release read (dev.repo_snapshot facts, folded).
  workRelease: workReleaseRouter,
  typesense: typesenseRouter,
  n8nActions: n8nActionsRouter,
  users: usersRouter,
  // Places — "open where it lives" (entity → source app target).
  places: placesRouter,
  // Brand — the ONE brand-workspace resolution (same as GET /api/hub/brand/kit).
  brand: brandRouter,
  // Marketplace — the pod-owned catalog (browse, preflight, install).
  marketplace: marketplaceRouter,
  // Package updates — what a catalog update does field by field, applied
  // with a choice per field, with History and Undo (pod admin).
  packageUpdates: packageUpdatesRouter,
});

export type AppRouter = typeof coreRouter;
