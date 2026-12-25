/**
 * API Package - Main Export
 */

export * from "./trpc.js";
// The service-key door lives in @synap/database; re-exported for apps/api.
export { encryptServiceKey, resolveServiceKey } from "@synap/database";
export * from "./context.js";
export { eventsRouter } from "./routers/events.js";
export { captureRouter } from "./routers/capture.js";
export { chatRouter } from "./routers/chat.js";
export { suggestionsRouter } from "./routers/suggestions.js";
export { systemRouter } from "./routers/system.js";
export { hubRouter } from "./routers/hub.js";
export { hubProtocolRestApp } from "./routers/hub-protocol-rest.js";
export { AUTOMATION_SCHEMA } from "./routers/hub-protocol/rest/automation-schema-doc.js";
export { apiKeyService } from "./services/api-keys.js";
export { ImportOrchestrator } from "./services/import-orchestrator.js";
// The background approval job (handler slot of @synap/jobs proposal-approve).
export { runApprovalJob } from "./services/proposals/approval-runs.js";
export { runAskLaterReturn } from "./services/focus-sessions/ask-later.js";
// The store-first bulk import job (handler slot of @synap/jobs import-units).
export { runImportUnitsJob } from "./services/import/import-units-job.js";
// The large corpus import job (handler slot of @synap/jobs import-corpus).
export { runImportCorpusJob } from "./services/import/import-corpus-job.js";
// The Library light read: the job handler + hourly sweep the app registers in
// the @synap/jobs slots at boot.
export {
  runLibraryLightReadJob,
  sweepLibraryLightReads,
} from "./services/library/light-read-queue.js";
// The Library keep-alive pass (daily): the app registers it in its @synap/jobs slot.
export { runLibraryKeepAlive } from "./services/library/keep-alive.js";
export { expireLibraryRelayFiles } from "./services/libraries/add.js";
// The morning brief pass (every 15 min): the app registers it in its @synap/jobs slot.
export { runMorningBriefs } from "./services/morning-brief/morning-brief.js";
export { hubProtocolRouter } from "./routers/hub-protocol/index.js";
// Where code skills run (/health `skillRuntime`) and the boot warm-up.
export {
  skillRuntimeHealth,
  warmSkillRuntime,
} from "./services/skills/runner/index.js";
export { integrationsCapabilitiesApp } from "./routers/integrations-capabilities.js";
export { syncReceiveApp } from "./routers/sync.js";
export { brandIconsApp } from "./brand-icons.js";
export { webhooksInboundRouter } from "./routers/webhooks-inbound.js";
export { createHubProtocolCallerContext } from "./routers/hub-protocol/utils.js";
export { proposalsRouter } from "./routers/proposals.js";
export {
  resolveIntelligenceService,
  selectIntelligenceService,
  envIntelligenceEndpoint,
  describeServingIntelligence,
} from "./utils/intelligence-routing.js";
export { getPodCallback, type PodCallback } from "./utils/pod-callback.js";
// The pod-level switch for a shell on the pod host (DevPlane local terminal).
export {
  isLocalShellAllowed,
  LOCAL_SHELL_ENV,
} from "./utils/local-shell-switch.js";
// The one pod-admin predicate (owner/admin of the live pod-admin space).
export { isPodAdmin } from "./utils/workspace-role.js";
export {
  ensureAgentThread,
  ensureWorkspaceGroupChannel,
  ensureProactiveFeedChannel,
  getAgentIdBySlug,
} from "./utils/personal-channel.js";
export { mcpHttpApp } from "./routers/mcp/http-handler.js";
export { mcpToolTimings } from "./routers/mcp/tool-timings.js";
export { readOnlyToolNames as mcpReadOnlyToolNames } from "./routers/mcp/define-tool.js";
// Pod-as-OAuth-2.1-authorization-server (Path B): /.well-known/*, /register,
// /authorize, /token. Mounted at the pod root in apps/api/src/index.ts.
export { oauthApp } from "./routers/oauth/routes.js";
export { podIdentityJwksApp } from "./routers/pod-identity-jwks.js";
export {
  configuredPodAdminBase,
  configuredPodAdminConsentUrl,
  type PodAdminConfigResult,
} from "./utils/pod-admin-url.js";
export { fileUploadApp } from "./routers/file-upload.js";
export { externalSkillsApp } from "./routers/external/skills.js";
export { externalChatApp } from "./routers/external/chat.js";
export { chatStreamApp } from "./routers/chat-stream.js";
export { mediaTranscribeApp } from "./routers/media-transcribe.js";
export { captureProgressStreamApp } from "./routers/capture-progress-stream.js";
export { openaiCompatApp } from "./routers/external/openai-compat.js";
export { apiKeysRouter } from "./routers/api-keys.js";
export { ensureSynapCoreCapability } from "./services/capabilities/ensure-synap-core.js";
export { ensureSystemSkills } from "./services/capabilities/ensure-system-skills.js";
export { adoptLegacyAppKeys } from "./services/app-connect.js";
export {
  backfillManagedPodSynapAiReach,
  grantOwnerSynapAiDefaultReach,
  grantPodOwnerSynapAiReachIfNeverSet,
} from "./services/synap-ai-ceiling.js";
export { upgradeUntouchedAiPreset } from "./services/ai-preset-upgrade.js";
export { ensurePodGeneralSpace } from "./services/pod-general-space.js";
export {
  ensureCoreRenderers,
  CORE_MCP_RENDERERS,
} from "./services/cells/ensure-core-renderers.js";
export { backfillCapabilityEmits } from "./services/capabilities/backfill-capability-emits.js";
export {
  ensureCaptureAgent,
  getCaptureAgentUserId,
} from "./services/capture-agent/ensure-capture-agent.js";
export {
  ensureSessionNarrativeRule,
  ensureDocumentRefresherRule,
} from "./services/session-document/ensure-narrative-rule.js";
export {
  createCapabilityFromDefinition,
  loadCapabilityTemplate,
  type CreateCapabilityResult,
  type CapabilityDefinitionWithPlaybooks,
} from "./services/capabilities/create-from-definition.js";
export {
  capabilityDefinitionDrift,
  canonicalJson,
  type CapabilityDriftResult,
  type InstalledSkillRow,
  type DefinitionSkillRow,
} from "./services/capabilities/capability-drift.js";
export {
  reconcileCapabilitiesToTemplates,
  reconcileChangedCapabilityTemplates,
  type CapabilityReconcileReport,
  type CapabilityReconcileEntry,
  type CapabilityUpdateHold,
} from "./services/capabilities/reconcile-capabilities-to-templates.js";
// What waits for a space's owner: told once per version, closed when settled.
export { syncSpaceUpdateNotices } from "./services/package-updates/space-update-notices.js";
// The renderer bundle's update pass, after each official catalog sync.
export {
  syncRendererBundleUpdates,
  type RendererBundleSyncOutcome,
  type RendererUpdateSettings,
} from "./services/renderers/renderer-bundle-updates.js";
export {
  reconcileStandaloneConfigsToTemplates,
  detachStandaloneConfigSource,
  type StandaloneReconcileReport,
  type StandaloneReconcileEntry,
  type StandaloneKind,
  type DetachResult,
} from "./services/capabilities/reconcile-standalone-configs-to-templates.js";
// The catalog installs every official agent template on every pod (D8).
export {
  installOfficialAgentTemplates,
  type OfficialAgentTemplatesReport,
} from "./services/agent-templates/official.js";
// Agents link to their template by themselves when it is clear, else the
// person is asked once (D10).
export {
  selfHealAgentTemplateLinks,
  type SelfHealReport,
} from "./services/agent-templates/self-heal.js";
// Pod care (decision 9c39c3b4): the owner's card for a disk alert; its answer
// (routed by the answer router, R5c) runs the fix they picked through the
// host action door.
export { runPodCare, type PodCareReport } from "./services/pod-care/index.js";
export {
  orderWorkspacesByTemplateDependencies,
  type OrderableWorkspaceRow,
  type TemplateForOrdering,
  type TemplateDependencyRef,
  type TemplateLookup,
} from "./services/workspace-reconcile-order.js";
export {
  resolveWorkspaceTemplate,
  type ResolvedWorkspaceTemplate,
} from "./services/capabilities/resolve-workspace-template.js";
// Invite accept door + token lookup, for the Kratos registration gate's
// invite-bound Synap Cloud sign-up (apps/api webhooks/kratos.ts).
export { acceptInviteFor } from "./routers/workspaces/accept-invite-for.js";
export {
  findInviteByToken,
  inviteTokenColumns,
} from "./routers/workspaces/invite-token.js";
export { ensureUserRow } from "./scripts/create-admin-user.js";
export { healthRouter } from "./routers/health.js";
export { projectsRouter } from "./routers/projects.js";
export { sourceConfigsRouter } from "./routers/source-configs.js";
export { adminSourceConfigsRouter } from "./routers/admin-source-configs.js";
// The code-host events the Control Plane forwards (POST /api/code-host/events).
export { codeHostEventsRouter } from "./routers/code-host-events.js";
export { registerCodeHostDeliveryHandler } from "./services/github/code-host-delivery.js";
export {
  DeliveryService,
  type DeliveryRequest,
  type DeliveryResult,
  type DeliveryChannelTarget,
  type DeliverySurface,
  type DeliveryContent,
} from "./services/DeliveryService.js";
export {
  FeedConfigSchema,
  RSSFeedConfigSchema,
  ProactiveFeedConfigSchema,
  FeedStatusSchema,
  FeedExecutionPayloadSchema,
  FeedMessageMetadataSchema,
  parseFeedConfig,
  getDefaultRSSConfig,
  getDefaultProactiveConfig,
  type FeedConfig,
  type RSSFeedConfig,
  type ProactiveFeedConfig,
  type FeedStatus,
  type FeedExecutionPayload,
  type FeedMessageMetadata,
} from "./types/feed-config.js";

