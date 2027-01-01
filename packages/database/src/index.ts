/**
 * Database Package - Main Export
 * Pure PostgreSQL with postgres.js
 */

// Export PostgreSQL clients
export { sql, db, getDb } from "./client-pg.js";
export { withAdvisoryLock } from "./advisory-lock.js";
export {
  registerIdentityLock,
  withIdentityLock,
  IdentityLockBusyError,
  type IdentityLockOptions,
  type IdentityLockRunner,
} from "./utils/identity-lock.js";
export { postgresIdentityLock } from "./utils/postgres-identity-lock.js";
export {
  mayWriteRow,
  rowWriteRefusal,
  type RowWriteRefusal,
  type WritableRow,
} from "./utils/row-write-access.js";
export {
  matchVerdicts,
  NoEntityReadFloorError,
  type MatchVerdict,
} from "./utils/match-verdicts.js";
export {
  registerGrantChangeCheck,
  NoGrantChangeCheckError,
  type GrantChangeCheck,
  type GrantChangeRow,
} from "./utils/grant-change-check.js";

// Export RLS functions
export {
  setCurrentUser,
  clearCurrentUser,
  closeDatabase,
} from "./client-pg.js";

// Export all schemas
export * from "./schema/index.js";

// Export all repositories
export * from "./repositories/index.js";

// Export services
export * from "./services/profile-resolution-service.js";
export * from "./services/renderer-binding-service.js";
export * from "./services/facet-resolution-service.js";
export * from "./services/property-validation-service.js";
export { suggestClosest } from "./services/did-you-mean.js";
export * from "./services/property-reconciliation.js";
export * from "./services/property-index-service.js";
export * from "./services/view-filter-compiler.js";
export * from "./services/property-merging-service.js";
export { loadAgentDisplayName } from "./services/agent-display-name.js";
export * from "./services/view-default-columns-service.js";
export * from "./services/encryption-service.js";
export * from "./services/entity-upsert-service.js";
export * from "./services/entity-merge-service.js";
export * from "./services/identity-resolution-service.js";
export * from "./services/trusted-issuer-service.js";
export * from "./services/federated-application-connection-service.js";
export * from "./services/federated-assertion-receipt-service.js";
export * from "./services/user-provisioning.js";
export * from "./services/pod-user-access.js";
export * from "./services/identity-keepers.js";
export * from "./services/pod-invite-scope.js";
export * from "./services/pod-ownership-handover.js";
export * from "./services/capture-routing.js";
export * from "./services/workspace-resolution-service.js";
export * from "./services/project-resolution-service.js";
export * from "./services/team-person-bridge.js";
export * from "./services/entity-body-service.js";

// Export errors
export * from "./errors/index.js";

