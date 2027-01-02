/**
 * pg-boss Workers Registry
 *
 * Registers all queue handlers with pg-boss.
 * Call registerAllWorkers() after boss.start().
 *
 * pg-boss v10: work() handlers receive Job<T>[] (batch array).
 * We destructure to get a single job since we process one at a time.
 */

import type PgBoss from "pg-boss";
import { getBoss } from "@synap/events";
import { createLogger } from "@synap-core/core";
import { collectionService } from "@synap/search";
import { closeFilesInSearch } from "./closed-files-in-search.js";
import {
  handleSearchIndex,
  handleBulkIndex,
  handleFullReindex,
  enqueueSearchReindexIfBehind,
  seedSearchMissTracking,
} from "./search-worker.js";
import { handleWorkspaceInit } from "./workspace-init.js";
import { deleteQueueWithJobs } from "./delete-queue-with-jobs.js";
import {
  handleDocumentSnapshot,
  handleDocumentRestore,
  handleDocumentAutoSave,
  handleWhiteboardSnapshot,
  handleWhiteboardRestore,
  handleWhiteboardAutoSave,
} from "./snapshot-worker.js";
import { handleEntityEmbedding } from "./entity-embedding.js";
import {
  DOCUMENT_PASSAGES_QUEUE,
  DOCUMENT_PASSAGES_SWEEP_QUEUE,
  handleDocumentPassages,
  handleDocumentPassagesSweep,
} from "./document-passages.js";
import { PAGE_PREVIEW_QUEUE, handlePagePreview } from "./page-preview.js";
import { handleWebhookDelivery } from "./webhook-worker.js";
import { handleAiAnalysis } from "./ai-workers.js";
import { handleMaterialize } from "./materializer.js";
import {
  handleA2AIResponseTrigger,
  A2AI_TRIGGER_QUEUE,
} from "./a2ai-response-trigger.js";
import { handleIntelligenceHealthCheck } from "./intelligence-health-check.js";
import {
  handleApiKeyRotationCheck,
  API_KEY_ROTATION_CHECK_QUEUE,
} from "./api-key-rotation-check.js";
import { handleAutomationTriggerMatch } from "./automation-trigger-matcher.js";
import { handleAutomationExecute } from "./automation-executor.js";
import {
  handleAutomationRunReaper,
  AUTOMATION_RUN_REAPER_QUEUE,
} from "./automation-run-reaper.js";
import {
  handleFocusSessionReaper,
  FOCUS_SESSION_REAPER_QUEUE,
} from "./focus-session-reaper.js";
import { handleSessionTitler, SESSION_TITLER_QUEUE } from "./session-titler.js";
import {
  handleSessionRecall,
  handleSessionRecallSweep,
  SESSION_RECALL_QUEUE,
  SESSION_RECALL_SWEEP_QUEUE,
} from "./session-recall-worker.js";
import {
  ENDED_RUN_GRADE_QUEUE,
  handleEndedRunGrade,
} from "./ended-run-grade-worker.js";
import { GOAL_COUNT_QUEUE, handleGoalCount } from "./goal-count-worker.js";
import {
  CP_INVITE_LIFECYCLE_RETRY_QUEUE,
  handleCpInviteLifecycleRetry,
} from "./cp-invite-lifecycle-retry.js";
import {
  handlePlaybookRunReaper,
  PLAYBOOK_RUN_REAPER_QUEUE,
} from "./playbook-run-reaper.js";
import {
  handleChatTurnReaper,
  CHAT_TURN_REAPER_QUEUE,
} from "./chat-turn-reaper.js";
import {
  handleLifecycleTransitionSweeper,
  LIFECYCLE_TRANSITION_SWEEPER_QUEUE,
} from "./lifecycle-transition-sweeper.js";
import {
  handleInboundDeliverySweeper,
  INBOUND_DELIVERY_SWEEPER_QUEUE,
} from "./inbound-delivery-sweeper.js";
import {
  handleHoldResume,
  HOLD_RESUME_QUEUE,
  type HoldResumeJobData,
} from "./hold-resume.js";
import { handleWaits, WAITS_QUEUE, type WaitsJobData } from "./waits.js";
import {
  workReactionsJob,
  REACTIONS_QUEUE,
  REACTIONS_RETRY,
  type ReactionsJobData,
} from "./reactions.js";
import { handleRelationBackfill } from "./relation-backfill.js";
import {
  handleNotificationCleanup,
  NOTIFICATION_CLEANUP_QUEUE,
} from "./notification-cleanup.js";
import {
  FEDERATION_RECEIPT_CLEANUP_QUEUE,
  handleFederationReceiptCleanup,
} from "./federation-receipt-cleanup.js";
import {
  API_USAGE_RETENTION_QUEUE,
  handleApiUsageRetention,
} from "./api-usage-retention.js";
import {
  FRAME_READ_LOG_RETENTION_QUEUE,
  handleFrameReadLogRetention,
} from "./frame-read-log-retention.js";
import {
  PERF_RETENTION_QUEUE,
  PERF_SNAPSHOT_QUEUE,
  handlePerfRetention,
  handlePerfSnapshot,
} from "./perf-snapshot.js";
import {
  WRITE_RECEIPTS_RETENTION_QUEUE,
  handleWriteReceiptsRetention,
} from "./write-receipts-retention.js";
import {
  PUSH_DEVICE_SWEEP_QUEUE,
  PUSH_RECEIPTS_QUEUE,
  handlePushDeviceSweep,
  handlePushReceipts,
} from "./push-devices.js";
import { handleFeedScheduler } from "./feed-scheduler.js";
import {
  handleFeedSourceExecute,
  FEED_SOURCE_EXECUTE_QUEUE,
  FEED_SOURCE_ITEMS_QUEUE,
} from "./feed-source-executor.js";
import {
  handleLinkedInBulkImport,
  LINKEDIN_BULK_IMPORT_QUEUE,
} from "./linkedin-bulk-import.js";
import {
  handleImportCorpus,
  IMPORT_CORPUS_QUEUE,
  IMPORT_CORPUS_EXPIRE_SECONDS,
} from "./import-corpus-worker.js";
import {
  handleImportUnits,
  IMPORT_UNITS_QUEUE,
  IMPORT_UNITS_EXPIRE_SECONDS,
} from "./import-units-worker.js";
import {
  handleProposalApprove,
  PROPOSAL_APPROVE_EXPIRE_SECONDS,
  PROPOSAL_APPROVE_QUEUE,
} from "./proposal-approve-worker.js";
import {
  ASK_LATER_RETURN_QUEUE,
  handleAskLaterReturn,
} from "./ask-later-return-worker.js";
import {
  handleLibraryLightRead,
  handleLibraryLightReadSweep,
  LIBRARY_LIGHT_READ_QUEUE,
  LIBRARY_LIGHT_READ_SWEEP_QUEUE,
  libraryLightReadConcurrency,
} from "./library-light-read-worker.js";
import {
  handleLibraryKeepAlive,
  LIBRARY_KEEP_ALIVE_QUEUE,
} from "./library-keep-alive-worker.js";
import {
  handleDocumentPurge,
  DOCUMENT_PURGE_QUEUE,
} from "./document-purge-worker.js";
import {
  handleMorningBrief,
  MORNING_BRIEF_QUEUE,
} from "./morning-brief-worker.js";
import { handlePodHealth, POD_HEALTH_QUEUE } from "./pod-health-worker.js";
import {
  handleHealthMetrics,
  HEALTH_METRICS_QUEUE,
} from "./health-metrics-worker.js";
import {
  handlePresenceChallengeSweep,
  PRESENCE_CHALLENGE_SWEEP_QUEUE,
} from "./presence-challenge-sweep.js";
import { handleSyncPush, SYNC_PUSH_QUEUE } from "./sync-push.js";
import { handleSyncPull, SYNC_PULL_QUEUE } from "./sync-pull.js";
import {
  handleSyncPushFiles,
  SYNC_PUSH_FILES_QUEUE,
} from "./sync-push-files.js";
import {
  handleSyncPushSupplementary,
  SYNC_PUSH_SUPPLEMENTARY_QUEUE,
} from "./sync-push-supplementary.js";
import {
  handleCrmDailyDigest,
  CRM_DAILY_DIGEST_QUEUE,
} from "./crm-daily-digest.js";
import { handleMailFeedCron, MAIL_FEED_CRON_QUEUE } from "./mail-feed-cron.js";
import {
  handleCalBackfillCron,
  CAL_BACKFILL_CRON_QUEUE,
} from "./cal-backfill-cron.js";
import {
  handleDegradedCaptureSweep,
  DEGRADED_CAPTURE_SWEEP_QUEUE,
} from "./degraded-capture-sweep.js";
import {
  handleFirefliesIngest,
  handleFirefliesBackfillCron,
  FIREFLIES_INGEST_QUEUE,
  FIREFLIES_BACKFILL_CRON_QUEUE,
} from "./fireflies-worker.js";
import {
  handleInboundAttachmentIngest,
  INBOUND_ATTACHMENT_QUEUE,
} from "./inbound-attachment-worker.js";
import {
  handleMessagingHistoryImport,
  handleMessagingWebhookEnsure,
  handleLinkedinReachSweep,
  MESSAGING_HISTORY_IMPORT_QUEUE,
  MESSAGING_WEBHOOK_ENSURE_QUEUE,
  LINKEDIN_REACH_SWEEP_QUEUE,
} from "./messaging-sync.js";
import {
  handleEntityMediaCopy,
  ENTITY_MEDIA_COPY_QUEUE,
} from "./entity-media-copy-worker.js";
import {
  handleEventSyncCron,
  EVENT_SYNC_CRON_QUEUE,
} from "./event-sync-cron.js";
import {
  handleStaleProposalCron,
  STALE_PROPOSAL_CRON_QUEUE,
} from "./stale-proposal-cron.js";
import {
  handleStatusWatcherCron,
  STATUS_WATCHER_QUEUE,
} from "./status-watcher-cron.js";
import {
  handleExternalAgentPoll,
  EXTERNAL_AGENT_POLL_QUEUE,
} from "./external-agent-poll.js";
import {
  handleComputeLeaseSweep,
  COMPUTE_LEASE_SWEEPER_QUEUE,
} from "./compute-lease-sweeper.js";
import {
  handleScriptOnceSweep,
  SCRIPT_ONCE_SWEEPER_QUEUE,
} from "./script-once-sweeper.js";
import { handleSessionRecap, SESSION_RECAP_QUEUE } from "./session-recap.js";
import {
  handleTellOtherRooms,
  TELL_OTHER_ROOMS_QUEUE,
} from "./tell-other-rooms.js";
import {
  handleNeedsYouProjection,
  NEEDS_YOU_PROJECTION_QUEUE,
} from "./needs-you-projection.js";
import {
  handleInteractionSweep,
  INTERACTION_SWEEP_QUEUE,
} from "./interaction-note.js";
import {
  CONNECTION_SYNC_RUN_EXPIRE_SECONDS,
  CONNECTION_SYNC_RUN_QUEUE,
  handleConnectionSyncRun,
} from "./connection-sync-run.js";
import { handleEntityExtract } from "./entity-extract-worker.js";
import {
  handleProactiveScan,
  PROACTIVE_SCAN_QUEUE,
} from "./proactive-intelligence.js";
import {
  handleProposalReviewedNotify,
  PROPOSAL_REVIEWED_NOTIFY_QUEUE,
} from "./proposal-reviewed-notifier.js";
import { handleMemoryDecay, MEMORY_DECAY_QUEUE } from "./memory-decay.js";
import {
  handleCapabilityTemplateSync,
  CAPABILITY_TEMPLATE_SYNC_QUEUE,
} from "./capability-template-sync.js";
import {
  handleCpCatalogSync,
  CP_CATALOG_SYNC_QUEUE,
} from "./cp-catalog-sync.js";
import {
  handleToolDemandForward,
  TOOL_DEMAND_FORWARD_QUEUE,
} from "./tool-demand-forward.js";
import {
  handleCpProjectSync,
  CP_PROJECT_SYNC_QUEUE,
} from "./cp-project-sync.js";
import {
  handleCpEntitlementSync,
  CP_ENTITLEMENT_SYNC_QUEUE,
  type CpEntitlementSyncJobData,
} from "./cp-entitlement-sync.js";
import {
  handleOnboardingMilestones,
  ONBOARDING_MILESTONES_QUEUE,
} from "./onboarding-milestones.js";
import {
  ensureSystemProfiles,
  reportEnsureSystemProfilesResult,
  ensureDefaultRelationDefs,
  registerCpProjectSyncTrigger,
} from "@synap/database";
import {
  handlePageRankCentrality,
  PAGERANK_CENTRALITY_QUEUE,
} from "./pagerank-centrality.js";
import {
  handlePodHygieneNearDupScan,
  POD_HYGIENE_NEAR_DUP_QUEUE,
} from "./pod-hygiene-near-dup.js";
export {
  isSentinelTitle,
  findPropertyKeyAliasHits,
  classifyIdentityHygieneEntity,
  IDENTITY_SCAN_KINDS,
  PROPERTY_KEY_ALIASES,
} from "./hygiene-identity-patterns.js";
import {
  handleGovernanceTightenScan,
  GOVERNANCE_TIGHTEN_SCAN_QUEUE,
} from "./governance-tighten-cron.js";
import {
  handlePromptQualityScan,
  PROMPT_QUALITY_SCAN_QUEUE,
} from "./prompt-quality-cron.js";
import {
  BLOCKED_SLOT_RECURRENCE_QUEUE,
  handleBlockedSlotRecurrenceScan,
} from "./blocked-slot-recurrence-scanner.js";
import {
  REPEAT_NEXT_QUEUE,
  REPEAT_PAST_DUE_SCAN_QUEUE,
  handleRepeatNext,
  handleRepeatPastDueScan,
} from "./repeat-next.js";
import {
  STRUCTURE_GUIDELINE_SCAN_QUEUE,
  handleStructureGuidelineScan,
} from "./structure-guideline-scanner.js";
import {
  PLAYBOOK_LESSONS_QUEUE,
  handlePlaybookLessonsScan,
} from "./playbook-lessons-scanner.js";
import {
  handleLibrarianArchiver,
  LIBRARIAN_ARCHIVER_QUEUE,
} from "./librarian-archiver.js";
import {
  handleCleanupPackCron,
  POD_HYGIENE_CLEANUP_PACK_QUEUE,
} from "./pod-hygiene-cleanup-pack-cron.js";
import {
  handleContextCardRefresh,
  CONTEXT_CARD_REFRESH_QUEUE,
} from "./context-card-refresh.js";

