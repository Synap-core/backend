/**
 * Cron Scheduler
 *
 * Registers pg-boss cron schedules for periodic tasks.
 * Replaces Inngest cron functions.
 */

import type PgBoss from "pg-boss";
import { getBoss } from "@synap/events";
import { createLogger } from "@synap-core/core";
import {
  CP_CATALOG_SYNC_QUEUE,
  CP_CATALOG_SYNC_CRON,
} from "./workers/cp-catalog-sync.js";
import {
  CP_PROJECT_SYNC_QUEUE,
  CP_PROJECT_SYNC_CRON,
} from "./workers/cp-project-sync.js";
import {
  CP_ENTITLEMENT_SYNC_QUEUE,
  CP_ENTITLEMENT_SYNC_CRON,
} from "./workers/cp-entitlement-sync.js";
import {
  ONBOARDING_MILESTONES_QUEUE,
  ONBOARDING_MILESTONES_CRON,
} from "./workers/onboarding-milestones.js";
import {
  TOOL_DEMAND_FORWARD_QUEUE,
  TOOL_DEMAND_FORWARD_CRON,
} from "./workers/tool-demand-forward.js";
import {
  PAGERANK_CENTRALITY_QUEUE,
  PAGERANK_CENTRALITY_CRON,
} from "./workers/pagerank-centrality.js";
import {
  POD_HYGIENE_NEAR_DUP_QUEUE,
  POD_HYGIENE_NEAR_DUP_CRON,
} from "./workers/pod-hygiene-near-dup.js";
import {
  GOVERNANCE_TIGHTEN_SCAN_QUEUE,
  GOVERNANCE_TIGHTEN_SCAN_CRON,
} from "./workers/governance-tighten-cron.js";
import {
  PROMPT_QUALITY_SCAN_QUEUE,
  PROMPT_QUALITY_SCAN_CRON,
} from "./workers/prompt-quality-cron.js";
import {
  BLOCKED_SLOT_RECURRENCE_QUEUE,
  BLOCKED_SLOT_RECURRENCE_CRON,
} from "./workers/blocked-slot-recurrence-scanner.js";
import {
  REPEAT_PAST_DUE_SCAN_QUEUE,
  REPEAT_PAST_DUE_SCAN_CRON,
} from "./workers/repeat-next.js";
import {
  PLAYBOOK_LESSONS_QUEUE,
  PLAYBOOK_LESSONS_CRON,
} from "./workers/playbook-lessons-scanner.js";
import {
  STRUCTURE_GUIDELINE_SCAN_QUEUE,
  STRUCTURE_GUIDELINE_SCAN_CRON,
} from "./workers/structure-guideline-scanner.js";
import {
  LIBRARIAN_ARCHIVER_QUEUE,
  LIBRARIAN_ARCHIVER_CRON,
} from "./workers/librarian-archiver.js";
import {
  POD_HYGIENE_CLEANUP_PACK_QUEUE,
  POD_HYGIENE_CLEANUP_PACK_CRON,
} from "./workers/pod-hygiene-cleanup-pack-cron.js";
import {
  AUTOMATION_RUN_REAPER_QUEUE,
  AUTOMATION_RUN_REAPER_CRON,
} from "./workers/automation-run-reaper.js";
import {
  FOCUS_SESSION_REAPER_QUEUE,
  FOCUS_SESSION_REAPER_CRON,
} from "./workers/focus-session-reaper.js";
import {
  PLAYBOOK_RUN_REAPER_QUEUE,
  PLAYBOOK_RUN_REAPER_CRON,
} from "./workers/playbook-run-reaper.js";
import {
  SESSION_TITLER_QUEUE,
  SESSION_TITLER_CRON,
} from "./workers/session-titler.js";
import {
  SESSION_RECALL_SWEEP_QUEUE,
  SESSION_RECALL_SWEEP_CRON,
} from "./workers/session-recall-worker.js";
import {
  CHAT_TURN_REAPER_QUEUE,
  CHAT_TURN_REAPER_CRON,
} from "./workers/chat-turn-reaper.js";
import {
  DOCUMENT_PASSAGES_SWEEP_QUEUE,
  DOCUMENT_PASSAGES_SWEEP_CRON,
} from "./workers/document-passages.js";
import {
  LIFECYCLE_TRANSITION_SWEEPER_QUEUE,
  LIFECYCLE_TRANSITION_SWEEPER_CRON,
} from "./workers/lifecycle-transition-sweeper.js";
import {
  INBOUND_DELIVERY_SWEEPER_QUEUE,
  INBOUND_DELIVERY_SWEEPER_CRON,
} from "./workers/inbound-delivery-sweeper.js";
import { HOLD_RESUME_QUEUE } from "./workers/hold-resume.js";
import { WAITS_QUEUE, WAITS_TICK_CRON } from "./workers/waits.js";
import {
  NEEDS_YOU_PROJECTION_QUEUE,
  NEEDS_YOU_SHADOW_CRON,
  NEEDS_YOU_SHADOW_TICK,
} from "./workers/needs-you-projection.js";
import {
  STATUS_WATCHER_QUEUE,
  STATUS_WATCHER_CRON,
} from "./workers/status-watcher-cron.js";
import { EVENT_END_CRON_QUEUE } from "./workers/event-end-cron.js";
import {
  INTERACTION_SWEEP_QUEUE,
  INTERACTION_SWEEP_CRON,
} from "./workers/interaction-note.js";
import {
  EXTERNAL_AGENT_POLL_QUEUE,
  EXTERNAL_AGENT_POLL_CRON,
} from "./workers/external-agent-poll.js";
import {
  COMPUTE_LEASE_SWEEPER_QUEUE,
  COMPUTE_LEASE_SWEEPER_CRON,
} from "./workers/compute-lease-sweeper.js";
import { FEDERATION_RECEIPT_CLEANUP_QUEUE } from "./workers/federation-receipt-cleanup.js";
import {
  API_USAGE_RETENTION_CRON,
  API_USAGE_RETENTION_QUEUE,
} from "./workers/api-usage-retention.js";
import {
  FRAME_READ_LOG_RETENTION_CRON,
  FRAME_READ_LOG_RETENTION_QUEUE,
} from "./workers/frame-read-log-retention.js";
import {
  PERF_RETENTION_CRON,
  PERF_RETENTION_QUEUE,
  PERF_SNAPSHOT_CRON,
  PERF_SNAPSHOT_QUEUE,
} from "./workers/perf-snapshot.js";
import {
  WRITE_RECEIPTS_RETENTION_CRON,
  WRITE_RECEIPTS_RETENTION_QUEUE,
} from "./workers/write-receipts-retention.js";
import {
  PUSH_DEVICE_SWEEP_QUEUE,
  PUSH_DEVICE_SWEEP_CRON,
} from "./workers/push-devices.js";
import {
  CONTEXT_CARD_REFRESH_QUEUE,
  CONTEXT_CARD_REFRESH_CRON,
} from "./workers/context-card-refresh.js";
import {
  FIREFLIES_BACKFILL_CRON_QUEUE,
  FIREFLIES_BACKFILL_CRON,
} from "./workers/fireflies-worker.js";
import {
  DEGRADED_CAPTURE_SWEEP_QUEUE,
  DEGRADED_CAPTURE_SWEEP_CRON,
} from "./workers/degraded-capture-sweep.js";
import {
  MESSAGING_WEBHOOK_ENSURE_QUEUE,
  MESSAGING_WEBHOOK_ENSURE_CRON,
  LINKEDIN_REACH_SWEEP_QUEUE,
  LINKEDIN_REACH_SWEEP_CRON,
} from "./workers/messaging-sync.js";
import {
  CONNECTION_SYNC_RUN_QUEUE,
  CONNECTION_SYNC_CRON,
} from "./workers/connection-sync-run.js";
import {
  LIBRARY_LIGHT_READ_SWEEP_QUEUE,
  LIBRARY_LIGHT_READ_SWEEP_CRON,
} from "./workers/library-light-read-worker.js";
import {
  LIBRARY_KEEP_ALIVE_QUEUE,
  LIBRARY_KEEP_ALIVE_CRON,
} from "./workers/library-keep-alive-worker.js";
import {
  MORNING_BRIEF_QUEUE,
  MORNING_BRIEF_CRON,
} from "./workers/morning-brief-worker.js";
import {
  POD_HEALTH_QUEUE,
  POD_HEALTH_CRON,
} from "./workers/pod-health-worker.js";
import {
  HEALTH_METRICS_QUEUE,
  HEALTH_METRICS_CRON,
} from "./workers/health-metrics-worker.js";
import {
  PRESENCE_CHALLENGE_SWEEP_QUEUE,
  PRESENCE_CHALLENGE_SWEEP_CRON,
} from "./workers/presence-challenge-sweep.js";