// Utilities
export * from "./utils/preferences.js";
export * from "./utils/document-version-storage.js";
export * from "./utils/claim-document-revision.js";
export * from "./utils/html-page.js";
export * from "./utils/page-preview.js";
export * from "./utils/skill-version-context.js";
export * from "./utils/ask-definition-guard.js";
export * from "./utils/document-content-replaced.js";
export * from "./utils/document-body-text.js";
export * from "./utils/entity-project-membership.js";
export * from "./utils/project-guardrails.js";
export * from "./utils/place-double.js";
export * from "./utils/reserved-profile-slugs.js";
export * from "./utils/agent-place-index.js";
export * from "./utils/project-twins.js";
export * from "./utils/profile-slug-precedence.js";
export * from "./utils/request-write-context.js";
export * from "./utils/api-usage.js";
export * from "./utils/server-faults.js";
export * from "./utils/perf-report.js";
export * from "./utils/listable-entity.js";
export * from "./utils/grant-read-hook.js";
export * from "./utils/exposure-policy-settings.js";
export * from "./utils/backup-status.js";
export * from "./utils/entity-create-guardrails.js";
export * from "./utils/role-underlying-kind.js";
export * from "./utils/project-slug.js";
export * from "./utils/cp-project-sync-trigger.js";
export * from "./utils/facet-attached-hook.js";
export * from "./utils/materialize-entity.js";
export * from "./utils/stamp-provenance.js";
export * from "./utils/package-definition.js";
export * from "./utils/message-hash.js";
export * from "./utils/persist-assistant-reply.js";
export * from "./utils/emit-message-event.js";
export * from "./utils/insert-focus-session.js";
export * from "./utils/open-run-session.js";
export * from "./utils/session-started-by.js";
export * from "./utils/owed-slot-predicate.js";
export * from "./utils/open-room-question.js";
export * from "./utils/seen-by-agent.js";
export * from "./utils/runner-live.js";
export * from "./utils/run-fence.js";
export * from "./utils/stage-run-waiting.js";
export * from "./utils/session-ai-hold.js";
export * from "./utils/needs-you-predicate.js";
export * from "./utils/awaited-gate-wait.js";
export * from "./utils/stage-gate-wait.js";
export * from "./utils/uuid-from-text.js";
export * from "./utils/live-run-status.js";
export * from "./utils/worker-enablement.js";
export * from "./utils/worker-target-result.js";
export * from "./utils/resolve-session-project.js";
export * from "./utils/resolve-session-workspace.js";
export * from "./utils/session-spawn.js";
export * from "./utils/resolve-or-create-agent-proposal-session.js";
export * from "./utils/agent-proposal-session-memo.js";
export * from "./utils/insert-pending-proposal.js";
export * from "./utils/proposal-transition.js";
export * from "./utils/declined-offer.js";
export * from "./utils/proposal-moot.js";
export {
  entityUpdateAlreadyHeld,
  NOT_TOUCHED_BY_A_PERSON,
  retireProposalsSatisfiedBy,
  type SatisfyingFact,
} from "./utils/retire-satisfied-proposals.js";
export * from "./utils/facet-visibility.js";
export * from "./utils/home-space-visibility.js";
export * from "./utils/pod-membership.js";
export { handOverNamedSpaces } from "./utils/space-owner.js";
export * from "./utils/pod-role.js";
export * from "./utils/invite-acceptance.js";
export * from "./utils/user-visible-where.js";
export * from "./utils/catalog-sync-stamps.js";
export * from "./utils/marketplace-sources.js";
export * from "./utils/official-catalog-digests.js";
export * from "./utils/cp-relay-credential.js";
export * from "./utils/pod-identity.js";
export { stableStringify } from "./utils/stable-stringify.js";
export * from "./utils/pod-cp-auth.js";
export * from "./utils/control-plane-link.js";
export * from "./utils/onboarding-milestones.js";
export * from "./utils/is-delegation.js";
export * from "./utils/agent-turn-overrides.js";
export * from "./utils/model-overrides.js";
export * from "./utils/personal-agent-user.js";
export * from "./utils/workspace-client-projection.js";
export * from "./utils/workspace-identity.js";
export * from "./utils/pg-errors.js";
export * from "./utils/webhook-source-declaration.js";
export * from "./utils/webhook-secret-refs.js";
export * from "./utils/backfill-governance-rules.js";
export * from "./utils/floor-covered-actions.js";
export * from "./utils/governance-rule-provenance.js";
export * from "./utils/reversible-default.js";
export * from "./utils/agent-limit.js";
export * from "./utils/own-fresh-work.js";
export * from "./utils/connection-governance.js";
export * from "./utils/knowledge-contract.js";
// Message shape matcher (shared door) + the config-settings/guideline store.
export * from "./utils/message-shape.js";
export * from "./utils/config-settings.js";
export * from "./utils/pod-settings.js";
export * from "./utils/structure-context.js";
export * from "./utils/import-staging.js";
export * from "./utils/filed-document.js";

// Field encryption at rest — the ONE envelope (@synap-core/field-crypto),
// its cell registry, and the audit/re-encrypt sweep.
export {
  encryptField,
  decryptField,
  resolveField,
  rebindField,
  isEncryptedField,
  podFieldCrypto,
  podFieldCryptoFromEnv,
  createPodFieldCrypto,
  FieldCryptoError,
  type FieldRef,
  type PodFieldCrypto,
  type PodFieldCryptoConfig,
} from "./utils/field-crypto.js";
export {
  sealSyncPeerToken,
  openSyncPeerToken,
} from "./utils/sync-peer-token.js";
export {
  ENCRYPTED_COLUMNS,
  LEGACY_KID,
  PLAINTEXT_KID,
  encryptedColumnName,
  type EncryptedColumn,
  type EncryptedColumnEntry,
  type TextColumn,
  type BlobColumn,
} from "./utils/encrypted-columns.js";
export {
  auditEncryptedColumns,
  reencryptColumns,
  staleCount,
  executorFor,
  type ColumnAudit,
  type ReencryptResult,
} from "./utils/field-crypto-sweep.js";

// Server-side vault encryption
export {
  encryptServerSide,
  decryptServerSide,
  encryptConfig,
  decryptConfig,
  fingerprintPassword,
  isServerVaultAvailable,
  type ServerEncryptedBlob,
} from "./utils/server-vault.js";

// Vault reference resolver
export {
  isVaultReference,
  parseVaultReference,
  resolveVaultSecret,
  resolveVaultReferences,
  getServiceSecret,
  getServiceSecretResult,
  type ServiceSecretResult,
  upsertServiceSecret,
  findRedeemableGrant,
  resolveCapabilityGrant,
  incrementGrant,
  consumeSecretGrantRead,
  VaultGrantError,
  assertGrantScoped,
  UnscopedVaultGrantError,
} from "./utils/vault-resolver.js";
export type { GrantDenialCode, GrantRedeemer } from "./utils/vault-resolver.js";