import {
  PREVIOUS_RELEASE_QUEUES,
  workPreviousReleaseQueues,
} from "./previous-release.js";
import { applyWorkPolicy, startArrivalWakeups } from "./work-policy.js";

const logger = createLogger({ module: "workers" });

/**
 * All queue names used by the system.
 * pg-boss v10 requires queues to be created before work() or schedule().
 */
const ALL_QUEUES = [
  "intelligence-health-check",
  "search-index",
  "search-bulk-index",
  "workspace-init",
  "document-snapshot",
  "document-restore",
  "doc-autosave",
  "whiteboard-snapshot",
  "whiteboard-restore",
  "whiteboard-autosave",
  "entity-embedding",
  // Recall passages of a document body (on-demand per document + the 15-min
  // revision sweep floor; document-passages.ts).
  PAGE_PREVIEW_QUEUE,
  DOCUMENT_PASSAGES_QUEUE,
  DOCUMENT_PASSAGES_SWEEP_QUEUE,
  "webhook-delivery",
  "ai-analysis",
  "materialize",
  "side-effects",
  "search-reindex",
  A2AI_TRIGGER_QUEUE,
  // The daily blocked-slot recurrence scanner. Files PENDING
  // governance.work_guideline proposals only. A queue that is worked and
  // scheduled but never createQueue()'d fails pg-boss v10's FK on EVERY boot,
  // and `scheduleSafe` swallows it, so the worker silently never runs — that
  // has happened twice here (cal-backfill 2026-07-12, and the since-retired
  // widen-lane scanner). `queues-are-created.tripwire.test.ts` derives THIS list from
  // source and cross-checks it against every worked and scheduled queue.
  BLOCKED_SLOT_RECURRENCE_QUEUE,
  // Recurring items (time plan slice 11): one item's next item (drained
  // only: its producer is now the built-in rule's `create_next_occurrence`
  // effect) and the hourly past-due sweep.
  REPEAT_NEXT_QUEUE,
  REPEAT_PAST_DUE_SCAN_QUEUE,
  // The daily structure-guideline scanner. Files PENDING
  // governance.structure_guideline proposals only (same created-queue class as
  // the scanner above — pinned by queues-are-created.tripwire.test.ts).
  STRUCTURE_GUIDELINE_SCAN_QUEUE,
  // The WEEKLY playbook lessons scanner. Files PENDING playbook/update
  // proposals that replace stages[].lessons (same created-queue class as the
  // scanners above — pinned by queues-are-created.tripwire.test.ts).
  PLAYBOOK_LESSONS_QUEUE,
  // The daily tighten recommender scan and the prompt-version quality scan —
  // both run api-side logic through IoC slots (same created-queue class).
  GOVERNANCE_TIGHTEN_SCAN_QUEUE,
  PROMPT_QUALITY_SCAN_QUEUE,
  "automation-trigger-match",
  "automation-execute",
  AUTOMATION_RUN_REAPER_QUEUE,
  LIFECYCLE_TRANSITION_SWEEPER_QUEUE,
  INBOUND_DELIVERY_SWEEPER_QUEUE,
  HOLD_RESUME_QUEUE,
  WAITS_QUEUE,
  REACTIONS_QUEUE,
  FOCUS_SESSION_REAPER_QUEUE,
  SESSION_TITLER_QUEUE,
  // Session recall: on-demand per session + the 2-min sweep floor that
  // reaches every start door by derivation (session-recall-worker.ts).
  SESSION_RECALL_QUEUE,
  SESSION_RECALL_SWEEP_QUEUE,
  // An ended playbook run's criteria, graded once (ended-run-grade-worker.ts).
  ENDED_RUN_GRADE_QUEUE,
  // A goal's checks, counted again after an approval (goal-count-worker.ts).
  GOAL_COUNT_QUEUE,
  // The CP's "invite accepted / new owner" notice, tried again after a failed first try.
  CP_INVITE_LIFECYCLE_RETRY_QUEUE,
  PLAYBOOK_RUN_REAPER_QUEUE,
  CHAT_TURN_REAPER_QUEUE,
  "relation-backfill",
  NOTIFICATION_CLEANUP_QUEUE,
  FEDERATION_RECEIPT_CLEANUP_QUEUE,
  // API usage telemetry: 30-day retention of api_usage_buckets (0364).
  API_USAGE_RETENTION_QUEUE,
  // Frame read log: 30-day retention of frame_read_log (0456).
  FRAME_READ_LOG_RETENTION_QUEUE,
  // Perf report (0570): the 10-minute statement snapshot + 30-day retention.
  PERF_SNAPSHOT_QUEUE,
  PERF_RETENTION_QUEUE,
  // Write receipts: 24-hour retention of write_receipts (0531).
  WRITE_RECEIPTS_RETENTION_QUEUE,
  // Phone push hygiene: Expo receipts per send + the daily unused-phone sweep.
  PUSH_RECEIPTS_QUEUE,
  // An owed ask back from the person's Later (one job per Later, handler slot, IoC).
  ASK_LATER_RETURN_QUEUE,
  PUSH_DEVICE_SWEEP_QUEUE,
  "feed-scheduler",
  FEED_SOURCE_EXECUTE_QUEUE,
  FEED_SOURCE_ITEMS_QUEUE,
  LINKEDIN_BULK_IMPORT_QUEUE,
  IMPORT_CORPUS_QUEUE,
  // A store-first bulk import (one job per manifest; handler slot, IoC).
  IMPORT_UNITS_QUEUE,
  // A large approved proposal, applied in the background (handler slot, IoC).
  PROPOSAL_APPROVE_QUEUE,
  // The Library light read (one item) + its hourly re-enqueue sweep.
  LIBRARY_LIGHT_READ_QUEUE,
  LIBRARY_LIGHT_READ_SWEEP_QUEUE,
  // Library keep-alive (daily: quiet archive, weekly build suggestion, resurfacing).
  LIBRARY_KEEP_ALIVE_QUEUE,
  // Deleted documents, removed for good after 30 days (daily; handler slot, IoC).
  DOCUMENT_PURGE_QUEUE,
  // The morning brief (every 15 min; handler slot, IoC).
  MORNING_BRIEF_QUEUE,
  // The pod health check (every 2 min; handler slot, IoC).
  POD_HEALTH_QUEUE,
  // The pod health metrics tick (every 15 min; handler slot, IoC).
  HEALTH_METRICS_QUEUE,
  // Proof of presence: the hourly sweep of expired challenges.
  PRESENCE_CHALLENGE_SWEEP_QUEUE,
  SYNC_PUSH_QUEUE,
  SYNC_PULL_QUEUE,
  SYNC_PUSH_FILES_QUEUE,
  SYNC_PUSH_SUPPLEMENTARY_QUEUE,
  CRM_DAILY_DIGEST_QUEUE,
  MAIL_FEED_CRON_QUEUE,
  EVENT_SYNC_CRON_QUEUE,
  STALE_PROPOSAL_CRON_QUEUE,
  STATUS_WATCHER_QUEUE,
  EXTERNAL_AGENT_POLL_QUEUE,
  // Compute leases: release each machine at its time to live (every 5 min).
  COMPUTE_LEASE_SWEEPER_QUEUE,
  // Script keys: end scripts out of time and erase their keys (every minute).
  SCRIPT_ONCE_SWEEPER_QUEUE,
  SESSION_RECAP_QUEUE,
  // A change told in the other rooms that name the thing (runner slot, IoC).
  TELL_OTHER_ROOMS_QUEUE,
  // Needs-you projection (on-demand, by its reactor; runner slot, IoC).
  NEEDS_YOU_PROJECTION_QUEUE,
  // When we last spoke to someone: the daily sweep.
  INTERACTION_SWEEP_QUEUE,
  CONNECTION_SYNC_RUN_QUEUE,
  PROACTIVE_SCAN_QUEUE,
  PROPOSAL_REVIEWED_NOTIFY_QUEUE,
  MEMORY_DECAY_QUEUE,
  CAPABILITY_TEMPLATE_SYNC_QUEUE,
  CP_CATALOG_SYNC_QUEUE,
  CP_PROJECT_SYNC_QUEUE,
  CP_ENTITLEMENT_SYNC_QUEUE,
  ONBOARDING_MILESTONES_QUEUE,
  TOOL_DEMAND_FORWARD_QUEUE,
  // Was MISSING while its worker+schedule existed — pg-boss v10 schedule() FK
  // violated → registerCronSchedules aborted → every cron after cal-backfill
  // in cron.ts silently never scheduled (found live 2026-07-12).
  CAL_BACKFILL_CRON_QUEUE,
  // Captures saved without AI, structured once it answers (every 30min).
  DEGRADED_CAPTURE_SWEEP_QUEUE,
  FIREFLIES_INGEST_QUEUE,
  FIREFLIES_BACKFILL_CRON_QUEUE,
  INBOUND_ATTACHMENT_QUEUE,
  // A person's channel stays complete: the silent history import (on demand)
  // and the hourly webhook self-registration (messaging-sync.ts).
  MESSAGING_HISTORY_IMPORT_QUEUE,
  MESSAGING_WEBHOOK_ENSURE_QUEUE,
  // A person's LinkedIn reach (daily): sent requests → pending, 21 days → ignored.
  LINKEDIN_REACH_SWEEP_QUEUE,
  // Entity media copy (on-demand, D2): enqueued by the api-side reactor on an
  // entity create/update; copies its external images into the pod.
  ENTITY_MEDIA_COPY_QUEUE,
  API_KEY_ROTATION_CHECK_QUEUE,
  PAGERANK_CENTRALITY_QUEUE,
  POD_HYGIENE_NEAR_DUP_QUEUE,
  LIBRARIAN_ARCHIVER_QUEUE,
  POD_HYGIENE_CLEANUP_PACK_QUEUE,
  CONTEXT_CARD_REFRESH_QUEUE,
  // Kept one release for the jobs an older version left (previous-release.ts).
  ...Object.keys(PREVIOUS_RELEASE_QUEUES.drains),
];