export {
  requireUserId,
  userScope,
  userScopeAnd,
  type EventDataWithUser,
} from "./utils/user-scoped.js";

// Export the 5xx error-egress sanitizer (the one door for what a server fault
// may tell a client — see middleware/error-egress.ts).
export { sanitizeErrorEgress } from "./middleware/error-egress.js";
// The ONE redactor for secrets carried in a URL path (public share / form
// tokens, calendar feeds, agent setup links) — every log sink uses it.
export { redactSecretPath } from "./middleware/redact-secret-path.js";
// The app API's session gate: a Kratos session, or a Synap app's device token
// (middleware/app-session.ts). `/trpc` and `/api/ws-ticket` mount it.
export {
  appSessionMiddleware,
  bearerCredential,
} from "./middleware/app-session.js";
export {
  admitPodReadSession,
  refuseGuestSession,
} from "./access/guest-containment.js";
// The renderer bundle's sha-addressed module door (decision a2e3315c):
// `GET /api/renderers/modules/:sha256` reads one module of the active set.
export { readRendererHostModuleBySha256 } from "./services/renderers/read-renderer-bundle.js";
// "Is this person inside this pod at all?" — `/api/session` returns it so a
// client renders "No access to this pod" instead of collecting 403s.
export { podAccessOf, type PodAccess } from "./access/pod-access.js";