// Discord REST + the generic Synap→Discord channel mirror (forward half).
// Placed in @synap/database so both @synap/api and @synap/jobs producers reach it.
export { mirrorMessageToBoundExternal } from "./utils/mirror-to-external.js";
export type {
  MirrorChannelRef,
  MirrorMessageParams,
  MirrorResult,
} from "./utils/mirror-to-external.js";
// The ONE pure client-comms firewall predicate — shared by the mirror
// (mirror-to-external) and the routeSignal external door (delivery-router).
export { isClientCommsFirewallTarget } from "./utils/client-comms-firewall.js";
export { insertChannelMessage } from "./utils/insert-channel-message.js";
export type {
  InsertChannelMessageParams,
  InsertChannelMessageResult,
} from "./utils/insert-channel-message.js";
export {
  ensureExternalChannel,
  ExternalChannelHeldError,
  EXTERNAL_CHANNEL_HELD_MESSAGE,
  outsideChannelRef,
  ownExternalChannel,
} from "./utils/ensure-external-channel.js";
export type { EnsureExternalChannelArgs } from "./utils/ensure-external-channel.js";
export {
  setChannelBranchPurpose,
  ChannelFirewallImmutableError,
} from "./utils/set-channel-branch-purpose.js";
export { enqueueChannelEgress } from "./utils/channel-egress.js";
export type {
  ChannelEgressKind,
  EnqueueChannelEgressInput,
} from "./utils/channel-egress.js";

// Schema coherence tripwire — pod-startup guard against schema drift
export {
  validateSchemaCoherence,
  checkSchemaCoherence,
  type SchemaCoherenceResult,
} from "./utils/schema-coherence.js";
export {
  encryptServiceKey,
  decryptServiceKey,
  resolveServiceKey,
  isEncryptedServiceKey,
} from "./utils/service-key-crypto.js";
export {
  resolveDefaultIntelligenceEndpoint,
  type IntelligenceEndpoint,
} from "./utils/default-intelligence-endpoint.js";
export { readPodEmbeddingModel } from "./utils/pod-embedding-model.js";
// Explicit export for ensureDefaultWhiteboard to ensure TypeScript picks it up
export {
  ensureDefaultWhiteboard,
  type CreateDefaultWhiteboardResult,
} from "./utils/create-default-whiteboard.js";

// The `library` role (Libraries design b6ad886c): seeded at boot.
export {
  ensureLibraryRoleProfile,
  libraryRoleFieldDefs,
  LIBRARY_ROLE_SLUG,
  LIBRARY_ROLE_FIELDS,
  LIBRARY_STORAGES,
  LIBRARY_DEFAULT_POD_ENGINE,
  LIBRARY_ITEM_RELATION,
  type LibraryStorage,
} from "./utils/ensure-library-role.js";

// Export ensureSystemProfiles utility
export {
  ensureSystemProfiles,
  ensureDevplaneProfiles,
  DEVPLANE_FEATURE_STATUS_KEYS,
  type DevplaneFeatureStatusKey,
  ensureTeamMemberRoleProfile,
  RETIRED_PROFILE_PROPERTIES,
  SYSTEM_PROFILE_PROPERTY_LINKS,
  neededSystemFields,
  SYSTEM_PROFILE_PRESENTATIONS,
  planRetirementUnlink,
  reportEnsureSystemProfilesResult,
  type EnsureSystemProfilesResult,
  type RetirementPlan,
  type SystemProfilesBootLogger,
} from "./utils/ensure-system-profiles.js";
export {
  NEEDED_SYSTEM_STATES,
  WRITTEN_SYSTEM_FIELDS_BY_CODE,
  neededSystemStateKeys,
  lostNeededStates,
} from "./utils/system-needs.js";
export {
  systemLifecycleKeyIn,
  systemLifecycleKeys,
} from "./utils/ensure-system-lifecycles.js";
export {
  APP_KIND,
  APP_MADE_BY,
  APP_READ_SCOPES,
  APP_TYPES,
  readAppReads,
  type AppMadeBy,
  type AppRead,
  type AppReadScope,
  type AppType,
} from "./utils/app-record.js";
export {
  MAIL_KIND,
  MAIL_SOURCE_KINDS,
  type MailProvenance,
  type MailSourceKind,
} from "./utils/mail-record.js";

// Machine-written property defs (read-only in every editor) + their pass
export {
  MACHINE_WRITTEN_PROPERTY_SLUGS,
  isMachineWrittenPropertySlug,
  ensureMachineWrittenPropertiesReadOnly,
  type MachineWrittenPropertySlug,
} from "./utils/machine-written-properties.js";
// The conversations that worked an entity (migration 0468, server-derived)
export {
  WORKED_IN_PROPERTY,
  WORKED_IN_ALL_PROPERTY,
  SERVER_DERIVED_PROPERTY_KEYS,
} from "./utils/worked-in.js";
// provenance / provider — the `source` split (decision 2026-09-14)
export { PROVENANCE_VALUES, type Provenance } from "./utils/provenance.js";
// A person's LinkedIn reach (CRM wave 2, S4a): the system person kind's values.
export {
  LINKEDIN_CONNECTION_VALUES,
  type LinkedinConnection,
} from "./utils/linkedin-reach-values.js";

// Export ensureDefaultCommands utility
export {
  ensureDefaultCommands,
  type EnsureDefaultCommandsResult,
} from "./utils/ensure-default-commands.js";