/**
 * Queues whose worker has been DELETED from the code. pg-boss doesn't prune
 * these on its own, so we explicitly unschedule + delete them on boot (see the
 * retirement loop in `registerAllWorkers`). Keep the name here even long after
 * removal — it stays a cheap idempotent no-op once the queue is gone.
 *
 * Deleting a queue deletes its waiting jobs: one an event feeds goes first
 * through `PREVIOUS_RELEASE_QUEUES` (previous-release.ts), for one release. A
 * poller's queue loses nothing and comes here at once.
 */
const RETIRED_QUEUES: string[] = [
  // Removed 2026-07: stamped `settings.packageVersion` WITHOUT reconciling
  // content (so it lied) AND keyed on the vestigial `package_slug` column
  // (near-always NULL) instead of the JSONB the drift surfaces read — it never
  // healed the workspaces it was meant to. The boot-sweep stamp-on-reconcile
  // (`reconcile-workspaces-to-templates.ts`) is now the single truthful stamp.
  "package-version-backfill",
  // Removed 2026-08-15: the nightly LLM pattern detector asked the IS to GUESS
  // which activity should become an automation, then wrote a draft automation
  // DIRECTLY — no proposal row, so it bypassed the review inbox entirely. It
  // produced nothing in two weeks on the live pod. Its replacement mines the
  // human approval log instead of guessing, and files a normal proposal.
  "automation-pattern-detect",
  // Removed 2026-09-25 (documents-centerpiece W4a): copied the live Yjs state
  // into `documents.working_state` every 10 min, which nothing read. The
  // realtime server now persists that cache itself, stamped with the content
  // revision it equals (`working_state_revision`).
  "doc-persistence",
  // Removed 2026-10-28: relabelled every APPROVED `vault.request` proposal as
  // "rejected: expired" once `data.ttl` minutes passed. Access never read that
  // status (the grant row carries its own `expiresAt`, checked at redemption),
  // and `ttl` is always set (the request defaults it to 60), so a PERMANENT
  // grant's approval also read "rejected" after an hour, and the agent
  // scorecard counted each one as a rejection (finding 73ac3ee8).
  "vault-grant-expiry",
  // Removed 2026-10-30 (structural plan S3, founder Q3): the daily trust-
  // widening scanner filed a pending `governance.widen_lane` proposal — one
  // more card in the queue it meant to shrink, granted pod-wide, past the
  // ladder's reversibility and kind guards, through a second rule-writing
  // path. The offer is now the earned streak on the card itself
  // (`earnedStreak`, read by `governanceRules.nextRungs`), granted through
  // `fileRuleGrant`.
  "governance.lane-scan",
  // Removed 2026-12-27: polled due cron automations every minute. Each slot
  // fires from its own Wait (`automation-schedule-waits.ts`), and the waits
  // tick's `schedule` pass arms a missing one.
  "automation-cron-scheduler",
  // Removed 2026-12-27: polled for automations in error every 6 hours. The move
  // to error owes a fact and `builtin:turned-off-automation-told` tells.
  "broken-automation-cron",
  // Removed 2026-12-27: polled for an event's end every 5 minutes. The end is
  // a Wait while a session is bound to it (`event-end-waits.ts`, database).
  "event-end-cron",
];