// Export event streaming utilities
export { eventStreamManager } from "./event-stream-manager.js";
export { setupEventBroadcasting } from "./setup-event-broadcasting.js";
export { startSessionChangedListener } from "./utils/session-changed-listener.js";
export { startEventStreamRelayListener } from "./utils/event-stream-relay.js";

// Export CORS cache for dynamic origin management
export {
  getDynamicCorsOrigins,
  setDynamicCorsOrigins,
} from "./utils/cors-cache.js";

// Export utilities for webhook handling
export { syncUserFromKratos } from "./utils/kratos-sync.js";

// Proof of presence (W3 slice 3): Kratos' settings guard asks these before a
// passkey change by a person who already holds a proof factor.
export {
  hasProofFactor,
  notifyFactorChanged,
} from "./services/presence/factors.js";
export { redeemPasskeyChangeGrant } from "./services/presence/passkey-change.js";
// Provider account access (contract b64cc9f4): the person hears that the
// pod's federation issuer asked for a one-time password link.
export { notifyProviderAccountLink } from "./notifications/provider-account-link-notice.js";
// New recovery codes (`/api/account-recovery/codes`) are a new proof factor:
// a person who holds one proves presence through the same gate.
export { assertPresenceForRequest } from "./services/presence/gate.js";
// The account-recovery door judges a first factor like presence.totp.begin
// (a credential presented AT the pod, recently), and lets a typed code count
// only in a person's browser session.
export {
  kratosCredentialTime,
  runAsBrowserPerson,
} from "./utils/device-session.js";

// Recovery codes: generated, hashed and matched in ONE place, for the account
// recovery doors (apps/api) and the presence proof (a recovery code proves
// presence, the recovery ladder).
export {
  generateRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  matchRecoveryCode,
  newBatchSalt,
  type CandidateCode,
} from "./services/account-recovery/codes.js";

// Export vault resolver utilities (used by ssh-proxy and other server-side consumers)
export {
  isVaultReference,
  parseVaultReference,
  resolveVaultSecret,
  resolveVaultReferences,
} from "./utils/vault-resolver.js";

// Export generic trusted-issuer JWT verification. CP-named aliases remain for
// older Pod routes while those routes migrate to the generic boundary.
export {
  verifyIssuerJwt,
  verifyTrustedIssuerJwt,
  verifyCpJwtWithTrust,
  clearJwksCache,
  podAudience,
} from "./utils/jwks-client.js";
export { normalizeIssuerUrl } from "./utils/issuer-url-safety.js";
export {
  fetchFederationMetadata,
  type FederationMetadata,
} from "./utils/federation-metadata-client.js";
export {
  syncTrustedIssuerScopeRequest,
  type ScopeRequestSyncOutcome,
} from "./services/trusted-issuers/scope-request-proposal.js";
export {
  APPLICATION_CONNECTION_SCOPES,
  normalizeApplicationClientId,
  normalizeApplicationOrigin,
  normalizeApplicationCallbackUrl,
  normalizePublisherUrl,
  normalizeApplicationConnectionScopes,
  hashOpaqueApplicationConnectionValue,
  createOpaqueApplicationConnectionValue,
  buildApplicationConnectionReturnUrl,
  requesterAccountView,
  type ApplicationConnectionScope,
  type RequesterAccountView,
  type VerifiedRequesterAccount,
} from "./utils/application-connection.js";
export {
  setTrustedIssuerSeedHealth,
  getTrustedIssuerSeedHealth,
} from "./utils/startup-health.js";

// Export split-brain detection service
export {
  getSyncGenerationState,
  getSyncGenerationRow,
  isPodReadOnly,
  promoteToPrimary,
  incrementGeneration,
  recordPeerGeneration,
  invalidateSyncGenerationCache,
} from "./utils/split-brain-service.js";

export {
  createAndVerifyHubInboundKey,
  toRegistrationTrace,
  type RegistrationOutcome,
  type RegistrationResult,
  type RegistrationTrace,
} from "./services/external-registration.js";
export { attachAgentKeyGrant } from "./services/agent-identity-service.js";
export { attachFullAccessGrant } from "./services/key-grant.js";