// The report automation ("Generate report") was RETIRED as a hardcoded flow.
// Its single source is now base.yaml (@synap-core/workspace-templates), applied
// by the base-template reconcile on `workspaces.get`. See git history of the deleted
// utils/ensure-report-automation.ts for the v1–v15 prompt rationale.

// Export ensureDefaultRelationDefs utility
export {
  ensureDefaultRelationDefs,
  type EnsureDefaultRelationDefsResult,
} from "./utils/ensure-default-relation-defs.js";

// Export seed property↔relation mappings utility
export {
  seedPropertyRelationMappings,
  type SeedMappingsResult,
} from "./utils/seed-property-relation-mappings.js";

// A template property's declared relation → its relation_def_id (both doors)
export {
  resolvePropertyRelationDefs,
  type PropertyRelationResolutionReport,
} from "./utils/resolve-property-relation-defs.js";

// Export default relation defs constants
export {
  DEFAULT_RELATION_DEFS,
  SYSTEM_RELATION_TYPES,
  type DefaultRelationDef,
} from "./utils/default-relation-defs.js";

// The ONE "did the last template apply finish?" predicate (health + reconcile).
export { templateApplyUnfinished } from "./utils/template-apply-state.js";
export {
  readTemplateState,
  writeTemplateState,
  mergeTemplateState,
  legacyMirror,
  templateStateSettings,
  isTemplateApplyUnfinished,
  isFailedInLayerTwo,
  upsertPack,
  removePack,
  withPack,
  firstInstallMark,
  isPackOff,
  LAYER_TWO_FAILED_STEP,
  TEMPLATE_STATE_MIRROR_KEYS,
  type TemplateState,
  type TemplateStatePatch,
  type TemplateApplyStateName,
  type TemplatePackEntry,
  type TemplatePackOff,
  type TemplatePackOffUnreadable,
  type TemplateStateColumns,
  type WriteTemplateStateOptions,
} from "./utils/template-state.js";

// A template's authored start page → the space's own view (name/slug → id),
// or the page it ships (documentSlug → id, from the space's template documents).
export { resolveWorkspacePrimarySurface } from "./utils/workspace-primary-surface.js";
export { templateDocumentsOfSpace } from "./utils/template-documents.js";
export {
  registerTemplateBodyWriter,
  writeTemplateDocumentBody,
  type TemplateBodyWrite,
} from "./utils/template-body-writer.js";

// A template's `meta.intent` → `settings.intent` (object-first homes).
export {
  projectTemplateIntent,
  readStoredIntent,
  type StoredSpaceIntent,
  workspaceIntentDefinitionSchema,
  type WorkspaceIntentDefinition,
} from "./utils/workspace-intent.js";