/**
 * Wave 4.R retry census (PHASE 4 F4): queues whose handler's terminal effect is
 * an unguarded, non-idempotent message/digest insert AND whose work is recurring
 * (a genuine miss is covered by the next scheduled tick) get retryLimit:0. A
 * pg-boss redelivery would only re-post a duplicate (and re-bill the IS) with no
 * recovery value. Narrow by design — most other side-effecting handlers either
 * swallow their own errors (never retried) or benefit from retry (webhook
 * delivery, whose consumers dedupe on X-Synap-Event-Id).
 *
 * Currently empty — the only census member (feed-proactive-execute) was removed
 * with the dead proactive-digest worker; keep the mechanism for future
 * retry-free recurring inserts.
 */
const NO_RETRY_QUEUES = new Set<string>([]);

/**
 * Queues that retry longer than the boss.ts default, because nothing else
 * brings their work back once their job has failed. `waits` is not one: its
 * sweeper judges every waiting Wait again every 5 minutes.
 */
const LONG_RETRY_QUEUES = new Map<
  string,
  { retryLimit: number; retryDelay: number; retryBackoff: boolean }
>([[REACTIONS_QUEUE, REACTIONS_RETRY]]);

/**
 * Queues whose handler is a LONG, NON-IDEMPOTENT walk that must never be
 * redelivered while it is still executing.
 *
 * THE BUG THIS CLOSES (2026-07-31). pg-boss 10.4.2 gives every queue a default
 * `expire_in` of 15 minutes (`src/plans.js:192`). When that elapses,
 * `failJobsByTimeout` (`src/plans.js:566`) DELETEs the active row and re-INSERTs
 * it as a retry — while the Node handler is still running. With the boss.ts
 * default `retryLimit: 3`, a walk over 15 minutes therefore executes up to FOUR
 * times, concurrently.
 *
 * Nothing downstream caught it:
 *   - The executor's redelivery guard (`automation-executor.ts`, the
 *     `run.status !== "running"` check) cannot help: a run that is STILL
 *     EXECUTING is `running`, so the guard passes and the DAG re-walks from an
 *     empty `completedNodeIds`.
 *   - Only `notification` and `channel_message` steps carry an `outputIdemId`.
 *     `entity_create` does NOT — so entity writes, document materialization and
 *     governance proposals duplicate on every redelivery.
 *   - The run reaper fires at 45 minutes (REAPER_STALE_MINUTES), three times
 *     LATER than the 15-minute reclaim. It never gets there first.
 *
 * The walk got longer in the same wave that found this: `is-call-budget.ts`
 * raised the per-call `generation` budget to 180s, and the executor's per-step
 * retry loop allows 3 retries — so ONE `ai.generate` step is now up to
 * 4 × 180s = 12 minutes. Two AI steps, or one loop node with an AI call inside,
 * clears 900s trivially. The defect was latent before that change; it is
 * reachable after it.
 *
 * The policy (decision "C"): retryLimit 0 AND an explicit expiry BELOW the
 * reaper's 45-minute threshold.
 *   - `retryLimit: 0` closes duplicate execution BY CONSTRUCTION, at any walk
 *     length — not by a number staying larger than the longest walk forever.
 *     Every future budget raise would otherwise re-open this.
 *   - `expireInSeconds: 2400` (40 min) bounds the job's lifetime instead of
 *     inheriting 900s, and sitting UNDER 2700s keeps the ordering sane: pg-boss
 *     marks the job failed first, THEN the reaper finalizes the run row and
 *     posts the summary. Above 2700s the reaper would mark a still-executing run
 *     `failed` and report a completed run as a failure.
 *
 * THE COST, stated plainly: a hard worker death (redeploy SIGTERM, OOM) no
 * longer auto-retries. The run stays `running` until the reaper sweeps it —
 * 45-minute threshold plus up to 5 minutes of cron latency, so up to ~50 minutes
 * before the user sees `failed`. That is the deliberate trade: crash-recovery
 * latency in exchange for never double-writing entities.
 */
const LONG_WALK_QUEUES = new Map<string, number>([
  ["automation-execute", 2400],
  // A large approval (proposal-approve-worker.ts): one delivery applies the
  // whole graph, so a redelivery while it runs would apply it twice at once.
  // No reaper: a dead worker's run is read as `stalled` once its heartbeat
  // stops (services/proposals/approval-runs.ts), and resuming is idempotent.
  [PROPOSAL_APPROVE_QUEUE, PROPOSAL_APPROVE_EXPIRE_SECONDS],
  // A store-first bulk import (import-units-worker.ts): one delivery creates
  // every unit's entity, so a redelivery while it runs would create them
  // twice. Each unit also carries the create door's idempotency key.
  [IMPORT_UNITS_QUEUE, IMPORT_UNITS_EXPIRE_SECONDS],
  // A large corpus import (import-corpus-worker.ts): one delivery structures
  // the whole corpus into one import.graph proposal. On the 15-minute default
  // a long analyze was expired while it ran and redelivered, so the corpus
  // was structured twice at once.
  [IMPORT_CORPUS_QUEUE, IMPORT_CORPUS_EXPIRE_SECONDS],
  // A connection sync (connection-sync-run.ts): the tick walks every
  // connection. A run that dies loses nothing (offsets are saved per page) and
  // the next tick goes on, so no redelivery is needed.
  [CONNECTION_SYNC_RUN_QUEUE, CONNECTION_SYNC_RUN_EXPIRE_SECONDS],
]);

/**
 * Create every queue this code sends to or works, with its policy. pg-boss v10
 * refuses a `send` to a queue that does not exist, so a process that only
 * SENDS (the API of a split pod, SYNAP_PROCESS_ROLE=api) calls this too, and a
 * queue a new release adds exists before its first send whichever process
 * boots first. Idempotent: createQueue is ON CONFLICT DO NOTHING, updateQueue
 * writes the same policy.
 */
export async function createAllQueues(): Promise<void> {
  const boss = getBoss();
  for (const name of ALL_QUEUES) {
    const longWalkExpiry = LONG_WALK_QUEUES.get(name);
    const longRetry = LONG_RETRY_QUEUES.get(name);
    const policy =
      longWalkExpiry !== undefined
        ? { name, retryLimit: 0, expireInSeconds: longWalkExpiry }
        : NO_RETRY_QUEUES.has(name)
          ? { name, retryLimit: 0 }
          : longRetry
            ? { name, ...longRetry }
            : undefined;
    await boss.createQueue(name, policy);
    // createQueue is `ON CONFLICT DO NOTHING`, so a queue that already exists on
    // the pod keeps its old policy. updateQueue forces the queue's own policy
    // on redeploy too (pg-boss resolves a job's retry as
    // COALESCE(jobRetry, queueRetry, ctorDefault) — a queue policy of 0 wins over
    // the boss.ts default of 3 for any send that doesn't set retryLimit itself).
    // WITHOUT this updateQueue the fix would be a no-op on every existing pod:
    // `automation-execute` already exists there with the inherited 15-min/retry-3
    // policy, so createQueue silently does nothing.
    if (policy) {
      await boss.updateQueue(name, policy);
    }
  }
  logger.info({ count: ALL_QUEUES.length }, "Created all pg-boss queues");
}

/**
 * Register all pg-boss workers.
 * Must be called after startBoss().
 */