const logger = createLogger({ module: "cron-scheduler" });

/**
 * One broken schedule (e.g. a queue missing from ALL_QUEUES — pg-boss v10 FK)
 * must never abort the whole registrar: before this guard, cal-backfill-cron's
 * missing queue silently unregistered EVERY cron declared after it (found live
 * 2026-07-12 — cp-catalog-sync and friends never ran). Log loud, keep going.
 */
async function scheduleSafe(
  boss: {
    schedule: (
      n: string,
      c: string,
      d: object,
      o?: PgBoss.ScheduleOptions
    ) => Promise<unknown>;
  },
  name: string,
  cron: string,
  data: object = {},
  options?: PgBoss.ScheduleOptions
): Promise<void> {
  try {
    await (options
      ? boss.schedule(name, cron, data, options)
      : boss.schedule(name, cron, data));
  } catch (err) {
    logger.error(
      { err, queue: name },
      "Cron schedule registration FAILED — skipping this cron (is the queue in ALL_QUEUES?)"
    );
  }
}

async function sendSafe(
  boss: { send: (n: string, d: object) => Promise<unknown> },
  name: string,
  data: object = {}
): Promise<void> {
  try {
    await boss.send(name, data);
  } catch (err) {
    logger.error(
      { err, queue: name },
      "Startup enqueue FAILED — skipping (is the queue in ALL_QUEUES?)"
    );
  }
}