// Export createWorkspaceFromDefinition utility
export {
  createWorkspaceFromDefinition,
  preflightWorkspaceFromDefinition,
  unresolvedProfileReferences,
  type DependencyProfileDeclaration,
  type WorkspaceDefinitionInput,
  type CreateFromDefinitionOptions,
  type CreateFromDefinitionResult,
  type WorkspacePreflightReport,
  type PreflightComposeTarget,
  type ResumeState,
} from "./utils/create-workspace-from-definition.js";
export { findUserDefaultWorkspaceId } from "./utils/user-default-workspace.js";
export {
  ensureGeneralSpace,
  generalSpaceName,
  GENERAL_SPACE_NAMES,
  GENERAL_SPACE_TYPE,
  GENERAL_SPACE_VISIBILITY,
  podHasDomainSpace,
} from "./utils/ensure-general-space.js";
export {
  POD_CONTENT_LANGUAGE_SETTING,
  claimPodContentLanguage,
  contentLanguageIsSet,
  contentLanguageOf,
  readPodContentLanguage,
} from "./utils/pod-content-language.js";
export {
  seedRefAliasIndex,
  seedKindTitleKey,
  type SeedRefShape,
} from "./utils/seed-refs.js";
export {
  reconcileWorkspaceFromDefinition,
  homeTileKey,
  nextWorkspaceCapabilities,
  templateLinkKey,
  templateLinkWords,
  sidebarItemKey,
  type ReconcileOptions,
  type ReconcileReport,
  type HeldForAdmin,
  ownKind,
  type InstallLayerReport,
} from "./utils/reconcile-workspace-from-definition.js";
export { layerOneUnconvergedLines } from "./utils/lifecycle-convergence.js";
export {
  FORMER_NAMES_MAX,
  VIEW_LABEL_STAMP_KEY,
  VIEW_NAME_STAMP_KEY,
  TEMPLATE_ITEMS_MAX,
  decideTemplateName,
  pickTemplateItemRow,
  readFormerNames,
  sureFormerNames,
  templateNameKey,
  templateNamesOffered,
  playbookLabelStamp,
  viewLabelStamp,
  viewNameStamp,
  type TemplateNameChange,
} from "./utils/template-item-name.js";
export {
  isLabelsOnly,
  labelLayers,
  labelWords,
  readLabels,
  resolveLabel,
  resolveLabels,
  type LabelLayer,
  type ResolvedLabel,
} from "./utils/template-labels.js";
export {
  decideFieldLabel,
  definitionInLanguage,
  playbookInLanguage,
  readTemplateLabelsHere,
  type TemplateLabelsHere,
} from "./utils/template-definition-labels.js";
export {
  TemplateNameMovedError,
  applyTemplateNames,
  blocksWithTitle,
  layoutWithMenuLabel,
  readTemplateNames,
  recordTemplateLabels,
  rememberDeclinedItems,
  stampTemplateNames,
  type TemplateNames,
  type TemplateNamesSource,
} from "./utils/template-names.js";
export {
  HOME_OVERRIDE,
  SPACE_NAME_OVERRIDE,
  kindNameOverride,
  overriddenByPacks,
  overriddenKeys,
} from "./utils/template-overrides.js";
export {
  accessKey,
  addTemplateGiven,
  AUTOMATIONS_LISTED,
  AUTOMATIONS_TO_COME,
  answerTemplateItems,
  carryFormerNames,
  hasTemplateRecord,
  recordIsWhole,
  TEMPLATE_RECORD_KINDS,
  nextTemplateGiven,
  leftSays,
  recordTemplateGiven,
  saidNoTo,
  setTemplateGivenValue,
  removeTemplateGivenValue,
  START_HOME_KEY,
  KIND_PAGE_PREFIX,
  kindPageKey,
  saysPrint,
  undatedNos,
  templateItemChoiceId,
  templateItemKey,
  templateTextPrint,
  templateWaits,
  type TemplateGiven,
  type TemplateItemLeft,
  type TemplateItemsSeen,
} from "./utils/template-given.js";
export {
  readRequiredLinkMark,
  withRequiredLinkMark,
  type RequiredLinkMark,
} from "./utils/required-link-mark.js";
export {
  leaveOutDeletedTypes,
  restorableType,
  restoreDeletedType,
  leftOutItems,
  sayLeftOut,
  withoutAutomationsOn,
  type LeftOutItems,
  type LeftOutOfInstall,
} from "./utils/leave-out-deleted-types.js";
export {
  resolveProfileForApply,
  DELETED_BY_A_PERSON,
  readProfileRetirement,
  type ProfileApplyResolution,
  type ProfileRetirement,
} from "./utils/resolve-profile-for-apply.js";
export {
  markProfileRetired,
  addProfileSynonyms,
  synonymsWith,
  PROFILE_SYNONYMS_MAX,
  setProfilePresentation,
  PRESENTATION_FROM_CATALOG_KEY,
  withCatalogPresentationStamp,
  declaredProfilePresentation,
} from "./repositories/profile-repository.js";
export { normalizeProfileScope } from "./utils/normalize-profile-scope.js";
export {
  buildStoredConstraints,
  addEnumOptionRefusal,
  withAddedEnumOption,
  readStoredEnum,
  readStoredEnumOptions,
  normalizeEnumOptions,
  type StoredEnumOption,
  type TemplateEnumSource,
  type StoredEnumSource,
} from "./utils/property-enum.js";
export {
  LIFECYCLE_CATEGORIES,
  TERMINAL_LIFECYCLE_CATEGORIES,
  isLifecycleCategory,
  isStuckAfterDays,
  STUCK_AFTER_DAYS_MAX,
  parseLifecycleOptions,
  findLifecycleOption,
  reopensFinished,
  reopensSentence,
  canonicalLifecycleOptionKey,
  classifyLifecycleMove,
  type LifecycleCategory,
  type LifecycleOption,
  type LifecycleDeclaration,
  type EffectiveLifecycle,
} from "./utils/lifecycle-model.js";
export {
  declareLifecycle,
  withLifecycleOptions,
  LifecycleDeclarationError,
  type LifecycleAuthoring,
  type DeclareLifecycleResult,
} from "./services/lifecycle/declare-lifecycle.js";
export {
  resolveStatusMoveTarget,
  classifyStatusMove,
  applyStatusMove,
  LifecycleConflictError,
  type StatusMoveActor,
  type StatusMoveTarget,
  type StatusTransition,
  type ResolveTargetResult,
  type ApplyStatusMoveInput,
  type ApplyStatusMoveResult,
} from "./services/lifecycle/apply-status-move.js";
export {
  insertTransitionOutbox,
  claimTransitionOutbox,
  settleTransitionOutbox,
  listDueTransitions,
  listUndeliveredTransitionsOf,
  readTransitionOutboxBacklog,
  type ClaimedTransition,
} from "./services/lifecycle/transition-outbox.js";
export {
  EVENT_OUTBOX_MAX_ATTEMPTS,
  insertEventOutbox,
  foldEventOutboxSignal,
  releaseOwedEvent,
  claimOwedEvent,
  settleOwedEvent,
  listDueOwedEvents,
  listFreshOwedEvents,
  freshOwedRipensInMs,
  orderOwedEvents,
  listUndeliveredOwedOf,
  undeliveredOwedData,
  pruneOwedEvents,
  countParkedEvents,
  readEventOutboxBacklog,
  putBackParkedEvents,
  summarizeParkedEventTypes,
  owedEventLogged,
  type ParkedEventTypeSummary,
  type EventOutboxInsert,
  type OwedEventRow,
} from "./services/event-outbox.js";
export {
  recordScheduledJobRun,
  SCHEDULED_JOB_ERROR_MAX_CHARS,
  type ScheduledJobRunOutcome,
} from "./services/scheduled-job-runs.js";
export {
  recordInboundDelivery,
  claimInboundDelivery,
  settleInboundDelivery,
  listDueInboundDeliveries,
  pruneInboundDeliveries,
  readInboundDeliveryBacklog,
  putBackGivenUpInboundDeliveries,
  INBOUND_DELIVERY_MAX_ATTEMPTS,
  INBOUND_DELIVERY_SOURCES,
  type InboundDeliverySource,
  type RecordInboundDeliveryInput,
} from "./services/inbound-delivery-outbox.js";
export {
  OUTBOX_SWEEP_GRACE_SECONDS,
  type OutboxBacklog,
} from "./services/outbox/engine.js";
export {
  claimObservationKey,
  settleObservationKey,
  supersedeObservationKey,
  findObservationCopy,
  hasActingObservation,
  lockLegacyObservationKey,
  observationCopiesOfUser,
  recordObservationCopy,
  observationTrustRank,
  actingTrustWhere,
  isPodRecordedFact,
  isProducerGrant,
  podRecordedWhere,
  PRODUCER_KEY_STAMP,
  observationTrustClass,
  OBSERVATION_TRUSTS,
  OBSERVATION_KEY_LEASE_SECONDS,
  type ObservationClaimant,
  type ObservationKeyClaim,
  type ObservationKeyHolder,
  type ObservationPrincipal,
  type ObservationTrust,
} from "./services/observation-keys.js";
export {
  LifecycleDefChangeError,
  LIFECYCLE_DEF_PROTECTED,
  checkLifecycleDefUpdate,
  lifecycleProfilesOfDef,
  reprojectLifecycleProfiles,
  changeLifecycleOptions,
  planLifecycleOptionsChange,
  setLifecycleInitialStatus,
  assertNotLifecycleDef,
  type ChangeLifecycleOptionsInput,
  type ChangeLifecycleOptionsResult,
  type LifecycleOptionsPlan,
  type SetLifecycleInitialStatusResult,
} from "./services/lifecycle/lifecycle-def-guard.js";
export { declaredLifecycleProfilesStatement } from "./services/lifecycle/project-lifecycle-columns.js";
export {
  TEMPORAL_ROLES,
  isTemporalRole,
  type TemporalRole,
} from "./utils/temporal-role.js";
export {
  declareTemporalRole,
  type DeclareTemporalRoleResult,
} from "./services/temporal/declare-temporal-role.js";
// The property role (founder decision D1): every meaning a kind declares on a
// property, one store per meaning; the one declare door.
export {
  PROPERTY_ROLES,
  SEMANTIC_ROLES,
  SEMANTIC_ROLE_VALUE_TYPES,
  isPropertyRole,
  isSemanticRole,
  propertyRoleOf,
  type PropertyRole,
  type SemanticRole,
} from "./utils/property-role.js";
export {
  declarePropertyRole,
  type DeclarePropertyRoleResult,
} from "./services/properties/declare-property-role.js";
// Recurring items (time plan slice 11): the ONE next-item door.
export {
  createNextOccurrence,
  findNextOccurrence,
  countOpenInSeries,
  isLate,
  repeatKindFields,
  defaultRepeatNextDeps,
  registerNextItemFactDoor,
  type NextItemFact,
  type NextItemFactDoor,
  type CreateNextOccurrenceInput,
  type CreateNextOccurrenceResult,
  type RepeatNextDeps,
  type RepeatKindFields,
  type RepeatCreateInput,
  listLateRepeatCandidates,
  lateRepeatCandidatesSql,
  REPEAT_SWEEP_LOOKBACK_DAYS,
  REPEAT_SWEEP_BATCH,
} from "./services/repeat/index.js";
export {
  SessionStageConflictError,
  sessionStageIs,
  setSessionStatus,
  writeSessionPatch,
  type RosterReplaced,
  type SetSessionStatusInput,
  type SetSessionStatusResult,
} from "./services/lifecycle/session-status.js";
export {
  RUN_PAUSE_DEFAULT_HOLD,
  claimRun,
  claimRunAsAgent,
  claimedHolderSql,
  insertPlaybookRun,
  runBirthStatus,
  RUN_HOLDER_CLAIMED_SQL,
  runHolder,
  starterHolder,
  setRunStatus,
  type InsertPlaybookRunInput,
  type RunColumnsPatch,
  type SetRunStatusInput,
  type SetRunStatusResult,
} from "./services/lifecycle/run-status.js";
export {
  PAUSED_WITH_PLAYBOOK,
  setAutomationStatus,
  type AutomationColumnsPatch,
  type SetAutomationStatusInput,
} from "./services/lifecycle/automation-status.js";
export {
  REACTION_LOG_SUBJECT_TYPE,
  REACTION_OUTCOMES,
  listReactionOutcomes,
  reactionLogEventType,
  recordReactionOutcomes,
  withoutLoggedSkips,
  reactionsLeftBy,
  type ReactionLogEntry,
  type ReactionLogRow,
  type ReactionOutcome,
} from "./services/lifecycle/reaction-log.js";
export {
  registerProposalFactDoor,
  type ProposalCreatedFact,
  type ProposalFactDoor,
} from "./utils/proposal-fact-door.js";
export {
  bindPendingProposalSession,
  readPendingSessionBind,
  registerProposalSessionBinder,
  type ProposalBindCause,
  type ProposalSessionBinder,
} from "./utils/proposal-session-binder.js";
// THE one write door of `waits` (Waits plan W1, tripwire `wait-one-door`).
export {
  cancelWait,
  claimWait,
  createWait,
  createWaitProblem,
  deferWait,
  releaseWaitClaim,
  fireWait,
  lapseWait,
  registerWaitFactDoor,
  registerWaitScheduler,
  settleWait,
  supersedeWait,
  waitRecordOf,
  type CreateWaitInput,
  type ClaimWaitResult,
  type CreateWaitResult,
  type SettleWaitInput,
  type SettleWaitResult,
  type WaitFact,
  type WaitFactDoor,
  type WaitFactTx,
  type WaitScheduler,
  type WaitsExecutor,
} from "./services/waits/waits-service.js";
// A hold's condition is a Wait (Waits plan W2): bound by every pause door
// (in-package); what @synap/jobs' evaluator and backfill read.
export {
  HOLD_RESUME_SAFETY_LAPSE_DAYS,
  HOLD_WAIT_ORIGIN,
  HOLD_WAKE_WAIT_ORIGIN,
  backfillHoldWaits,
  currentHoldOf,
  holdStillWaits,
  holdsWithoutWaits,
  waitingResumeWaitsOf,
  isCheckGateHold,
  lockHeldSubject,
  type HoldsWithoutWaits,
} from "./services/waits/hold-waits.js";
// A step's child run settles on a Wait (Waits plan W5a).
export {
  STAGE_CHILD_WAIT_ORIGIN,
  backfillStageChildWaits,
  bindStageChildWait,
  stageChildWaitInput,
  type StageChildWaitBackfillCounts,
  type StageChildWaitSubject,
} from "./services/waits/stage-child-waits.js";
// A cron automation's slot is a Wait: armed by the doors that move
// its schedule, fired by @synap/jobs' `run_flow` effect.
export {
  SCHEDULE_WAIT_ORIGIN,
  armScheduleWait,
  sameScheduleSlot,
  scheduleWaitInput,
  scheduleWaitSlotOf,
  syncScheduleWaits,
  waitingScheduleWaits,
  type ScheduleWaitSlot,
  type WaitingScheduleWait,
} from "./services/waits/schedule-waits.js";
// An event's end is a Wait while a session is bound to it; api moves the session.
export { armEventEndWait } from "./services/waits/event-end-waits.js";
// A question's `resolvesWhen` is a Wait (plan b4e8769a A7): bound by every
// slot door through `oweSlotTransitions` (in-package, `bindAskWaits`); only
// what @synap/jobs' evaluator reads is exported.
export {
  ASK_WAIT_ORIGIN,
  askWaitSlotIn,
  askWaitStanding,
  endAskWait,
  isLapseOnlyAskWait,
  readAskWaitSession,
  type AskWaitSlot,
} from "./services/waits/ask-waits.js";
export {
  oweSlotTransitions,
  slotTransitionsOf,
  gradesComeDueOf,
  stampOwedSinceOnDue,
  type SlotForTransition,
  type SlotSessionPlace,
} from "./services/lifecycle/slot-transition.js";
export {
  buildWorkUnitTransition,
  transitionBaseOf,
  workUnitActorOf,
  type TransitionBaseInput,
  type WorkUnitActor,
} from "./services/lifecycle/work-unit-transition.js";
export {
  HoldRefusedError,
  assertHoldWaitRefOwned,
  listHolds,
  listSubjectMoves,
  personSetSince,
  type CurrentHold,
  type HoldFilter,
  type HoldSubjectRef,
  type SubjectMove,
} from "./services/lifecycle/holds.js";
export {
  claimStatusSignals,
  releaseStatusSignal,
  type StatusSignalEpisode,
} from "./services/lifecycle/status-signals.js";
export {
  listOpenWaitEpisodeSubjects,
  readWaitEpisodes,
  syncWaitEpisodes,
  type WaitEpisodeSeen,
  type WaitEpisodeSubject,
} from "./services/lifecycle/wait-episodes.js";
export {
  LifecycleWriteOutsideDoorError,
  assertNoLifecycleMove,
  bornLifecycleFor,
  columnsForValue,
  lifecycleColumnsFor,
  type LifecycleColumns,
} from "./services/lifecycle/lifecycle-columns.js";
// When we last spoke to someone (0359): the one forward-only door + the rule
// of what counts, shared by the reactor, the sweep and the recompute.
export {
  LAST_INTERACTION_PROPERTY,
  noteInteraction,
  type NoteInteractionInput,
  type NoteInteractionResult,
} from "./services/interactions/note-interaction.js";
export {
  INTERACTION_RELATION_TYPES,
  OUTREACH_INTERACTION_MOVES,
  OUTREACH_TOUCH_KIND,
} from "./services/interactions/interaction-kinds.js";
export {
  collectInteractionEvidence,
  noteInteractionsFrom,
  rebuildLastInteraction,
  type EvidenceScope,
  type InteractionEvidence,
  type RebuildLastInteractionResult,
} from "./services/interactions/interaction-evidence.js";
export {
  resolvePropertyLabel,
  resolvePropertyOptions,
  type StoredPropertyPresentation,
} from "./utils/property-presentation.js";