export async function registerAllWorkers(): Promise<void> {
  const boss = getBoss();
  // Every `boss.work` below polls as work-policy.ts says: the hot event
  // queues drain their backlog, schedule-only queues poll slowly (95a2b0fb).
  applyWorkPolicy(boss);
  // A job's arrival wakes its worker at once; the idle poll is the floor
  // (pollers plan step 6, D5). Non-fatal: without it the poll still works.
  startArrivalWakeups(boss).catch((err) => {
    logger.warn({ err }, "Job arrival listener failed; workers poll instead");
  });

  // Reconcile system-owned profile contracts on every worker deployment, not
  // just when a new workspace is created. This lets existing pods receive
  // schema and renderer upgrades without waiting for unrelated workspace work.
  // The routine is idempotent and preserves user-owned overrides; workspace
  // init remains a safe retry when the database is briefly unavailable at boot.
  try {
    const profileResult = await ensureSystemProfiles();
    reportEnsureSystemProfilesResult(logger, profileResult, {
      ok: "System profiles reconciled at worker boot",
      failed:
        "System profile reconciliation FAILED at worker boot (seeder returned status:error) — schema upgrades did not apply; workspace init will retry",
    });
  } catch (err) {
    logger.warn(
      { err },
      "System profile reconciliation failed at worker boot; workspace init will retry"
    );
  }

  // Seed the POD-WIDE relation-def base layer (workspace_id IS NULL) — one row
  // per slug, guarded by migration 0118's `UNIQUE (slug) WHERE workspace_id IS
  // NULL`. Without it, a pod-scoped write (a capture under a project focus,
  // `link_entities` with no workspaceId) has no relation type to resolve against
  // and fails. Find-or-create, so this is idempotent on redeploy; the unique
  // index is a safety net, not the control flow.
  try {
    const relDefResult = await ensureDefaultRelationDefs(null, "system");
    logger.info(
      { ...relDefResult },
      "Pod-wide relation definitions reconciled at worker boot"
    );
  } catch (err) {
    logger.warn(
      { err },
      "Pod-wide relation definition seeding failed at worker boot; pod-scoped relations will fall back to workspace defs"
    );
  }

  // Create all queues first (pg-boss v10 requires this before work/schedule)
  await createAllQueues();

  // Retire queues whose worker was removed from the code. pg-boss NEVER prunes
  // queues or schedules on its own (ALL_QUEUES is create-only, `schedule()` only
  // upserts), so a deleted cron leaves an orphaned schedule that keeps minting
  // jobs into a queue nothing consumes — they pile up forever. Explicitly
  // unschedule THEN delete each retired queue. Idempotent + non-fatal: both are
  // no-ops once the queue is gone, so this is safe to keep across redeploys.
  for (const name of RETIRED_QUEUES) {
    try {
      await boss.unschedule(name);
      await deleteQueueWithJobs(boss, name);
      logger.info({ queue: name }, "Retired orphaned pg-boss queue");
    } catch (err) {
      logger.warn(
        { err, queue: name },
        "Retired-queue cleanup failed (non-fatal)"
      );
    }
  }

  // Ensure Typesense collections exist before registering search workers.
  // Non-fatal: if Typesense is not running the search feature degrades gracefully.
  try {
    await collectionService.initializeCollections();
    logger.info("Typesense collections initialized");
    // The files 0605 moved are indexed first; the full reindex takes longer.
    // Not awaited: the workers below do not wait for it. It never throws.
    void closeFilesInSearch();
    // An indexer change reaches existing rows only through a full reindex:
    // queue it once when this pod's index predates the indexer.
    try {
      await enqueueSearchReindexIfBehind(boss);
    } catch (err) {
      logger.warn({ err }, "Search index version check failed (non-fatal)");
    }
  } catch (err) {
    logger.warn(
      { err },
      "Typesense collection init failed — search unavailable until Typesense is reachable"
    );
  }
  // Writes missed before misses were tracked durably: mark every collection
  // once (a DB write; it needs no Typesense), and the search-bulk-index cron
  // reindexes them when search is ready.
  try {
    await seedSearchMissTracking();
  } catch (err) {
    logger.warn({ err }, "Search miss tracking seed failed (non-fatal)");
  }

  // Search indexing
  await boss.work("search-index", async ([job]: any[]) =>
    handleSearchIndex(job)
  );
  await boss.work("search-bulk-index", async () => handleBulkIndex(boss));
  logger.info("Registered worker: search-index, search-bulk-index");

  // Workspace initialization (default project, views, commands)
  await boss.work("workspace-init", async ([job]: any[]) =>
    handleWorkspaceInit(job)
  );
  logger.info("Registered worker: workspace-init");

  // Document snapshots
  await boss.work("document-snapshot", async ([job]: any[]) =>
    handleDocumentSnapshot(job)
  );
  await boss.work("document-restore", async ([job]: any[]) =>
    handleDocumentRestore(job)
  );
  await boss.work("doc-autosave", async () => handleDocumentAutoSave());
  logger.info(
    "Registered workers: document-snapshot, document-restore, doc-autosave"
  );

  // Whiteboard snapshots
  await boss.work("whiteboard-snapshot", async ([job]: any[]) =>
    handleWhiteboardSnapshot(job)
  );
  await boss.work("whiteboard-restore", async ([job]: any[]) =>
    handleWhiteboardRestore(job)
  );
  await boss.work("whiteboard-autosave", async () =>
    handleWhiteboardAutoSave()
  );
  logger.info(
    "Registered workers: whiteboard-snapshot, whiteboard-restore, whiteboard-autosave"
  );

  // Entity embedding
  await boss.work("entity-embedding", async ([job]: any[]) =>
    handleEntityEmbedding(job)
  );
  logger.info("Registered worker: entity-embedding");

  // Document passages (a document body as recall passages, A-W2): on each
  // document create/update (reactor) and the revision sweep floor.
  await boss.work(DOCUMENT_PASSAGES_QUEUE, async ([job]: any[]) => {
    await handleDocumentPassages(job);
  });
  await boss.work(DOCUMENT_PASSAGES_SWEEP_QUEUE, async () => {
    await handleDocumentPassagesSweep();
  });
  logger.info("Registered workers: document-passages, document-passages-sweep");

  // The small picture of an html page version (page-preview.ts).
  await boss.work(PAGE_PREVIEW_QUEUE, async ([job]: any[]) => {
    await handlePagePreview(job);
  });
  logger.info("Registered worker: page-preview");

  // Webhook delivery
  await boss.work("webhook-delivery", async ([job]: any[]) =>
    handleWebhookDelivery(job)
  );
  logger.info("Registered worker: webhook-delivery");

  // AI analysis
  await boss.work("ai-analysis", async ([job]: any[]) => handleAiAnalysis(job));
  logger.info("Registered worker: ai-analysis");

  // Materializer (processes .validated events into DB writes)
  // With its metadata: a write that fails on its LAST try is told on its request.
  await boss.work(
    "materialize",
    { includeMetadata: true },
    async ([job]: any[]) => handleMaterialize(job)
  );
  logger.info("Registered worker: materialize");

  // Side-effects (generic handler for search, embedding, webhook dispatch)
  await boss.work("side-effects", async ([job]: any[]) => {
    logger.debug({ data: job.data }, "Processing side-effect");
  });
  logger.info("Registered worker: side-effects");

  // Search reindex (triggered by admin) — full DB→Typesense sync
  await boss.work("search-reindex", async ([job]: any[]) =>
    handleFullReindex(job)
  );
  logger.info("Registered worker: search-reindex");

  // A2AI response trigger (with retry, replaces fire-and-forget)
  await boss.work(
    A2AI_TRIGGER_QUEUE,
    { includeMetadata: true },
    async ([job]: any[]) => handleA2AIResponseTrigger(job)
  );
  logger.info("Registered worker: a2ai-response-trigger");

  // Intelligence service health checks (cron: every 2min)
  await boss.work("intelligence-health-check", async () =>
    handleIntelligenceHealthCheck()
  );
  logger.info("Registered worker: intelligence-health-check");

  // API key rotation check (cron: daily) — flag-only, see worker header.
  await boss.work(API_KEY_ROTATION_CHECK_QUEUE, async () =>
    handleApiKeyRotationCheck()
  );
  logger.info("Registered worker: api-key-rotation-check");

  // Automation trigger matching (event → automation run)
  await boss.work("automation-trigger-match", async ([job]: any[]) =>
    handleAutomationTriggerMatch(job)
  );
  logger.info("Registered worker: automation-trigger-match");

  // Automation execution (walk DAG, execute steps)
  await boss.work("automation-execute", async ([job]: any[]) =>
    handleAutomationExecute(job)
  );
  logger.info("Registered worker: automation-execute");

  // Automation run reaper (cron: every ~5min — finalizes stale "running" runs
  // orphaned by a setup-window throw or worker death; delay-suspended runs exempt)
  await boss.work(AUTOMATION_RUN_REAPER_QUEUE, async () =>
    handleAutomationRunReaper()
  );
  logger.info("Registered worker: automation-run-reaper");

  // Focus session reaper (cron: every hour — marks stale active/paused sessions)
  await boss.work(FOCUS_SESSION_REAPER_QUEUE, async () =>
    handleFocusSessionReaper()
  );
  logger.info("Registered worker: focus-session-reaper");

  // Session recall (on start / "recall again" / the 2-min sweep floor):
  // retrieves raw captures + notes that could help a just-started session,
  // stores them on metadata.recalled and posts ONE message in its room.
  await boss.work(SESSION_RECALL_QUEUE, async ([job]: any[]) =>
    handleSessionRecall(job)
  );
  await boss.work(SESSION_RECALL_SWEEP_QUEUE, async () => {
    await handleSessionRecallSweep();
  });
  logger.info("Registered workers: session-recall, session-recall-sweep");

  // Ended-run grading (on-demand): the api-side reactor on a session's close
  // enqueues it; the api-side runner (IoC slot) grades the run once.
  await boss.work(ENDED_RUN_GRADE_QUEUE, async ([job]: any[]) =>
    handleEndedRunGrade(job)
  );
  logger.info("Registered worker: ended-run-grade");

  // The CP's invite notice, retried with backoff (on-demand, self-contained).
  await boss.work(CP_INVITE_LIFECYCLE_RETRY_QUEUE, async ([job]: any[]) =>
    handleCpInviteLifecycleRetry(job)
  );
  logger.info("Registered worker: cp-invite-lifecycle-retry");

  // A goal counted again after an approval (on-demand, api-side runner).
  await boss.work(GOAL_COUNT_QUEUE, async ([job]: any[]) =>
    handleGoalCount(job)
  );
  logger.info("Registered worker: goal-count");

  // Session titler (cron: every 10min — names sessions nobody named)
  await boss.work(SESSION_TITLER_QUEUE, async () => {
    await handleSessionTitler();
  });
  logger.info("Registered worker: session-titler");

  // Playbook run reaper (cron: every ~30min — force-fails playbook_runs stuck
  // 'running' past PLAYBOOK_RUN_REAPER_STALE_HOURS with a quiet session; the
  // gap automation-run-reaper never covered)
  await boss.work(PLAYBOOK_RUN_REAPER_QUEUE, async () =>
    handlePlaybookRunReaper()
  );
  logger.info("Registered worker: playbook-run-reaper");

  // Chat turn reaper (cron: every ~15min — fails chat_turns stuck in "running"
  // after a mid-stream crash; default 30 min, CHAT_TURN_STUCK_HOURS overrides)
  await boss.work(CHAT_TURN_REAPER_QUEUE, async () => handleChatTurnReaper());
  logger.info("Registered worker: chat-turn-reaper");

  // Lifecycle transition sweeper (cron: every minute — delivers the events a
  // status move still owes after a failed inline dispatch; review D8)
  await boss.work(LIFECYCLE_TRANSITION_SWEEPER_QUEUE, async () =>
    handleLifecycleTransitionSweeper()
  );
  logger.info("Registered worker: lifecycle-transition-sweeper");

  // Inbound delivery sweeper (cron: every minute — delivers the inbound
  // webhooks the door stored but could not hand to the queue; pipeline-health W1)
  await boss.work(INBOUND_DELIVERY_SWEEPER_QUEUE, async () =>
    handleInboundDeliverySweeper()
  );
  logger.info("Registered worker: inbound-delivery-sweeper");

  // Hold resume (no cron of its own: the waits sweeper sends the sweep of the
  // holds no Wait serves; and, sent by its reactor on every transition,
  // the holds that waited on the thing that moved; status-flow W4). Its
  // REACTOR is not registered here: a reactor runs in the process that
  // appends the event, so apps/api's side-effect-reactors starter registers
  // it in every process role (finding 89d03b7b).
  await boss.work(HOLD_RESUME_QUEUE, async ([job]: any[]) =>
    handleHoldResume((job?.data ?? {}) as HoldResumeJobData)
  );
  logger.info("Registered worker: hold-resume");

  // Waits (Waits plan W2): a fact's keys fan out to one job per waiting Wait,
  // each evaluated and fired through its effect's door; the one sweeper
  // (cron, every 5 minutes) fires dates and lapses and is the safety net; one job at
  // boot backfills the live holds' Waits. Its REACTOR: as hold-resume's.
  await boss.work(WAITS_QUEUE, async ([job]: any[]) =>
    handleWaits((job?.data ?? {}) as WaitsJobData)
  );
  logger.info("Registered worker: waits");

  // Reactions: every move some rule listens to queues one job; the job applies
  // the matching rules through their targets' doors. Its reactor: as above.
  // With its metadata: an effect that must act on its LAST try (the answer
  // router) reads which try this is off pg-boss's own job row.
  await boss.work(
    REACTIONS_QUEUE,
    { includeMetadata: true },
    async ([job]: PgBoss.JobWithMetadata<ReactionsJobData>[]) =>
      job ? workReactionsJob(job) : undefined
  );
  logger.info("Registered worker: reactions");

  // The queues this release replaced: what the older version left in them.
  await workPreviousReleaseQueues(boss);

  // Relation backfill (one-time: creates relation rows for existing entity_id property values)
  await boss.work("relation-backfill", async ([job]: any[]) =>
    handleRelationBackfill(job)
  );
  logger.info("Registered worker: relation-backfill");

  // Notification cleanup (cron: daily at 2:00 AM UTC)
  await boss.work(NOTIFICATION_CLEANUP_QUEUE, async () =>
    handleNotificationCleanup()
  );
  logger.info("Registered worker: notification-cleanup");

  // Federation receipt cleanup (cron: daily at 2:15 AM UTC)
  await boss.work(FEDERATION_RECEIPT_CLEANUP_QUEUE, async () =>
    handleFederationReceiptCleanup()
  );
  logger.info("Registered worker: federation-receipt-cleanup");

  // API usage retention (cron: daily at 2:25 AM UTC)
  await boss.work(API_USAGE_RETENTION_QUEUE, async () => {
    await handleApiUsageRetention();
  });
  logger.info("Registered worker: api-usage-retention");

  // Frame read log retention (cron: daily at 2:35 AM UTC)
  await boss.work(FRAME_READ_LOG_RETENTION_QUEUE, async () => {
    await handleFrameReadLogRetention();
  });
  logger.info("Registered worker: frame-read-log-retention");

  // Perf report (0570): statement snapshot (every 10 min) + retention (daily)
  await boss.work(PERF_SNAPSHOT_QUEUE, async () => {
    await handlePerfSnapshot();
  });
  logger.info("Registered worker: perf-snapshot");
  await boss.work(PERF_RETENTION_QUEUE, async () => {
    await handlePerfRetention();
  });
  logger.info("Registered worker: perf-retention");

  // Write receipts retention (cron: hourly at :43)
  await boss.work(WRITE_RECEIPTS_RETENTION_QUEUE, async () => {
    await handleWriteReceiptsRetention();
  });
  logger.info("Registered worker: write-receipts-retention");

  // Phone push hygiene (receipts: ~15 min after each send; sweep: daily)
  await boss.work(PUSH_RECEIPTS_QUEUE, async ([job]: any[]) =>
    handlePushReceipts(job.data)
  );
  await boss.work(PUSH_DEVICE_SWEEP_QUEUE, async () => handlePushDeviceSweep());
  logger.info("Registered workers: push-receipts, push-device-sweep");

  // An owed ask back from Later (on-demand: the Later door sends one job per
  // Later, starting at its time). Handler slot filled by the api layer at
  // boot (IoC); a stale job (the Later changed) does nothing.
  await boss.work(ASK_LATER_RETURN_QUEUE, async ([job]: any[]) =>
    handleAskLaterReturn(job)
  );
  logger.info("Registered worker: ask-later-return");

  // Feed scheduler (cron: every minute — schedules due source subscription fetches)
  await boss.work("feed-scheduler", async () => handleFeedScheduler());
  logger.info("Registered worker: feed-scheduler");

  // Feed pluggable source executor (Phase 1 + 2) — fetches one subscription via
  // the provider registry. Downstream items land on FEED_SOURCE_ITEMS_QUEUE
  // for Agent 3's classifier/publisher to consume.
  await boss.work(FEED_SOURCE_EXECUTE_QUEUE, async ([job]: any[]) =>
    handleFeedSourceExecute(job)
  );
  logger.info("Registered worker: feed-source-execute");

  // Entity extraction (consumes items from FEED_SOURCE_ITEMS_QUEUE — dedup, IS classify, filter, create entities, post to proactive feed)
  // With its metadata: the last try says what the run did, finished or not.
  await boss.work(
    "feed-source-items",
    { includeMetadata: true },
    async ([job]: any[]) => handleEntityExtract(job)
  );
  logger.info("Registered worker: feed-source-items (entity-extract)");

  // Contacts archive imports (on-demand — heavy batch upserts)
  await boss.work(LINKEDIN_BULK_IMPORT_QUEUE, async ([job]: any[]) =>
    handleLinkedInBulkImport(job)
  );
  logger.info("Registered worker: linkedin-bulk-import");

  // Large corpus import (on-demand — heavy background analyzeLarge → governed
  // import.graph proposal). Handler slot filled by the api layer at boot (IoC).
  await boss.work(IMPORT_CORPUS_QUEUE, async ([job]: any[]) =>
    handleImportCorpus(job)
  );
  logger.info("Registered worker: import-corpus");

  // Store-first bulk import (on-demand — one job stores a whole manifest of
  // units through the store-unit door). Handler slot filled by the api layer
  // at boot (IoC).
  await boss.work(IMPORT_UNITS_QUEUE, async ([job]: any[]) =>
    handleImportUnits(job)
  );
  logger.info("Registered worker: import-units");

  // Large approved proposal (on-demand — the approve door hands a composite
  // at or above the background threshold here). Handler slot filled by the
  // api layer at boot (IoC). One worker: two large applies run one after the
  // other, the second reads `queued` meanwhile.
  await boss.work(PROPOSAL_APPROVE_QUEUE, async ([job]: any[]) =>
    handleProposalApprove(job)
  );
  logger.info("Registered worker: proposal-approve");

  // Library light read (on save — text, summary, action chips; handler slot
  // filled by the api layer at boot, IoC) + the hourly sweep that re-enqueues
  // items not read yet or held over budget.
  // N workers (a hosted reader run can take 120 s): see
  // `libraryLightReadConcurrency`.
  const lightReadWorkers = libraryLightReadConcurrency();
  for (let i = 0; i < lightReadWorkers; i++) {
    await boss.work(LIBRARY_LIGHT_READ_QUEUE, async ([job]: any[]) =>
      handleLibraryLightRead(job)
    );
  }
  await boss.work(LIBRARY_LIGHT_READ_SWEEP_QUEUE, async () =>
    handleLibraryLightReadSweep()
  );
  logger.info(
    "Registered workers: library-light-read, library-light-read-sweep"
  );

  // Library keep-alive (daily; handler slot filled by the api layer at boot).
  await boss.work(LIBRARY_KEEP_ALIVE_QUEUE, async () =>
    handleLibraryKeepAlive()
  );
  logger.info("Registered worker: library-keep-alive");

  // Document purge (daily; handler slot filled by the api layer at boot).
  await boss.work(DOCUMENT_PURGE_QUEUE, async () => handleDocumentPurge());
  logger.info("Registered worker: document-purge");

  // The morning brief (every 15 min; handler slot filled by the api layer).
  await boss.work(MORNING_BRIEF_QUEUE, async () => handleMorningBrief());
  logger.info("Registered worker: morning-brief");

  // The pod health check (every 2 min; handler slot filled by the api layer).
  await boss.work(POD_HEALTH_QUEUE, async () => handlePodHealth());
  logger.info("Registered worker: pod-health-check");

  // The pod health metrics tick (every 15 min; handler slot filled by api).
  await boss.work(HEALTH_METRICS_QUEUE, async () => handleHealthMetrics());
  logger.info("Registered worker: health-metrics-tick");

  // Proof of presence: delete the challenges past their retention (hourly).
  await boss.work(PRESENCE_CHALLENGE_SWEEP_QUEUE, async () =>
    handlePresenceChallengeSweep()
  );
  logger.info("Registered worker: presence-challenge-sweep");

  // Pod-to-pod sync (event log replication + supplementary rows + file payloads)
  await boss.work(SYNC_PUSH_QUEUE, async () => handleSyncPush());
  await boss.work(SYNC_PULL_QUEUE, async () => handleSyncPull());
  await boss.work(SYNC_PUSH_FILES_QUEUE, async () => handleSyncPushFiles());
  await boss.work(SYNC_PUSH_SUPPLEMENTARY_QUEUE, async () =>
    handleSyncPushSupplementary()
  );
  logger.info(
    "Registered workers: sync-push, sync-pull, sync-push-files, sync-push-supplementary"
  );

  // Note: Delivery retry and dead letter workers removed to avoid circular dependency
  // (jobs → api → jobs). Retry functionality is handled inline in DeliveryService.

  // CRM daily digest (cron: daily at 08:55 UTC)
  // Posts unread linked messages + overdue follow-ups to each user's personal channel.
  await boss.work(CRM_DAILY_DIGEST_QUEUE, async ([job]: any[]) =>
    handleCrmDailyDigest(job)
  );
  logger.info("Registered worker: crm-daily-digest");

  // Mail feed (cron: every 2h) — invokes the api-side mail-feed runner in-process
  // (IoC slot) to fetch + triage Gmail and post relevant emails to the Discord-bound channel.
  await boss.work(MAIL_FEED_CRON_QUEUE, async ([job]: any[]) =>
    handleMailFeedCron(job)
  );
  logger.info("Registered worker: mail-feed-cron");

  // Cal.com backfill (cron: every 30min) — invokes the api-side backfill runner
  // in-process (IoC slot) to capture any Cal.com booking the webhook missed.
  await boss.work(CAL_BACKFILL_CRON_QUEUE, async ([job]: any[]) =>
    handleCalBackfillCron(job)
  );
  logger.info("Registered worker: cal-backfill-cron");

  // Degraded-capture sweep (cron: every 30min) — invokes the api-side sweep
  // (IoC slot): text captures saved raw while the AI was unavailable or over
  // quota are structured again, a few per run, once it answers.
  await boss.work(DEGRADED_CAPTURE_SWEEP_QUEUE, async ([job]: any[]) =>
    handleDegradedCaptureSweep(job)
  );
  logger.info("Registered worker: degraded-capture-sweep");

  // Fireflies transcript ingest (on-demand) — the inbound webhook enqueues one
  // job per completed meeting; the api-side runner (IoC slot) fetches the
  // transcript and lands it as a channel message via recordInboundMessage.
  // Re-throws on failure so pg-boss retries; the backfill cron is the last net.
  await boss.work(FIREFLIES_INGEST_QUEUE, async ([job]: any[]) =>
    handleFirefliesIngest(job)
  );
  logger.info("Registered worker: fireflies-ingest");

  // Fireflies backfill (cron: every 30min) — invokes the api-side backfill runner
  // in-process (IoC slot) to re-ingest any transcript whose completion webhook was
  // missed. No-ops unless the fireflies tool has fireflies.backfill.enabled.
  await boss.work(FIREFLIES_BACKFILL_CRON_QUEUE, async ([job]: any[]) =>
    handleFirefliesBackfillCron(job)
  );
  logger.info("Registered worker: fireflies-backfill-cron");

  // Messaging history import (on-demand) — a connected account's past
  // conversations with people already in the pod, silently (api-side runner,
  // IoC slot). Re-throws so pg-boss retries; every message dedups.
  await boss.work(MESSAGING_HISTORY_IMPORT_QUEUE, async ([job]: any[]) =>
    handleMessagingHistoryImport(job)
  );
  logger.info("Registered worker: messaging-history-import");

  // Messaging webhook self-registration (cron: hourly, + after boot and on
  // account.created) — registers the pod's endpoint, records its health.
  await boss.work(MESSAGING_WEBHOOK_ENSURE_QUEUE, async ([job]: any[]) =>
    handleMessagingWebhookEnsure(job)
  );
  logger.info("Registered worker: messaging-webhook-ensure");

  // A person's LinkedIn reach (cron: daily) — the requests the person sent
  // and that still wait mark their people pending; 21 days → ignored.
  await boss.work(LINKEDIN_REACH_SWEEP_QUEUE, async ([job]: any[]) =>
    handleLinkedinReachSweep(job)
  );
  logger.info("Registered worker: linkedin-reach-sweep");

  // Inbound attachment ingest (on-demand) — the inbound sensor recorder enqueues
  // one job per inbound message that carried attachments; the api-side runner
  // (IoC slot) fetches each url's bytes and stores it via the GOVERNED file door,
  // then links the `file` entity to the channel + message. Swallows on failure.
  await boss.work(INBOUND_ATTACHMENT_QUEUE, async ([job]: any[]) =>
    handleInboundAttachmentIngest(job)
  );
  logger.info("Registered worker: inbound-attachment-ingest");

  // Entity media copy (on-demand) — the entity-media-copy reactor enqueues one
  // debounced job per entity create/update; the api-side runner (IoC slot)
  // copies the entity's external images into the pod (systemData.media).
  await boss.work(ENTITY_MEDIA_COPY_QUEUE, async ([job]: any[]) =>
    handleEntityMediaCopy(job)
  );
  logger.info("Registered worker: entity-media-copy");

  // Event sync (cron: every 6h) — invokes the api-side event-sync runner in-process
  // (IoC slot) to mirror upcoming events + Stellar deadlines + Google Calendar into
  // native Discord scheduled events.
  await boss.work(EVENT_SYNC_CRON_QUEUE, async ([job]: any[]) =>
    handleEventSyncCron(job)
  );
  logger.info("Registered worker: event-sync-cron");

  // Stale-proposal scan (cron: every 6h) — invokes the api-side runner in-process
  // (IoC slot) to notify owners of pending proposals whose target workspace is gone.
  await boss.work(STALE_PROPOSAL_CRON_QUEUE, async ([job]: any[]) =>
    handleStaleProposalCron(job)
  );
  logger.info("Registered worker: stale-proposal-cron");

  // Status watcher (cron: hourly) — late, approaching, stuck and hold-review
  // signals, once per episode; the api-side runner in-process (IoC slot;
  // status-flow W6).
  await boss.work(STATUS_WATCHER_QUEUE, async () => handleStatusWatcherCron());
  logger.info("Registered worker: status-watcher");

  // External agent status poll (cron: every 2min) — invokes the api-side
  // poller in-process (IoC slot): each live run handed to an external agent
  // gets its binding's `status` verb read, and what changed posted in its room.
  await boss.work(EXTERNAL_AGENT_POLL_QUEUE, async ([job]: any[]) =>
    handleExternalAgentPoll(job)
  );
  logger.info("Registered worker: external-agent-poll");

  // Compute lease sweeper (cron: every 5min) — invokes the api-side sweeper
  // in-process (IoC slot): each compute machine past its time to live is
  // destroyed through its declared release verb (pre-approved by the start).
  await boss.work(COMPUTE_LEASE_SWEEPER_QUEUE, async ([job]: any[]) =>
    handleComputeLeaseSweep(job)
  );
  logger.info("Registered worker: compute-lease-sweeper");

  // Script-once sweeper (cron: every minute) — invokes the api-side sweeper
  // in-process (IoC slot): ends every script run once that is out of time and
  // erases the key of every ended one.
  await boss.work(SCRIPT_ONCE_SWEEPER_QUEUE, async ([job]: any[]) =>
    handleScriptOnceSweep(job)
  );
  logger.info("Registered worker: script-once-sweeper");

  // Session recap (on-demand) — enqueued by a built-in rule when a
  // focus session advances to the `post` stage. Delegates to the api-side runner
  // (IoC slot) which summarizes the session's captures + posts a governed recap.
  await boss.work(SESSION_RECAP_QUEUE, async ([job]: any[]) =>
    handleSessionRecap(job)
  );
  logger.info("Registered worker: session-recap");

  // A changed thing told in the other rooms that name it: one job per change,
  // queued by the `tell_other_rooms` rule effect, run api-side (IoC slot).
  await boss.work(TELL_OTHER_ROOMS_QUEUE, async ([job]: any[]) =>
    handleTellOtherRooms(job)
  );
  logger.info("Registered worker: tell-other-rooms");

  // Needs-you projection (on-demand): one job per session or person to redo.
  // One job at a time, so two facts of one session never recompute at once.
  await boss.work(NEEDS_YOU_PROJECTION_QUEUE, async ([job]: any[]) =>
    handleNeedsYouProjection(job)
  );
  logger.info("Registered worker: needs-you-projection");

  // When we last spoke to someone (CRM recall C-W2): the daily past-meeting
  // sweep.
  await boss.work(INTERACTION_SWEEP_QUEUE, async () =>
    handleInteractionSweep()
  );
  logger.info("Registered worker: interaction-sweep");

  // Connection sync run — the one sync door's pg-boss job:
  // on-connect / webhook / manual enqueue + the 30-min cron (cron.ts).
  await boss.work(CONNECTION_SYNC_RUN_QUEUE, async ([job]: any[]) =>
    handleConnectionSyncRun(job)
  );
  logger.info("Registered worker: connection-sync-run");

  // Proactive scan — cluster assembly → intelligence-service brain. Reachable as
  // an action a loop/automation can invoke (no parallel per-event auto-trigger).
  await boss.work(PROACTIVE_SCAN_QUEUE, async ([job]: any[]) =>
    handleProactiveScan(job)
  );
  logger.info("Registered worker: proactive.scan");

  // Proposal reviewed notifier (on-demand — posts a status message back to the
  // originating channel so waiting agents can resume work after approval/rejection)
  await boss.work(PROPOSAL_REVIEWED_NOTIFY_QUEUE, async ([job]: any[]) =>
    handleProposalReviewedNotify(job)
  );
  logger.info("Registered worker: proposal-reviewed-notifier");

  // Memory decay (cron: daily at 03:30 UTC — applies Ebbinghaus decay to knowledge_facts)
  await boss.work(MEMORY_DECAY_QUEUE, async () => handleMemoryDecay());
  logger.info("Registered worker: memory-decay");

  // Capability template sync — handler still registered so a manually/legacy-
  // enqueued job runs, but NO LONGER cron-scheduled or startup-enqueued: the
  // cron was cut over to cp-catalog-sync below (P2.4-B). See the worker's header.
  await boss.work(CAPABILITY_TEMPLATE_SYNC_QUEUE, async () =>
    handleCapabilityTemplateSync()
  );
  logger.info("Registered worker: capability-template-sync");

  // CP catalog sync (cron: every 10min + on startup — refreshes the pod-local
  // cp_catalog_cache across all four marketplace kinds). This is now the SOLE
  // cron catalog sync — it superseded capability-template-sync above (P2.4-B).
  await boss.work(CP_CATALOG_SYNC_QUEUE, async () => handleCpCatalogSync());
  logger.info("Registered worker: cp-catalog-sync");

  // Tool demand forwarding: normalized tool keys → CP over the relay JWT.
  // Daily cron + a debounced one-off after each applied demand write.
  await boss.work(TOOL_DEMAND_FORWARD_QUEUE, async () => {
    await handleToolDemandForward();
  });
  logger.info("Registered worker: tool-demand-forward");

  // CP project directory sync (cron: every 30min + on startup + one-off pushes
  // from ProjectRepository mutations). Announces the pod's full project list to
  // the Control Plane `pod_projects` mirror (P4-lite W1). The IoC slot below is
  // how @synap/database (which cannot import @synap/events) enqueues the
  // one-offs — ProjectRepository.create/update/delete is the ONE trigger door.
  // CP sync (a tick every 3 min + on startup): pulls this pod's tier and
  // trial (tier-check, the trial guard) and its AI availability (every 15
  // min, every tick while a hold waits on AI) into pod_settings.
  await boss.work(CP_ENTITLEMENT_SYNC_QUEUE, async ([job]: any[]) =>
    handleCpEntitlementSync((job?.data ?? {}) as CpEntitlementSyncJobData)
  );
  logger.info("Registered worker: cp-entitlement-sync");

  // Onboarding milestones (cron: every 15min + on startup): ids and times of
  // the owner's start, to the CP, when linked and sharing is on (plan §5).
  await boss.work(ONBOARDING_MILESTONES_QUEUE, async () =>
    handleOnboardingMilestones()
  );
  logger.info("Registered worker: onboarding-milestones");

  await boss.work(CP_PROJECT_SYNC_QUEUE, async () => handleCpProjectSync());
  registerCpProjectSyncTrigger(() => {
    // singletonKey debounces mutation bursts: N project writes within the
    // window collapse into one full-list push (each push is a full snapshot,
    // so coalescing loses nothing; the 30-min reconcile is the backstop).
    void boss
      .send(
        CP_PROJECT_SYNC_QUEUE,
        {},
        { singletonKey: "cp-project-sync-debounce", singletonSeconds: 30 }
      )
      .catch((err) => {
        logger.warn(
          { err },
          "cp-project-sync enqueue failed (reconcile cron will catch up)"
        );
      });
  });
  logger.info("Registered worker: cp-project-sync (+ repository trigger)");

  // PageRank centrality (cron: every 6h + on startup — recomputes global
  // PageRank over each user's relation graph into entity_centrality, which
  // Horizon reads as its centrality signal C).
  await boss.work(PAGERANK_CENTRALITY_QUEUE, async () =>
    handlePageRankCentrality()
  );
  logger.info("Registered worker: pagerank-centrality");

  // Pod hygiene near-dup scan (cron: daily 03:15 UTC — files merge proposals only)
  await boss.work(POD_HYGIENE_NEAR_DUP_QUEUE, async () =>
    handlePodHygieneNearDupScan()
  );
  logger.info("Registered worker: pod-hygiene.near-dup-scan");

  // Governance tighten scan (cron: daily 03:35 UTC — files governance.tighten_lane
  // / governance.advisory proposals only, via the api-filled slot)
  await boss.work(GOVERNANCE_TIGHTEN_SCAN_QUEUE, async () => {
    await handleGovernanceTightenScan();
  });
  logger.info("Registered worker: governance.tighten-scan");

  // Prompt-version quality scan (cron: daily 03:40 UTC — notifies pod admins
  // of a prompt-version regression, via the api-filled slot)
  await boss.work(PROMPT_QUALITY_SCAN_QUEUE, async () => {
    await handlePromptQualityScan();
  });
  logger.info("Registered worker: intake.prompt-quality-scan");

  // Blocked-slot recurrence scanner (cron: daily 03:50 UTC — files
  // governance.work_guideline proposals only; never writes a guideline)
  await boss.work(BLOCKED_SLOT_RECURRENCE_QUEUE, async () =>
    handleBlockedSlotRecurrenceScan()
  );
  logger.info("Registered worker: blocked-slot.recurrence-scan");

  // Recurring items: one item's next item (jobs queued on a close before
  // the built-in rule took over; drained, then removed a release later), and the
  // hourly sweep for late ones (cron :07). Exactly one next item is the
  // door's unique index, so a retried job answers `exists`.
  await boss.work(REPEAT_NEXT_QUEUE, async ([job]: any[]) =>
    handleRepeatNext(job?.data)
  );
  logger.info("Registered worker: repeat.next");
  await boss.work(REPEAT_PAST_DUE_SCAN_QUEUE, async () =>
    handleRepeatPastDueScan()
  );
  logger.info("Registered worker: repeat.past-due-scan");

  // Playbook lessons scanner (cron: weekly Mon 04:10 UTC — files playbook/update
  // proposals carrying IS-reconciled stage lessons; never writes a playbook)
  await boss.work(PLAYBOOK_LESSONS_QUEUE, async () => {
    await handlePlaybookLessonsScan();
  });
  logger.info("Registered worker: playbook-lessons.scan");

  // Structure-guideline scanner (cron: daily 03:55 UTC — files
  // governance.structure_guideline proposals only; never writes a guideline)
  await boss.work(STRUCTURE_GUIDELINE_SCAN_QUEUE, async () =>
    handleStructureGuidelineScan()
  );
  logger.info("Registered worker: structure-guideline.scan");

  await boss.work(LIBRARIAN_ARCHIVER_QUEUE, async () =>
    handleLibrarianArchiver()
  );
  logger.info("Registered worker: librarian.project-archiver");

  await boss.work(POD_HYGIENE_CLEANUP_PACK_QUEUE, async () =>
    handleCleanupPackCron()
  );
  logger.info("Registered worker: pod-hygiene.cleanup-pack");

  // Context-card refresh (cron: daily 06:10 UTC — enqueues one
  // refresh_context_card egress per Discord client TEAM thread so the bridge
  // re-renders the pinned card with fresh status/deals/activity).
  await boss.work(CONTEXT_CARD_REFRESH_QUEUE, async () =>
    handleContextCardRefresh()
  );
  logger.info("Registered worker: context-card-refresh");

  logger.info("All workers registered");
}
