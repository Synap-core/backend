/**
 * Hub Protocol REST — register-fns barrel.
 *
 * Each `register*Routes(app)` adds a slice of routes to the given Hono app.
 * The root `hub-protocol-rest.ts` orchestrator owns auth middleware and
 * mount order, then calls these registers in the right order.
 */

export { registerAuthRoutes } from "./auth.js";
export { registerOperationsRoutes } from "./operations.js";
export { registerHealthRoutes } from "./health.js";
export { registerHealthDependenciesRoutes } from "./health-dependencies.js";
export { registerUsersRoutes } from "./users.js";
export { registerWorkspacesRoutes } from "./workspaces.js";
export { registerWorkspacesEnsureTemplateRoutes } from "./workspaces-ensure-template.js";
export { registerWorkspaceOpsRoutes } from "./workspace-ops.js";
// Kept as its OWN export statement: `check-orphan-routes.mjs` recognises a
// route file only via an `export { register*Routes }` block containing nothing
// else, so folding the helpers below into this one would make the file read as
// an orphaned route.
export { registerInstalledRoutes } from "./installed.js";
export { registerNeedsRoutes } from "./needs.js";
export {
  packageSlugFromCellTypeKey,
  INSTALLED_KINDS,
  type InstalledKind,
  type InstalledRow,
} from "./installed.js";
export { registerPackageUpdatesRoutes } from "./package-updates.js";
export { registerCatalogRefreshRoutes } from "./catalog-refresh.js";
export { registerThreadsRoutes } from "./threads.js";
export { registerEventsRoutes } from "./events.js";
export { registerEntitiesRoutes } from "./entities.js";
export { registerEntityChannelsRoutes } from "./entity-channels.js";
export { registerIdentityRoutes } from "./identity.js";
export { registerCaptureRoutes } from "./capture.js";
export { registerImportUnitsRoutes } from "./import-units.js";
export { registerSearchRoutes } from "./search.js";
export { registerDocumentsRoutes } from "./documents.js";
export { registerProposalsRoutes } from "./proposals.js";
export { registerSkillsRoutes } from "./skills.js";
export { registerSkillsCrudRoutes } from "./skills-crud.js";
export { registerRulesRoutes } from "./rules.js";
export { registerBriefsRoutes } from "./briefs.js";
export { registerDesignsRoutes } from "./designs.js";
export { registerCommentsRoutes } from "./comments.js";
export { registerChatRoutes } from "./chat.js";
export { registerMediaTranscribeRoutes } from "./media-transcribe.js";
export { registerLibraryRoutes } from "./library.js";
export { registerToolsRoutes } from "./tools.js";
export { registerCapabilitiesRoutes } from "./capabilities.js";
export { registerCapabilitiesCatalogRoutes } from "./capabilities-catalog.js";
export { registerCapabilitiesActionsRoutes } from "./capabilities-actions.js";
export { registerCapabilitiesExecuteRoutes } from "./capabilities-execute.js";
export { registerCapabilityConnectionsRoutes } from "./capability-connections.js";
export { registerLoopsRoutes } from "./loops.js";
export { registerMemoryRoutes } from "./memory.js";
export { registerKnowledgeRoutes } from "./knowledge.js";
export { registerFindRoutes } from "./find.js";
export { registerCommandsRoutes } from "./commands.js";
export { registerAgentUsersRoutes } from "./agent-users.js";
export { registerAgentConfigsRoutes } from "./agent-configs.js";
export { registerAgentPresetsRoutes } from "./agent-presets.js";
export { registerViewsRoutes } from "./views.js";
export { registerProfilesRoutes } from "./profiles.js";
export { registerProjectsRoutes } from "./projects.js";
export { registerTracksRoutes } from "./tracks.js";
export { registerWorkersRoutes } from "./workers.js";
export { registerTrackParticipantsRoutes } from "./track-participants.js";
export { registerSharesRoutes } from "./shares.js";
export { registerFormsRoutes } from "./forms.js";
export { registerAppsRoutes } from "./apps.js";
export { registerPackagesRoutes } from "./packages.js";
export { registerRelationsRoutes } from "./relations.js";
export { registerLinksRoutes } from "./links.js";
export { registerRoutingRoutes } from "./routing.js";
export { registerRelationDefsRoutes } from "./relation-defs.js";
export { registerSessionsRoutes } from "./sessions.js";
export { registerPlaybooksRoutes } from "./playbooks.js";
export { registerWidgetDefinitionsRoutes } from "./widget-definitions.js";
export { registerCellsRoutes } from "./cells.js";
export { registerRenderersRoutes } from "./renderers.js";
export { registerCellInstancesRoutes } from "./cell-instances.js";
export { registerWhiteboardsRoutes } from "./whiteboards.js";
export { registerRealtimeRoutes } from "./realtime.js";
export { registerMcpServersRoutes } from "./mcp-servers.js";
export { registerAutomationsRoutes } from "./automations.js";
export { registerVaultRoutes } from "./vault.js";
export { registerChannelConversationsRoutes } from "./channel-conversations.js";
export { registerChannelsRoutes } from "./channels.js";
export { registerChannelEgressRoutes } from "./channel-egress.js";
export { registerTerminalRoutes } from "./terminal.js";
export { registerProactiveRoutes } from "./proactive.js";
export { registerNotificationsRoutes } from "./notifications.js";
export { registerEntityShareRoutes } from "./entity-share.js";
export { registerSetupRoutes } from "./setup.js";
export { registerDeviceRoutes } from "./device.js";
export { registerDelegationRoutes } from "./delegation.js";
export { registerMcpRedeemRoutes } from "./mcp-redeem.js";
export { registerAgentsRoutes } from "./agents.js";
export { registerMessagingRoutes } from "./messaging.js";
export { registerDiscordRoutes } from "./discord.js";
export { registerDiscordIdentityRoutes } from "./discord-identity.js";
export { registerConnectorsRoutes } from "./connectors.js";
export { registerWebhooksRoutes } from "./webhooks.js";
export { registerSubscriptionsRoutes } from "./subscriptions.js";
export { registerManifestRoutes } from "./manifest.js";
export { registerDiscoverRoutes } from "./discover.js";
export { registerOrientRoutes } from "./orient.js";
export { registerPodConfigRoutes } from "./pod-config.js";
export { registerPodPurposeRoutes } from "./pod-purpose.js";
export { registerRendererBundlesRoutes } from "./renderer-bundles.js";
export { registerPodAdoptRoutes } from "./pod-adopt.js";
export { registerFederationRoutes } from "./federation.js";
export { registerKeysRoutes } from "./keys.js";
export { registerAiProvidersRoutes } from "./ai-providers.js";
export { registerAiProvidersAvailableRoute } from "./ai-providers-available.js";
export { registerFocusSessionsRoutes } from "./focus-sessions.js";
export { registerIntentSurfacesRoutes } from "./intent-surfaces.js";
export { registerGuidelinesRoutes } from "./guidelines.js";
export { registerBrandRoutes } from "./brand.js";
export { registerSurfaceContextRoutes } from "./surface-context.js";
export { registerSurfacesRoutes } from "./surfaces.js";
export { registerFrameReadRoutes } from "./frame-read.js";
export { registerAgentSkillsRoutes } from "./agent-skills.js";
export { registerUiRoutes } from "./ui.js";
export { registerArtifactsRoutes } from "./artifacts.js";
export { registerRunsRoutes } from "./runs.js";
export { registerBoxRunsRoutes } from "./box-runs.js";
export { registerComputerWakesRoutes } from "./computer-wakes.js";
export { registerComputerReportRoutes } from "./computer-report.js";
export { registerPersonalitiesRoutes } from "./personalities.js";
export { registerComputerAgentsRoutes } from "./computer-agents.js";
export { registerAgentTemplatesRoutes } from "./agent-templates.js";
export { registerHostJobsRoutes } from "./host-jobs.js";
export { registerScriptOnceRoutes } from "./script-once.js";
export { registerInstallationsRoutes } from "./installations.js";
export { registerDiagnoseRoutes } from "./diagnose.js";
export { registerWorkflowsRoutes } from "./workflows.js";
export { registerResolveRoutes } from "./resolve.js";
export { registerGraphRoutes } from "./graph.js";
export { registerCentralityRoutes } from "./centrality.js";
export { registerWorkReleaseRoutes } from "./work-release.js";
export { registerTimelineRoutes } from "./timeline.js";
export { registerObservabilityRoutes } from "./observability.js";
export { registerPublicProjectionRoutes } from "./public-projection.js";
export { registerPublicSharesRoutes } from "./public-shares.js";
export { registerPublicSitesRoutes } from "./public-sites.js";
export { registerPublicFormsRoutes } from "./public-forms.js";
// Kept as its OWN export statement: check-orphan-routes.mjs recognises a
// route file only via an `export { register*Routes }` block containing nothing
// else.
export { registerCalendarFeedRoutes } from "./calendar-feed.js";

export type { HubHono } from "./_shared.js";