// Export workspace definitions (built-in presets for createWorkspaceFromDefinition)
export { DEVOPS_DEFINITION } from "./definitions/devops-definition.js";

// Export document types for type safety
export type { DocumentType, DocumentMetadata } from "./types/document-types.js";
export {
  isDocumentType,
  normalizeDocumentType,
} from "./types/document-types.js";

// Database client
export * from "./client.js";
export type { EventHook } from "./repositories/event-repository.js";

// Export projectors (event handlers for materialized views)
export * from "./projectors/index.js";

// Export new multi-level permission system
export * from "./utils/permissions.js";
export * from "./utils/automation-owner-access.js";
export * from "./utils/automation-principal.js";
export * from "./utils/automation-playbook-pin.js";
export * from "./utils/insert-automation.js";
export * from "./utils/playbook-run-starters.js";
export * from "./utils/owner-person.js";
export * from "./utils/outside-conversations.js";
export * from "./utils/personal-proposal-targets.js";
export * from "./utils/space-owner.js";
export * from "./utils/person-time-zone.js";
export * from "./utils/usable-in-space.js";
export {
  subjectKeptPrivate,
  subjectReachInSpace,
  subjectsFromElsewhereWhere,
  type SubjectReach,
} from "./utils/subject-reach.js";
export * from "./utils/preferences.js";