export { consumeLinkToken } from "./utils/consume-link-token.js";

// Export utilities for default whiteboard creation
// Re-export ensureDefaultWhiteboard from @synap/database for convenience
export { ensureDefaultWhiteboard } from "@synap/database";

import { createContext } from "./context.js";

export {
  resolveProviderCredential,
  resolveProviderCredentialsBatch,
} from "./routers/ai-provider-credentials.js";

import { coreRouter } from "./root.js";
import type { AppRouter } from "./root.js";
export type { AppRouter };
export { coreRouter };

// Reactions / Pulse projection types — the read-only "Reactions" UI model.
export type {
  Reaction,
  ReactionKind,
  ReactionLens,
  ReactionEvent,
  WebhookDeliveryItem,
} from "./types/reactions.js";
export {
  INTERNAL_REACTION_KINDS,
  EXTERNAL_REACTION_KINDS,
} from "./types/reactions.js";

// Serve coreRouter (root.ts) DIRECTLY — the single source of truth. The dynamic
// registry is retired: it served a force-cast `as AppRouter` that had drifted
// from coreRouter (governanceRules/knowledge 404'd; diagnose/users/typesense/
// n8nActions served untyped). No plugin ever used it, and it snapshotted at boot
// so runtime registration was dead on arrival.
export const appRouter: AppRouter = coreRouter;

// Explicit re-export for server
export { createContext };

// ============================================================================
// DEPRECATED: Re-exports from @synap/shared-utils for backward compatibility
// These will be removed in a future version. Import directly from
// @synap/shared-utils instead.
// ============================================================================

/** @deprecated Import from @synap/shared-utils instead */
export {
  withRetry,
  withRetryResult,
  RetryableError,
  NonRetryableError,
  sleep,
  DB_RETRY_OPTIONS,
  API_RETRY_OPTIONS,
  type RetryOptions,
} from "@synap/shared-utils";

/** @deprecated Import from @synap/shared-utils instead */
export {
  CircuitBreaker,
  CircuitBreakerRegistry,
  circuitBreakerRegistry,
  type CircuitState,
  type CircuitBreakerOptions,
  type CircuitBreakerStats,
} from "@synap/shared-utils";

export {
  routeSignal,
  type RouteSignalInput,
  type RouteSignalResult,
  type SignalDomain,
  type SurfaceKind,
  type SurfaceResult,
} from "./utils/delivery-router.js";