/**
 * Register all cron schedules with pg-boss.
 * Call once after boss.start().
 */
export async function registerCronSchedules(): Promise<void> {
  const boss = getBoss();

  // Document auto-save (every 30 minutes)
  await scheduleSafe(boss, "doc-autosave", "*/30 * * * *", {});
  logger.info("Registered cron: doc-autosave (every 30min)");

  // Whiteboard auto-save (every 30 minutes)
  await scheduleSafe(boss, "whiteboard-autosave", "*/30 * * * *", {});
  logger.info("Registered cron: whiteboard-autosave (every 30min)");

  // Search bulk-index catch-up (every 5 minutes).
  // Individual items are indexed immediately via indexNow(); this cron only flushes
  // items that were queued as fallback when Typesense was temporarily unavailable.
  await scheduleSafe(boss, "search-bulk-index", "*/5 * * * *", {});
  logger.info("Registered cron: search-bulk-index (every 5min, catch-up only)");

  // Intelligence service health checks (every 2 minutes)
  await scheduleSafe(boss, "intelligence-health-check", "*/2 * * * *", {});
  logger.info("Registered cron: intelligence-health-check (every 2min)");

  // API key rotation check (daily at 04:00 UTC — flags agent hub keys whose
  // rotation_scheduled_at has passed; flag-only, no auto-rotation)
  await scheduleSafe(boss, "api-key-rotation-check", "0 4 * * *", {});
  logger.info("Registered cron: api-key-rotation-check (daily at 04:00 UTC)");

  // Automation cron scheduler (every 1 minute — checks due cron-triggered automations)
  await scheduleSafe(boss, "automation-cron-scheduler", "* * * * *", {});
  logger.info("Registered cron: automation-cron-scheduler (every 1min)");

  // Automation run reaper (every ~5min — finalizes stale "running" automation
  // runs orphaned by a setup-window throw or worker death; delay-suspended exempt)
  await scheduleSafe(
    boss,
    AUTOMATION_RUN_REAPER_QUEUE,
    AUTOMATION_RUN_REAPER_CRON,
    {}
  );
  logger.info("Registered cron: automation-run-reaper (every 5min)");

  // Focus session reaper (every hour — marks active/paused focus_sessions with
  // no updatedAt activity for REAPER_STALE_HOURS as 'stale'; non-destructive)
  await scheduleSafe(
    boss,
    FOCUS_SESSION_REAPER_QUEUE,
    FOCUS_SESSION_REAPER_CRON,
    {}
  );
  logger.info("Registered cron: focus-session-reaper (every hour)");

  // Library light read sweep (hourly — re-enqueues Library items not read yet
  // or held over budget; "over budget" is read later, never dropped)
  await scheduleSafe(
    boss,
    LIBRARY_LIGHT_READ_SWEEP_QUEUE,
    LIBRARY_LIGHT_READ_SWEEP_CRON,
    {}
  );
  logger.info("Registered cron: library-light-read-sweep (hourly)");

  // Library keep-alive (daily at 04:23 UTC — quiet auto-archive, the weekly
  // "Build one group" suggestion, resurfacing; a pod setting turns it off)
  await scheduleSafe(
    boss,
    LIBRARY_KEEP_ALIVE_QUEUE,
    LIBRARY_KEEP_ALIVE_CRON,
    {}
  );
  logger.info("Registered cron: library-keep-alive (daily at 4:23 AM UTC)");

  // Morning brief (every 15 min — each person is due within the hour after
  // their own brief time, read from their proactive settings)
  await scheduleSafe(boss, MORNING_BRIEF_QUEUE, MORNING_BRIEF_CRON, {});
  logger.info("Registered cron: morning-brief (every 15min)");

  // Pod health check (every 2 min — the host's resource readings and the
  // pod's own numbers against the alert thresholds; handler slot, IoC)
  await scheduleSafe(boss, POD_HEALTH_QUEUE, POD_HEALTH_CRON, {});
  logger.info("Registered cron: pod-health-check (every 2min)");

  // Pod health metrics (every 15 min — the due registered metrics, stored in
  // health_snapshots for diagnose work/reactions; handler slot, IoC)
  await scheduleSafe(boss, HEALTH_METRICS_QUEUE, HEALTH_METRICS_CRON, {});
  logger.info("Registered cron: health-metrics-tick (every 15min)");

  // Presence challenge sweep (hourly at :17 — deletes the proof-of-presence
  // challenges that expired more than a day ago)
  await scheduleSafe(
    boss,
    PRESENCE_CHALLENGE_SWEEP_QUEUE,
    PRESENCE_CHALLENGE_SWEEP_CRON,
    {}
  );
  logger.info("Registered cron: presence-challenge-sweep (hourly)");

  // Session titler (every 10min — derived names for untitled runs/captures, one
  // generated name per unnamed work session/receipt, one outcome-aware rename
  // at close; never touches a human- or agent-chosen title)
  await scheduleSafe(boss, SESSION_TITLER_QUEUE, SESSION_TITLER_CRON, {});
  logger.info("Registered cron: session-titler (every 10min)");

  // Session recall sweep (every 2min — recalls captures/notes for any open
  // session started in the last 6h that has no recall marker yet, whichever
  // door started it; retries a FAILED recall, never an empty one)
  await scheduleSafe(
    boss,
    SESSION_RECALL_SWEEP_QUEUE,
    SESSION_RECALL_SWEEP_CRON,
    {}
  );
  logger.info("Registered cron: session-recall-sweep (every 2min)");

  // Document passages sweep (every 15min — re-queues the passage build of any
  // document whose passages were cut from an older content revision, so an
  // edit whose event was missed self-heals; never-built documents are the
  // backfill script's)
  await scheduleSafe(
    boss,
    DOCUMENT_PASSAGES_SWEEP_QUEUE,
    DOCUMENT_PASSAGES_SWEEP_CRON,
    {}
  );
  logger.info("Registered cron: document-passages-sweep (every 15min)");

  // Playbook run reaper (every ~30min — force-fails playbook_runs stuck
  // 'running' past PLAYBOOK_RUN_REAPER_STALE_HOURS whose session went quiet;
  // orphaned by worker death or an external agent that never captured back)
  await scheduleSafe(
    boss,
    PLAYBOOK_RUN_REAPER_QUEUE,
    PLAYBOOK_RUN_REAPER_CRON,
    {}
  );
  logger.info("Registered cron: playbook-run-reaper (every 5min)");

  // Chat turn reaper (every ~15min — fails chat_turns stuck in "running" past
  // default 30 min, CHAT_TURN_STUCK_HOURS overrides; process-crash mid-stream failsafe)
  await scheduleSafe(boss, CHAT_TURN_REAPER_QUEUE, CHAT_TURN_REAPER_CRON, {});
  logger.info("Registered cron: chat-turn-reaper (every 15min)");

  // Lifecycle transition sweeper (every minute — delivers owed transition
  // events left by a failed inline dispatch; review D8)
  await scheduleSafe(
    boss,
    LIFECYCLE_TRANSITION_SWEEPER_QUEUE,
    LIFECYCLE_TRANSITION_SWEEPER_CRON,
    {}
  );
  logger.info("Registered cron: lifecycle-transition-sweeper (every minute)");
  // And once at boot: an owed event left by a process that died mid-dispatch
  // is delivered without waiting for the first tick.
  await sendSafe(boss, LIFECYCLE_TRANSITION_SWEEPER_QUEUE, {});

  // Inbound delivery sweeper (every minute — delivers the inbound webhooks the
  // door stored but could not hand to the queue; pipeline-health W1). Once at
  // boot too: a delivery left by a process that died mid-request goes out
  // without waiting for the first tick.
  await scheduleSafe(
    boss,
    INBOUND_DELIVERY_SWEEPER_QUEUE,
    INBOUND_DELIVERY_SWEEPER_CRON,
    {}
  );
  logger.info("Registered cron: inbound-delivery-sweeper (every minute)");
  await sendSafe(boss, INBOUND_DELIVERY_SWEEPER_QUEUE, {});

  // Hold resume has NO schedule of its own (push plan D4: its duplicate run
  // is retired). The schedule it had since status-flow W4 outlives this
  // code in pg-boss's table, so it is dropped here, at every boot.
  try {
    await boss.unschedule(HOLD_RESUME_QUEUE);
  } catch (err) {
    logger.warn({ err }, "hold-resume: its old schedule was not dropped");
  }

  // THE ONE SWEEPER (every 5 minutes — a Wait whose date came fires, one
  // whose lapse came lapses, every waiting Wait on a fact is evaluated, and
  // the holds no Wait serves are swept: a safety net under the reactions, which
  // judge news when it lands; push plan step 7). Once at boot: the backfill
  // gives every live hold its Wait (idempotent; counted before and after in
  // its log line).
  await scheduleSafe(boss, WAITS_QUEUE, WAITS_TICK_CRON, {});
  logger.info("Registered cron: waits (the one sweeper, every 5 minutes)");
  await sendSafe(boss, WAITS_QUEUE, { backfill: true });

  // Needs-you shadow (every 5 minutes, one at a time): while the pod setting
  // `needsYouProjection` is on, backfill once, then sweep the sessions that
  // move without a fact and compare the table with today's read. Off: one
  // settings read.
  await scheduleSafe(
    boss,
    NEEDS_YOU_PROJECTION_QUEUE,
    NEEDS_YOU_SHADOW_CRON,
    NEEDS_YOU_SHADOW_TICK,
    {
      singletonKey: "needs-you-shadow-tick",
      singletonSeconds: 300,
      // The one-time backfill walks every session.
      expireInMinutes: 60,
    }
  );
  logger.info("Registered cron: needs-you-shadow (every 5min)");

  // Status watcher (hourly — what is late, close to its date, stuck in its
  // step, or paused past its review date is raised once per episode, and its
  // owner told; status-flow W6). The api-side runner fills the IoC slot.
  await scheduleSafe(boss, STATUS_WATCHER_QUEUE, STATUS_WATCHER_CRON, {});
  logger.info("Registered cron: status-watcher (hourly)");

  // Interaction sweep (daily — a meeting linked before it happened becomes
  // an interaction once its date has passed; CRM recall C-W2)
  await scheduleSafe(boss, INTERACTION_SWEEP_QUEUE, INTERACTION_SWEEP_CRON, {});
  logger.info("Registered cron: interaction-sweep (daily at 03:40 UTC)");

  // Pod hygiene near-dup scan (daily at 3:15 AM UTC).
  // Files PENDING entity merge proposals only; never auto-merges.
  await scheduleSafe(
    boss,
    POD_HYGIENE_NEAR_DUP_QUEUE,
    POD_HYGIENE_NEAR_DUP_CRON,
    {}
  );
  logger.info(
    "Registered cron: pod-hygiene.near-dup-scan (daily at 3:15 AM UTC)"
  );

  // Governance tighten scan (daily at 3:35 AM UTC). It also pauses an earned
  // grant whose receipts were undone twice in 30 days (backstop to the undo).
  // The tighten recommender was reachable only through a pod-admin verb; files
  // PENDING governance.tighten_lane / governance.advisory proposals only.
  await scheduleSafe(
    boss,
    GOVERNANCE_TIGHTEN_SCAN_QUEUE,
    GOVERNANCE_TIGHTEN_SCAN_CRON,
    {}
  );
  logger.info(
    "Registered cron: governance.tighten-scan (daily at 3:35 AM UTC)"
  );

  // Prompt-version quality scan (daily at 3:40 AM UTC). Notifies pod admins
  // once when a newer intake prompt version is rejected clearly more often.
  await scheduleSafe(
    boss,
    PROMPT_QUALITY_SCAN_QUEUE,
    PROMPT_QUALITY_SCAN_CRON,
    {}
  );
  logger.info(
    "Registered cron: intake.prompt-quality-scan (daily at 3:40 AM UTC)"
  );

  // Blocked-slot recurrence scanner (daily at 3:50 AM UTC — after the
  // librarian archiver at 3:45). Files PENDING governance.work_guideline
  // proposals only; the guideline itself is only ever created by a human
  // approving one.
  await scheduleSafe(
    boss,
    BLOCKED_SLOT_RECURRENCE_QUEUE,
    BLOCKED_SLOT_RECURRENCE_CRON,
    {}
  );
  logger.info(
    "Registered cron: blocked-slot.recurrence-scan (daily at 3:50 AM UTC)"
  );

  // Recurring items: the hourly past-due sweep (at :07). A bounded read of
  // the dated index; each late item through the one next-item door.
  await scheduleSafe(
    boss,
    REPEAT_PAST_DUE_SCAN_QUEUE,
    REPEAT_PAST_DUE_SCAN_CRON,
    {}
  );
  logger.info("Registered cron: repeat.past-due-scan (hourly at :07)");

  // Structure-guideline scanner (daily at 3:55 AM UTC — after the blocked-slot
  // scanner). Files PENDING governance.structure_guideline proposals from
  // repeated reasoned extraction rejects; a guideline is only ever written by a
  // human approving one.
  await scheduleSafe(
    boss,
    STRUCTURE_GUIDELINE_SCAN_QUEUE,
    STRUCTURE_GUIDELINE_SCAN_CRON,
    {}
  );
  logger.info(
    "Registered cron: structure-guideline.scan (daily at 3:55 AM UTC)"
  );

  // Playbook lessons scanner (weekly, Mondays 04:10 UTC — after the two daily
  // guideline scanners). Files ONE PENDING playbook/update proposal per
  // playbook, REPLACING stages[].lessons with the IS-reconciled list; never
  // writes a playbook.
  await scheduleSafe(boss, PLAYBOOK_LESSONS_QUEUE, PLAYBOOK_LESSONS_CRON, {});
  logger.info(
    "Registered cron: playbook-lessons.scan (weekly, Mondays at 4:10 AM UTC)"
  );

  // Librarian project archiver (daily at 3:45 AM UTC — after near-dup at 3:15).
  // Proposes archival of stale 0-gravity active projects; never auto-archives.
  await scheduleSafe(
    boss,
    LIBRARIAN_ARCHIVER_QUEUE,
    LIBRARIAN_ARCHIVER_CRON,
    {}
  );
  logger.info(
    "Registered cron: librarian.project-archiver (daily at 3:45 AM UTC)"
  );

  // Pod hygiene cleanup pack — the pod's janitor (W-B4, founder Q-B4: weekly,
  // Mondays 04:20 UTC, so its one "tidy your pod" row is in the person's
  // Monday brief before the 06:00 night shift). Relay renders a pack's items
  // with a per-item "Leave out" (`ItemPackReview`, `proposals.rejectItem`).
  // Pinned by `__tripwires__/cleanup-pack-cron-weekly.tripwire.test.ts`.
  await scheduleSafe(
    boss,
    POD_HYGIENE_CLEANUP_PACK_QUEUE,
    POD_HYGIENE_CLEANUP_PACK_CRON,
    {}
  );
  logger.info(
    "Registered cron: pod-hygiene.cleanup-pack (weekly, Mondays at 4:20 AM UTC)"
  );

  // Notification cleanup (daily at 2:00 AM UTC — expires/deletes old notifications)
  await scheduleSafe(boss, "notification-cleanup", "0 2 * * *", {});
  logger.info("Registered cron: notification-cleanup (daily at 2:00 AM UTC)");

  // Federation receipts are short-lived and single-use. Remove only receipts
  // already past expiry; the indexed predicate keeps this maintenance bounded.
  await scheduleSafe(boss, FEDERATION_RECEIPT_CLEANUP_QUEUE, "15 2 * * *", {});
  logger.info(
    "Registered cron: federation-receipt-cleanup (daily at 2:15 AM UTC)"
  );

  // API usage telemetry keeps 30 days (api_usage_buckets, 0364).
  await scheduleSafe(
    boss,
    API_USAGE_RETENTION_QUEUE,
    API_USAGE_RETENTION_CRON,
    {}
  );
  logger.info("Registered cron: api-usage-retention (daily at 2:25 AM UTC)");

  // Frame read log keeps 30 days (frame_read_log, 0456; read by surfaces.inspect).
  await scheduleSafe(
    boss,
    FRAME_READ_LOG_RETENTION_QUEUE,
    FRAME_READ_LOG_RETENTION_CRON,
    {}
  );
  logger.info(
    "Registered cron: frame-read-log-retention (daily at 2:35 AM UTC)"
  );

  // Perf report (0570): the pod measures its own statements every 10 min
  // (22 Dec 2026: finding why Postgres ran at 4/4 cores took root SSH), and
  // keeps 30 days of intervals and MCP tool buckets.
  await scheduleSafe(boss, PERF_SNAPSHOT_QUEUE, PERF_SNAPSHOT_CRON, {});
  logger.info("Registered cron: perf-snapshot (every 10 min)");
  await scheduleSafe(boss, PERF_RETENTION_QUEUE, PERF_RETENTION_CRON, {});
  logger.info("Registered cron: perf-retention (daily at 2:45 AM UTC)");

  // Write receipts keep 24 hours (write_receipts, 0531): hourly, in batches.
  await scheduleSafe(
    boss,
    WRITE_RECEIPTS_RETENTION_QUEUE,
    WRITE_RECEIPTS_RETENTION_CRON,
    {}
  );
  logger.info("Registered cron: write-receipts-retention (hourly at :43)");

  // Phones unused for 90 days stop getting pushes (daily at 2:50 AM UTC).
  await scheduleSafe(boss, PUSH_DEVICE_SWEEP_QUEUE, PUSH_DEVICE_SWEEP_CRON, {});
  logger.info("Registered cron: push-device-sweep (daily at 2:50 AM UTC)");

  // Feed scheduler (every minute — checks for due feeds and enqueues execution jobs)
  await scheduleSafe(boss, "feed-scheduler", "* * * * *", {});
  logger.info("Registered cron: feed-scheduler (every 1min)");

  // Pod-to-pod replication — event log (catch-up + cursor maintenance; realtime hook is primary path)
  await scheduleSafe(boss, "sync-push", "* * * * *", {});
  logger.info("Registered cron: sync-push (every 1min)");
  await scheduleSafe(boss, "sync-pull", "* * * * *", {});
  logger.info("Registered cron: sync-pull (every 1min)");

  // Non-event payloads (large file blobs; less frequent)
  await scheduleSafe(boss, "sync-push-files", "*/10 * * * *", {});
  logger.info("Registered cron: sync-push-files (every 10min)");
  await scheduleSafe(boss, "sync-push-supplementary", "*/5 * * * *", {});
  logger.info("Registered cron: sync-push-supplementary (every 5min)");

  // CRM daily digest (daily at 08:55 UTC — fires just before most workdays start)
  // Only runs if at least one user has connected messaging accounts.
  await scheduleSafe(boss, "crm-daily-digest", "55 8 * * *", {});
  logger.info("Registered cron: crm-daily-digest (daily at 08:55 UTC)");

  // Mail feed (every 2 hours — the cron worker invokes the api-side mail-feed
  // runner in-process (IoC slot) to fetch + triage Gmail and post relevant
  // emails to the Discord-bound channel). No-ops unless the pod's Discord tool
  // has mailFeed.enabled.
  await scheduleSafe(boss, "mail-feed-cron", "0 */2 * * *", {});
  logger.info("Registered cron: mail-feed-cron (every 2h)");

  // Cal.com backfill (every 30min) — lists upcoming bookings and captures any not
  // yet seen (safety net for the inbound webhook). No-ops unless the cal_com tool
  // has calcom.backfill.enabled.
  await scheduleSafe(boss, "cal-backfill-cron", "*/30 * * * *", {});
  logger.info("Registered cron: cal-backfill-cron (every 30min)");

  // Degraded-capture sweep (every 30min) — text captures saved raw while the
  // AI was unavailable or over quota are structured once it answers again,
  // capped per run and per day. No-ops when there is nothing degraded.
  await scheduleSafe(
    boss,
    DEGRADED_CAPTURE_SWEEP_QUEUE,
    DEGRADED_CAPTURE_SWEEP_CRON,
    {}
  );
  logger.info("Registered cron: degraded-capture-sweep (every 30min)");

  // Fireflies backfill (every 30min) — re-ingests any completed transcript whose
  // completion webhook was missed (safety net for the inbound webhook). No-ops
  // unless the fireflies tool has fireflies.backfill.enabled.
  await scheduleSafe(
    boss,
    FIREFLIES_BACKFILL_CRON_QUEUE,
    FIREFLIES_BACKFILL_CRON,
    {}
  );
  logger.info("Registered cron: fireflies-backfill-cron (every 30min)");

  // Messaging webhook self-registration (hourly) — the pod's endpoint stays
  // registered for every event it handles; its health feeds service-config.
  await scheduleSafe(
    boss,
    MESSAGING_WEBHOOK_ENSURE_QUEUE,
    MESSAGING_WEBHOOK_ENSURE_CRON,
    {}
  );
  logger.info("Registered cron: messaging-webhook-ensure (hourly)");

  // A person's LinkedIn reach (daily): the requests sent and still waiting
  // mark their people pending; a request pending 21 days is ignored.
  await scheduleSafe(
    boss,
    LINKEDIN_REACH_SWEEP_QUEUE,
    LINKEDIN_REACH_SWEEP_CRON,
    {}
  );
  logger.info("Registered cron: linkedin-reach-sweep (daily)");

  // Event sync (every 6 hours — the cron worker invokes the api-side runner
  // in-process (IoC slot) which mirrors upcoming Synap events + Stellar
  // deadlines into native Discord scheduled events; Google Calendar events are
  // already Synap `event` entities via the connection sync below). No-ops
  // unless the pod's Discord tool has eventSync.enabled.
  await scheduleSafe(boss, "event-sync-cron", "0 */6 * * *", {});
  logger.info("Registered cron: event-sync-cron (every 6h)");

  // Connection sync steady tick (every 30 min) — the scheduled job carries no
  // provider, so the runner walks every sync-enabled provider connection
  // (first run → one grouped import proposal; steady → the connection's rule).
  // One tick job per 30-min slot, however many schedulers fire it. A walk still
  // running when the next tick starts is guarded by the per-kind lease, not here.
  await scheduleSafe(
    boss,
    CONNECTION_SYNC_RUN_QUEUE,
    CONNECTION_SYNC_CRON,
    { reason: "cron" },
    { singletonKey: "connection-sync-cron", singletonSeconds: 30 * 60 }
  );
  logger.info("Registered cron: connection-sync-run (every 30min)");

  // Stale-proposal scan (every 6h — pending proposals whose target workspace the
  // owner can no longer reach get a governance.proposal_stale notification; the
  // proactive twin of the approve-time preflight). Invokes the api-side runner via
  // the registerStaleProposalRunner IoC slot.
  await scheduleSafe(boss, "stale-proposal-cron", "0 */6 * * *", {});
  logger.info("Registered cron: stale-proposal-cron (every 6h)");

  // Broken-automation scan (every 6h — automations flipped to status='error' get
  // an automation.broken notification; absence-is-invisible otherwise). Invokes
  // the api-side runner via the registerBrokenAutomationRunner IoC slot.
  await scheduleSafe(boss, "broken-automation-cron", "0 */6 * * *", {});
  logger.info("Registered cron: broken-automation-cron (every 6h)");

  // Event end (every 5 min — the cron worker invokes the api-side event-end
  // runner in-process (IoC slot) which flips focus sessions bound to an event
  // whose endDate just crossed into their `post` stage, triggering the recap).
  // Idempotent via a systemData.eventEndFired stamp on the event entity.
  await scheduleSafe(boss, EVENT_END_CRON_QUEUE, "*/5 * * * *", {});
  logger.info("Registered cron: event-end-cron (every 5min)");

  // External agent status poll (every 2 min) — the api-side poller reads each
  // live dispatched run's binding `status` verb; one post per state change.
  await scheduleSafe(
    boss,
    EXTERNAL_AGENT_POLL_QUEUE,
    EXTERNAL_AGENT_POLL_CRON,
    {},
    { singletonKey: "external-agent-poll", singletonSeconds: 120 }
  );
  logger.info("Registered cron: external-agent-poll (every 2min)");

  // Compute lease sweeper (every 5 min, one at a time) — the api-side sweeper
  // destroys each compute machine past its time to live (plan a640c5bb B3).
  await scheduleSafe(
    boss,
    COMPUTE_LEASE_SWEEPER_QUEUE,
    COMPUTE_LEASE_SWEEPER_CRON,
    {},
    { singletonKey: "compute-lease-sweeper", singletonSeconds: 300 }
  );
  logger.info("Registered cron: compute-lease-sweeper (every 5min)");

  // Memory decay (daily at 03:30 UTC — applies Ebbinghaus decay to knowledge_facts)
  await scheduleSafe(boss, "memory-decay", "30 3 * * *", {});
  logger.info("Registered cron: memory-decay (daily at 03:30 UTC)");

  // CP catalog sync — refresh the pod-local cp_catalog_cache (all four
  // marketplace kinds) every 10 minutes, AND once now on startup. This is the
  // sole catalog-cache sync: the older capability-template-sync (which filled the
  // now-retired capability_template_cache) was cut over to this (P2.4-B). The
  // catalog read path serves from this cache, so it never blocks on a slow/down CP.
  await scheduleSafe(boss, CP_CATALOG_SYNC_QUEUE, CP_CATALOG_SYNC_CRON, {});
  logger.info("Registered cron: cp-catalog-sync (every 10min)");
  await sendSafe(boss, CP_CATALOG_SYNC_QUEUE, {});
  logger.info("Enqueued startup run: cp-catalog-sync");

  // Tool demand forwarding — daily; applied demand writes also enqueue it.
  await scheduleSafe(
    boss,
    TOOL_DEMAND_FORWARD_QUEUE,
    TOOL_DEMAND_FORWARD_CRON,
    {}
  );
  logger.info("Registered cron: tool-demand-forward (daily at 04:17 UTC)");

  // CP project directory sync — announce the pod's full project list to the
  // Control Plane every 30 minutes (reconcile), AND once now on startup so a
  // freshly provisioned pod appears in the directory without waiting. Project
  // CRUD additionally enqueues one-off runs via the repository trigger (see
  // workers/index.ts). No-ops when the pod has no CP config (self-hosted).
  await scheduleSafe(boss, CP_PROJECT_SYNC_QUEUE, CP_PROJECT_SYNC_CRON, {});
  logger.info("Registered cron: cp-project-sync (every 30min)");
  await sendSafe(boss, CP_PROJECT_SYNC_QUEUE, {});
  logger.info("Enqueued startup run: cp-project-sync");

  // CP sync — pull this pod's tier and trial, and its AI availability, from
  // its Control Plane every 15 minutes (the AI one every 3 while a hold waits
  // on AI), AND both once now so a freshly registered pod enforces its plan
  // without waiting. No-ops when the pod has no CP link (self-hosted).
  await scheduleSafe(
    boss,
    CP_ENTITLEMENT_SYNC_QUEUE,
    CP_ENTITLEMENT_SYNC_CRON,
    {}
  );
  logger.info("Registered cron: cp-entitlement-sync (a tick every 3min)");
  await sendSafe(boss, CP_ENTITLEMENT_SYNC_QUEUE, { force: true });
  logger.info("Enqueued startup run: cp-entitlement-sync");

  // Onboarding milestones (plan §5, A9): send the start's milestone ids and
  // times to the CP every 15 minutes, and once now. No-ops on a self-hosted
  // pod, with sharing switched off, or when nothing changed.
  await scheduleSafe(
    boss,
    ONBOARDING_MILESTONES_QUEUE,
    ONBOARDING_MILESTONES_CRON,
    {}
  );
  logger.info("Registered cron: onboarding-milestones (every 15min)");
  await sendSafe(boss, ONBOARDING_MILESTONES_QUEUE, {});
  logger.info("Enqueued startup run: onboarding-milestones");

  // PageRank centrality (every 6h + one startup run so a cold pod populates
  // entity_centrality without waiting for the first tick — this is also the
  // "devplane re-seed"-style on-demand trigger: boss.send(PAGERANK_CENTRALITY_QUEUE)).
  await scheduleSafe(
    boss,
    PAGERANK_CENTRALITY_QUEUE,
    PAGERANK_CENTRALITY_CRON,
    {}
  );
  logger.info("Registered cron: pagerank-centrality (every 6h at :20)");
  await sendSafe(boss, PAGERANK_CENTRALITY_QUEUE, {});
  logger.info("Enqueued startup run: pagerank-centrality");

  // Context-card refresh (daily 06:10 UTC — enqueues a refresh_context_card
  // egress per Discord client TEAM thread so the bridge re-pins a fresh card).
  await scheduleSafe(
    boss,
    CONTEXT_CARD_REFRESH_QUEUE,
    CONTEXT_CARD_REFRESH_CRON,
    {}
  );
  logger.info("Registered cron: context-card-refresh (daily at 06:10 UTC)");

  logger.info("All cron schedules registered");
}