// Export sync materializer (shared between API receive + pull worker)
export {
  materializeBatch,
  materializeEvent,
  storeReceivedEvents,
  syncEventSchema,
  syncReceiveInputSchema,
  type SyncEvent,
  type MaterializeOptions,
} from "./utils/sync-materializer.js";

export {
  replicaStorageKey,
  replicaStoragePrefix,
  peerMayWriteWorkspace,
  planReceivedFile,
  screenForPeer,
  type ReceivedFilePlan,
  type PeerScopeRefusal,
} from "./utils/sync-replica-scope.js";
export {
  readRowSpaces,
  screenSyncEventsForPeer,
  screenSupplementaryRowsForPeer,
  isRowId,
  SYNC_ROW_KINDS,
  type SyncRowKind,
  type RowSpaces,
} from "./utils/sync-row-spaces.js";
export {
  receivedReleaseColumns,
  releaseFieldsForSync,
  markReceivedRelease,
  releaseNumberTakenHere,
  type SyncReleaseFields,
  type ReceivedReleaseColumns,
  type MarkReceivedReleaseOutcome,
} from "./utils/sync-document-release.js";

export {
  advanceOutboundSyncCursorAfterPushSuccess,
  type AdvanceOutboundSyncCursorParams,
} from "./utils/sync-outbound-cursor.js";