export {
  runMailFeed,
  type RunMailFeedResult,
} from "./services/mail-feed/run-mail-feed.js";
export {
  notifyIntelligenceServiceUnhealthy,
  type NotifyIntelligenceServiceUnhealthyInput,
} from "./services/connection-health/notify-service-unhealthy.js";
// Exported for @synap/jobs' `registerParkedEventsSignal` IoC slot (the
// event outbox sweeper's parked types → one bell card per type per day).
export { raiseParkedEventSignals } from "./services/event-outbox/parked-events-signal.js";
export {
  runCalBackfill,
  type RunCalBackfillResult,
} from "./services/calcom/run-cal-backfill.js";
export {
  sweepDegradedCaptures,
  type DegradedSweepResult,
} from "./services/captures/restructure-degraded-captures.js";
export {
  runFirefliesIngest,
  type RunFirefliesIngestInput,
  type RunFirefliesIngestResult,
} from "./services/fireflies/run-fireflies-ingest.js";
export {
  runFirefliesBackfill,
  type RunFirefliesBackfillResult,
} from "./services/fireflies/run-fireflies-backfill.js";
export { runInboundAttachmentIngest } from "./services/connectors/ingest-inbound-attachments.js";
export {
  runMessagingHistoryImport,
  type MessagingHistoryImportResult,
} from "./services/connectors/messaging-history-import.js";
export {
  runMessagingWebhookEnsure,
  type RunMessagingWebhookEnsureResult,
} from "./services/connectors/messaging-webhook-ensure.js";
export {
  runLinkedinReachSweep,
  type LinkedinReachSweepResult,
} from "./services/connectors/linkedin-reach-sync.js";
// Entity media copy (D2): the reactor (registered at boot) enqueues; the runner
// fills the jobs IoC slot and copies an entity's external images into the pod.
export { runEntityMediaCopy } from "./services/media-copy/copy-entity-media.js";
export { backfillEntityMediaCopies } from "./services/media-copy/backfill-media-copy.js";
export { backfillLibraryItemMedia } from "./services/media-copy/backfill-library-media.js";
export {
  backfillFalBookmarkMedia,
  FAL_BOOKMARK_BACKFILL_RUN_CEILING,
  FAL_BOOKMARK_BACKFILL_RUN_MAX,
  type FalBookmarkBackfillReport,
} from "./services/media-copy/backfill-fal-bookmark-media.js";
export { backfillDocumentTitleHeadings } from "./services/document-title/backfill-title-heading.js";
export { registerEntityMediaCopyReactor } from "./services/media-copy/media-copy-reactor.js";
// An automation's `record_observation` step reaches the ONE observation writer
// through this (the jobs `observation-door` slot, filled at boot).
export { recordObservationFromAutomation } from "./services/observations/record-observation-from-automation.js";
// Dev loop (plan v5 T2): the observation door enqueues a fact the pod acts on;
// this runner fills the jobs IoC slot (the merge sweeper). `recordPodDeployed`
// is the pod's own `dev.deployed`, read at boot after a successful update.
export { runDevLoopObservation } from "./services/dev-loop/run-observation.js";
export { recordPodDeployed } from "./services/dev-loop/pod-deployed.js";
// The session outcome doors an automation's GRANTED outcome verb reaches
// (complete_outcome / post_evidence / reevaluate_criterion), via the jobs slot.
export { sessionOutcomeDoor } from "./services/dev-loop/session-outcome-door.js";
export {
  runEventSync,
  type RunEventSyncResult,
} from "./services/event-sync/run-event-sync.js";
export {
  runConnectionSync,
  runScheduledConnectionSyncs,
  enqueueConnectionSync,
  getConnectionSyncStatus,
  registerSyncKind,
  getSyncKinds,
  isProviderSyncEnabled,
  CONNECTION_SYNC_QUEUE,
  type RunConnectionSyncResult,
  type ConnectionSyncStatus,
  type SyncTriggerReason,
  type SyncPhase,
  type SyncCounts,
  type SyncKindHandler,
  type SyncKindContext,
  type KindSyncResult,
  type KindSyncState,
  type ProviderSyncConfig,
  type StoredKindSyncConfig,
  type ResolvedKindSyncConfig,
} from "./services/event-sync/connection-sync.js";
export { reconcileLiveConnections } from "./services/capabilities/capability-nango-sync.js";
export { refreshPokedConnectionScopes } from "./services/capabilities/connection-scopes.js";
export { scanStaleProposals } from "./services/proposals/scan-stale-proposals.js";
// Exported for @synap/jobs' learning-loop IoC slots (governance-tighten-cron,
// prompt-quality-cron): jobs cannot import this package statically.
export { recommendTightenForAllAgents } from "./services/proposals/recommend-tighten.js";
export { notifyPromptVersionRegressions } from "./services/intake/prompt-version-regression.js";
export {
  expireLapsedProposals,
  expireSessionEphemerals,
} from "./services/proposals/expire-lapsed-proposals.js";
// Exported for @synap/jobs' `registerCleanupPackRunner` IoC slot.
export { fileCleanupPacks } from "./services/pod-hygiene/cleanup-pack.js";
// Exported for @synap/jobs' `registerNotificationCreator` IoC slot — the ONE
// notification write door, reached from jobs without jobs importing @synap/api.
export { NotificationService } from "./notifications/NotificationService.js";
export {
  notifyPodUpdateOutcome,
  describePodUpdateOutcome,
  POD_UPDATE_FAILED_NOTIFICATION_TYPE,
  type PodUpdateOutcomeInput,
} from "./notifications/pod-update-outcome.js";
// Pod health (plan P3, G10): the 2-min resource check (@synap/jobs'
// `registerPodHealthHandler` IoC slot), the event-loop reader apps/api fills,
// and the read the provision status reports.
// Pod health metrics (plan 8e355eba W1): the 15-min tick that stores the
// registered metrics' readings (@synap/jobs' `registerHealthMetricsHandler`).
export { runHealthTick } from "./services/health/tick.js";
export {
  runPodHealthCheck,
  readPodHealth,
  openResourceAlerts,
  podResourcesStatus,
  registerEventLoopP99Reader,
} from "./services/pod-health/index.js";
// Search readiness (finding 31554d20): /health's `search` field reads the same
// derivation as the pod's `search` resource alert.
export {
  cachedSearchReadiness,
  checkSearchReadiness,
  type SearchReadiness,
} from "@synap/search";
// Plan "Pod resilience" G7b: apps/api reads deploy/state/events.jsonl and
// hands the host heal's events here (the same mount and audience as U4).
export {
  notifyPodHealEvents,
  type PodHealEvent,
} from "./notifications/pod-heal-notice.js";
// Boot-time IoC: api registers the pod-wide proposal notification reactor onto
// the @synap/events reactor registry, so a proposal filed from @synap/jobs (the
// widen-lane scanner) still reaches the pod owner + admins without jobs ever
// importing api. Called from apps/api/src/index.ts.
export { registerPodWideProposalReactor } from "./notifications/pod-wide-proposal-reactor.js";
export { registerProposalSettleReactor } from "./notifications/proposal-settle-reactor.js";
// Same boot-time IoC for the session unblock notification: the close door emits
// `focus_session.closed`, this reactor derives whether the LAST open blocker
// just went away and notifies once. See session-unblock-reactor.ts.
export { registerSessionUnblockReactor } from "./notifications/session-unblock-reactor.js";
// Same close event: a child run that works a step of another run (a stage that
// `uses` a playbook) hands its outputs back and moves that run on.
export { settleStageChildWaitEffect } from "./services/playbooks/stage-child.js";
export { releaseLinkWaitEffect } from "./services/links/blocked-by-waits.js";
// A `proposed` decision is a question for the person: the decision-ask
// reactor opens ONE owed ask slot for it, and retires it once the decision is
// resolved elsewhere. See services/decisions/decision-ask-reactor.ts.
export { registerDecisionAskReactor } from "./services/decisions/decision-ask-reactor.js";
export { retireUnaskedDecisionAsks } from "./services/decisions/retire-unasked-decision-asks.js";
// Exported for @synap/jobs' `registerRunTurnPersisted` IoC slot.
export { settleRunTurnPersisted } from "./services/runs/run-turn-end.js";
// Exported for @synap/jobs' `registerAppliedApprovalFailureRecorder` IoC slot:
// a request already approved that a worker failed to apply.
export { recordAppliedApprovalFailure } from "./services/proposals/record-applied-approval-failure.js";
// Session recall runner — apps/api fills the @synap/jobs `registerSessionRecallRunner`
// slot with it at boot.
export { runSessionRecall } from "./services/focus-sessions/session-recall.js";
// An ended playbook run is graded once: the reactor on its close, and the
// runner for @synap/jobs' `registerEndedRunGrader` slot.
export {
  gradeEndedRun,
  registerEndedRunGradeReactor,
} from "./services/focus-sessions/grade-ended-run.js";
// Same close event, different news: the session ENDED with required criteria
// still unmet: the words of the built-in rule's notice (R5d).
export { registerCriteriaUnmetNotice } from "./notifications/session-criteria-unmet-notice.js";
// The goal loop (W4): a run closing in a goal, or the goal moving / its loop
// switched on, makes the goal look for its next run (goal-loop-reactor.ts);
// the reaper's hourly tick re-checks the rest through `sweepGoalLoops`.
export { registerGoalLoopReactor } from "./services/tracks/goal-loop-reactor.js";
export { registerRetireSatisfiedProposalsReactor } from "./services/proposals/retire-satisfied-reactor.js";
// An import run whose every proposal was declined closes on the decision
// (import-run-declined-reactor.ts); the ended-run sweep stays its backstop.
export { registerImportRunDeclinedReactor } from "./services/import/import-run-declined-reactor.js";
// An observation's follow-ups (plan c9b5b7ac D5a): its automation trigger and
// the pod's own sweep, run from its owed delivery (record-observation.ts).
export { registerObservationReactors } from "./services/observations/record-observation.js";
// Exported for @synap/jobs' `registerHoldResumeFollowUp` IoC slot (W4): what
// a goal's or a session's hold resume owes after the move.
export { holdResumeFollowUp } from "./services/lifecycle/hold-resume-follow-up.js";
// Criteria the AI judge could not grade are graded again (`regrade_checks`).
export { regradeChecksWaitEffect } from "./services/focus-sessions/held-grade.js";
// THE wake door as a Wait's effect (`wake_session`), registered at boot.
export { wakeSessionWaitEffect } from "./services/focus-sessions/wake-session-wait.js";
export { staleSessionWaitEffect } from "./services/focus-sessions/stale-session-wait.js";
export {
  closeProposalWaitEffect,
  coverMootWaits,
} from "./services/proposals/close-moot-proposal.js";
// Its producers for news (a lane's run ended or closed, a blocked run's
// answer): the reactor that binds those wake Waits, registered at boot.
export { registerSessionWakeReactor } from "./services/focus-sessions/session-wake-waits.js";
// A decision's timeout as a Wait's effect (W5c), registered at boot.
export { decisionTimeoutWaitEffect } from "./services/decisions/decision-timeout.js";
// Exported for @synap/jobs' `registerAiHeldGateRegrader` IoC slot: a check
// gate held because AI was not available grades again when AI is back.
export { regradeAiHeldGate } from "./services/focus-sessions/ai-held-gate.js";
// Exported for @synap/jobs' `registerAskCloser` IoC slot (A7): a question's
// Wait closes it through the slot door, in the Wait's own transaction.
export { closeAskOnWait } from "./services/focus-sessions/close-ask.js";
// Exported for @synap/jobs' `registerTemplateCurrentReader` IoC slot: a Wait
// on `template:<space>` reads template health.
export { isSpaceTemplateCurrent } from "./services/template-health.js";
// Exported for @synap/jobs' `registerAiAvailabilityNotifier` IoC slot: the
// payers' notice when the pulled AI availability changes (W3 C5).
export { notifyAiAvailabilityChange } from "./services/ai-availability/notify.js";
export { meetOutcomesReactionEffect } from "./services/reactions/meet-outcomes-effect.js";
export { reachStageStatusReactionEffect } from "./services/reactions/reach-stage-status-effect.js";
export { advanceStageReactionEffect } from "./services/reactions/advance-stage-effect.js";
// The explicit-target effects (R3), shared by reactions and Waits: each acts
// on one target through its own door.
export {
  notifyEffect,
  notifyReactionEffect,
  registerReactionNotice,
  type ReactionNotice,
  type ReactionNoticeBuilder,
} from "./services/reactions/notify-effect.js";
export {
  closeAskEffect,
  closeAskReactionEffect,
} from "./services/reactions/close-ask-effect.js";
export {
  resumeEffect,
  resumeReactionEffect,
} from "./services/reactions/resume-effect.js";
export {
  runFlowEffect,
  runFlowReactionEffect,
} from "./services/reactions/run-flow-effect.js";
export {
  startPlaybookEffect,
  startPlaybookReactionEffect,
} from "./services/reactions/start-playbook-effect.js";
// Recurring items, the close half (was the repeat-next reactor).
export {
  nextItemEffect,
  createNextOccurrenceReactionEffect,
} from "./services/reactions/create-next-occurrence-effect.js";
export {
  listReactionRules,
  type ReactionRuleView,
} from "./services/reactions/list-reaction-rules.js";
// Reactions: the roll-up a relation declares (its effect, its source of
// declarations), each rule's pause, and the pass that seeds their rows.
export { rollUpReactionEffect } from "./services/reactions/roll-up-effect.js";
// R5c: the question kinds, one registry: a rule asks one (`ask`), and the
// person's answer reaches the kind that asked it (`route_answer`).
export {
  askReactionEffect,
  routeAnswerReactionEffect,
} from "./services/reactions/answer-router.js";
// S4: an ask that ends settles, or frees, the ones merged into it.
export { settleMergedAsksReactionEffect } from "./services/reactions/settle-merged-asks-effect.js";
export { relationReactionSource } from "./services/reactions/relation-reactions.js";
export { REACTION_AREA_EFFECTS } from "./services/reactions/areas/index.js";
export { reactionEnabledStates } from "./services/reactions/reaction-rule-rows.js";
export {
  convergeReactionRules,
  convergeReactionRulesSafely,
} from "./services/reactions/reaction-rules-compile.js";
// Exported for @synap/jobs' `registerStatusWatcherRunner` IoC slot (W6): the
// hourly watcher that raises late / approaching / stuck / hold-review signals.
export {
  runStatusWatcher,
  type StatusWatcherResult,
} from "./services/status/watcher.js";
export { sweepGoalLoops } from "./services/tracks/goal-loop.js";
// And the closing report: on the same close event the session document gains
// its structured Outcome / Definition of done / Produced / Decisions sections.
export { registerClosingReportReactor } from "./services/session-document/closing-report-reactor.js";
export { registerDocumentDiagnosticsReactor } from "./services/document-patch/diagnostics-reactor.js";
// The needs-you projection: facts that change a row queue a job; apps/api
// fills the @synap/jobs `registerNeedsYouProjector` slot with `projectFact`.
// Every `session.needs_you` push is its fact's reaction (needs-you-raised.ts).
export { registerSessionNeedsYouReactor } from "./services/focus-sessions/needs-you-raised.js";
export { registerAccessBlockReactor } from "./services/access-requests/access-block.js";
export { sweepSessionBlocks } from "./services/focus-sessions/session-block-sweep.js";
export { registerNeedsYouProjectionReactor } from "./services/signals/attention-projection/reactor.js";
export { projectFact as projectNeedsYouFact } from "./services/signals/attention-projection/project-subject.js";
export { runNeedsYouShadowTick } from "./services/signals/attention-projection/shadow.js";
export { scanBrokenAutomations } from "./services/automations/scan-broken-automations.js";
export {
  runEventEnd,
  type RunEventEndResult,
} from "./services/event-end/run-event-end.js";
// The external-agent status poll (services/agent-dispatch) — apps/api fills
// the @synap/jobs `registerExternalAgentPoller` slot with it at boot.
export { pollExternalAgentRuns } from "./services/agent-dispatch/poll-external-agents.js";
// The compute lease sweeper (services/compute) — apps/api fills the @synap/jobs
// `registerComputeLeaseSweeper` slot with it at boot.
export { releaseExpiredComputeLeases } from "./services/compute/release-expired-leases.js";
export {
  runSessionRecap,
  type RunSessionRecapInput,
  type RunSessionRecapResult,
} from "./services/session-recap/run-session-recap.js";
export {
  executeCapability,
  type ExecuteCapabilityResult,
} from "./services/capabilities/execute-capability.js";
// A need ref → the verb its space's bound provider runs (0426): the jobs slot.
export { resolveNeedVerb } from "./services/needs/space-needs.js";
// The boot backfill of the spaces' need bindings (0426).
export { backfillSpaceNeedBindings } from "./services/needs/space-need-coverage.js";
export { moveLegacyInboundSecrets } from "./services/webhooks/move-legacy-inbound-secrets.js";
// Exported for @synap/database's `registerProposalSessionBinder` slot.
export { bindProposalToStandingSession } from "./services/proposals/proposal-session-binder.js";
// The boot backfill of pending proposals filed before they bound a session.
export { bindLegacyPendingProposals } from "./services/proposals/bind-legacy-pending-proposals.js";
// Exported for @synap/jobs' `registerSessionCloser` IoC slot. A session's
// TERMINAL status has ONE door (@synap-core/types/focus-sessions) — three job
// workers stamped `status:'closed'` with a raw UPDATE and skipped the review
// pack, the ephemeral expiry and both halves of the close event. jobs cannot
// import this package statically (circular dep), so apps/api fills the slot.
export {
  completeFocusSession,
  type CompleteFocusSessionParams,
  type CompleteFocusSessionResult,
} from "./services/focus-sessions/complete-session.js";
// Exported for @synap/jobs' `registerSessionLifecycleSweeper` IoC slot (plan
// d679e92c C6): the hourly reaper closes met work, holds work waiting on a
// merge, cancels work stale for a week and closes ended runs through the
// rules that live here (session kind, the next-move rule, the close door).
export {
  sweepSessionLifecycle,
  runSessionWhere,
  type SessionLifecycleSweepResult,
} from "./services/focus-sessions/session-lifecycle-sweep.js";
// Exported for @synap/jobs' `registerStoppedSessionStaler` IoC slot, the same
// inversion: the reaper stales a session that stopped on its own asks
// (decision E1) through the ONE door that retires those asks.
export {
  staleStoppedSession,
  type StaleStoppedSessionResult,
} from "./services/focus-sessions/stale-stopped-session.js";
// Exported for @synap/jobs' `registerStageAdvancer` IoC slot, for the same
// reason and by the same inversion: a playbook stage's `gate: { kind: "human" }`
// is resolved by ONE door, and the automation `session_update` output used to
// write `current_stage` with a raw UPDATE that walked straight through it.
export {
  advanceSessionStage,
  type AdvanceSessionStageInput,
  type AdvanceSessionStageResult,
  type StageAdvanceSession,
} from "./services/focus-sessions/advance-stage.js";
// Exported for the @synap/jobs flow-validator IoC slot: the pattern detector
// writes `automations` directly and cannot import this package statically.
export {
  validateFlowDefinition,
  flowValidationErrorMessage,
} from "./services/automations/validate-flow.js";
// Exported for @synap/jobs' `registerAgentWaker` IoC slot: an automation's
// `channel_message` with `wakeAgent: true` must reach the SAME auto-respond door
// every other IS turn uses (the `a2ai-one-door` tripwire forbids a second
// enqueue), and jobs cannot import this package statically.
export { triggerAutoRespond } from "./utils/trigger-auto-respond.js";
// Exported for @synap/jobs' `registerKeyGrantAudience` IoC slot: the domain-
// event webhook fan-out asks the SAME key-grant read producer 2 uses (D7).
export { keyGrantReadsSubject } from "./utils/webhook-delivery.js";
export {
  runPlaybook,
  // The propose-mode rule's readiness gate (`registerPlaybookReadinessGate`).
  checkUnattendedPlaybookReadiness,
  type RunPlaybookInput,
  type RunPlaybookResult,
  type RunChainContext,
} from "./services/playbooks/run-playbook.js";
// The appointment half of the same seam: a scheduled `playbook_run` node in
// `appointment` mode fills the `registerSessionScheduler` IoC slot with this.
// The ONE producer of `focus_sessions.status = 'scheduled'`.
export {
  materializeScheduledSession,
  SCHEDULED_FOR_METADATA_KEY,
  SCHEDULED_MISSED_COUNT_METADATA_KEY,
  type ScheduleSessionInput,
  type ScheduleSessionResult,
} from "./services/focus-sessions/schedule-session.js";
export type { ConnectionSelector } from "./connectors/external-dispatch.js";
// Nango's API shape (connection_id ≠ end_user.id) belongs in the connector, not
// in routes — apps/api's Nango webhook needs it to attribute a sync correctly.
export { NangoConnector } from "./connectors/NangoConnector.js";
export {
  readBrokerTrustDiagnostics,
  type BrokerTrustDiagnostics,
} from "./connectors/broker-trust-diagnostics.js";
// W3a — playbook + overlay-pack convergence (boot pass consumers).
export {
  playbookReportConverged,
  reconcileWorkspacePlaybooksToTemplate,
  type WorkspacePlaybooksReconcileReport,
} from "./services/playbooks/reconcile-installed-playbooks.js";
export { convergeActivatorsAtBoot } from "./services/playbooks/playbook-activators.js";
export {
  reconcileInstalledPacks,
  type InstalledPackReconcileOutcome,
} from "./services/reconcile-installed-packs.js";
export { overlayDefinitionForIdentifiedBase } from "./services/compose-overlay.js";
// W4 — the boot pass's base defaults and its stamp channel (one finisher).
export {
  baseDefaultsVersion,
  isSuperseded,
  noteBaseDefaultsAtStart,
  reconcileBaseDefaults,
} from "./services/template-apply/base-defaults.js";
export { installedForStart } from "./services/template-apply/installed-template.js";
export { dateOldNos } from "./services/template-apply/template-items.js";
export { templateGuessOf } from "./services/template-apply/template-guess.js";
export { leaveAsIsAtStart } from "./services/template-apply/start-left-as-is.js";
export { ensureImportPlaybookSafely } from "./services/import/import-playbook.js";
export { finishBootConvergence } from "./services/template-apply-finisher.js";
export {
  resolveTemplateCatalog,
  readOverlayLedger,
  type TemplateCatalogView,
} from "./services/template-health.js";
// Template rules (package `rules[]`) — the boot pass converges them through
// the same three-way-stamped applier the install door uses.
export {
  applyTemplateRules,
  templateRulesConverged,
  type TemplateRuleOutcome,
} from "./services/rules/template-rules.js";