// Re-export commonly used drizzle-orm functions
export {
  // Query builders
  eq,
  and,
  or,
  not,
  sql as sqlTemplate, // Drizzle sql template tag
  // Comparison operators
  isNull,
  isNotNull,
  gt,
  gte,
  lt,
  lte,
  ne,
  // Subquery operators
  exists,
  // Array operators
  inArray,
  notInArray,
  arrayContains,
  // String operators
  like,
  notLike,
  ilike,
  notIlike,
  // Aggregation
  count,
  sum,
  avg,
  min,
  max,
  // Sorting
  asc,
  desc,
  // pgvector distance functions
  cosineDistance,
  l2Distance,
  innerProduct,
  // Types
  type SQL,
  type Column,
  getTableColumns,
} from "drizzle-orm";

export {
  appendSessionStageHistory,
  readSessionStageHistory,
  sessionStageHistoryEntry,
  type SessionStageMove,
} from "./utils/session-stage-history.js";
// Also export sql from drizzle-orm as drizzleSql for clarity (for SQL template literals)
export { sql as drizzleSql } from "drizzle-orm";

// Also export as sqlDrizzle for even more clarity
export { sql as sqlDrizzle } from "drizzle-orm";

// Export postgres type for repositories that need raw SQL
export { type Sql } from "postgres";

// Conversion engine (Kind + Facets — generic profile disposition ops)
export * from "./conversions/index.js";
