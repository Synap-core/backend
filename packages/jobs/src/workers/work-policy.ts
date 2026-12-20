/**
 * How each pg-boss worker polls its queue: ONE table, applied to every
 * `boss.work()` registration by {@link applyWorkPolicy} (finding 95a2b0fb).
 *
 * WHY. pg-boss 10.4.2's worker loop (`node_modules/pg-boss/src/worker.js`)
 * fetches `batchSize` jobs (default 1), runs them, then sleeps
 * `pollingInterval - duration` (default 2 s) EVEN WHEN IT FOUND A JOB. A queue
 * therefore drains at most one job every 2 s, about 1,800 jobs an hour, however
 * fast its handler is. On the live pod (3 Dec 2026) automation-trigger-match
 * received ~2,000 jobs an hour with a 27 ms median handler: it fell 30 minutes
 * behind, and every event automation started that late.
 *
 * DRAIN. The same loop skips its sleep when the worker was notified during the
 * run (`beenNotified`, set by `boss.notifyWorker(id)`). A drained queue's
 * handler notifies its own worker when it finishes a job, so the worker fetches
 * the next one at once while there is a backlog, and sleeps its polling
 * interval only when a fetch comes back empty. Still one worker and one job at a
 * time per queue: jobs start in the order pg-boss fetches them (priority, then
 * created_on, then id), exactly as before. A failed job goes to `retry` with
 * its retry delay, so it is never re-fetched in a tight loop. `batchSize` stays
 * 1 on purpose: pg-boss completes or fails a batch as ONE unit, and every
 * handler here reads only `[job]`.
 *
 * SCHEDULED ONLY. A queue fed only by its cron schedule (or by one enqueue at
 * boot) has at most one job a minute; polling it every 2 s is ~90% of the
 * pod's idle fetches. It polls every {@link SCHEDULED_ONLY_POLLING_SECONDS}:
 * its job starts up to that much later. A queue that any code sends to on
 * demand must never be listed (pinned by work-policy.tripwire.test.ts).
 *
 * RUN LEDGER. Every handler also goes through `withRunLedger` (run-ledger.ts):
 * after its own outcome, a run of a SCHEDULED queue is written, best-effort
 * and never awaited by the job, to the scheduled jobs' run ledger (0532).
 */
import type PgBoss from "pg-boss";
import { podRunLedger, withRunLedger, type RunLedger } from "./run-ledger.js";

/** The hot event queues: drained, and polled every second when idle. */
export const DRAINED_QUEUES: ReadonlySet<string> = new Set([
  // Event → automation run. Start order follows event order (one worker).
  "automation-trigger-match",
  // The outbound webhook fan-out and its per-subscription deliveries.
  "webhook-delivery",
  // A hold whose thing moved, or one no Wait serves (sent on demand + the waits sweeper).
  "hold-resume",
  // A fact's Waits, one job each (sent on demand + the one 5-minute sweeper).
  "waits",
  // The automation walk. Still one walk at a time: a long walk holds the queue
  // as before; running walks side by side is a separate decision.
  "automation-execute",
]);

export const DRAINED_POLLING_SECONDS = 1;

/** Queues fed only by their cron schedule or a single boot-time enqueue. */
export const SCHEDULED_ONLY_QUEUES: ReadonlySet<string> = new Set([
  "api-key-rotation-check",
  "api-usage-retention",
  "automation-cron-scheduler",
  "automation-run-reaper",
  "blocked-slot.recurrence-scan",
  "broken-automation-cron",
  "cal-backfill-cron",
  "chat-turn-reaper",
  "compute-lease-sweeper",
  "context-card-refresh",
  "cp-catalog-sync",
  "cp-entitlement-sync",
  "crm-daily-digest",
  "degraded-capture-sweep",
  "doc-autosave",
  "document-passages-sweep",
  "event-end-cron",
  "event-sync-cron",
  "external-agent-poll",
  "federation-receipt-cleanup",
  "feed-scheduler",
  "fireflies-backfill-cron",
  "focus-session-reaper",
  "frame-read-log-retention",
  "governance.tighten-scan",
  "health-metrics-tick",
  "inbound-delivery-sweeper",
  "intake.prompt-quality-scan",
  "intelligence-health-check",
  "interaction-sweep",
  "librarian.project-archiver",
  "library-keep-alive",
  "library-light-read-sweep",
  "lifecycle-transition-sweeper",
  "linkedin-reach-sweep",
  "mail-feed-cron",
  "memory-decay",
  "morning-brief",
  "notification-cleanup",
  "onboarding-milestones",
  "playbook-lessons.scan",
  "playbook-run-reaper",
  "pod-health-check",
  "pod-hygiene.cleanup-pack",
  "pod-hygiene.near-dup-scan",
  "presence-challenge-sweep",
  "push-device-sweep",
  "search-bulk-index",
  "session-recall-sweep",
  "session-titler",
  "stale-proposal-cron",
  "status-watcher",
  "structure-guideline.scan",
  "sync-pull",
  "sync-push",
  "sync-push-files",
  "sync-push-supplementary",
  "whiteboard-autosave",
  "write-receipts-retention",
]);

export const SCHEDULED_ONLY_POLLING_SECONDS = 10;

export interface WorkPolicy {
  /** Fetch again at once after a job, instead of sleeping the interval. */
  drain: boolean;
  /** Merged under the registration's own options (those win). */
  options: PgBoss.WorkOptions;
}

/** The policy for one queue. A queue in neither set keeps pg-boss's defaults. */
export function workPolicyFor(name: string): WorkPolicy {
  if (DRAINED_QUEUES.has(name)) {
    return {
      drain: true,
      options: { pollingIntervalSeconds: DRAINED_POLLING_SECONDS },
    };
  }
  if (SCHEDULED_ONLY_QUEUES.has(name)) {
    return {
      drain: false,
      options: { pollingIntervalSeconds: SCHEDULED_ONLY_POLLING_SECONDS },
    };
  }
  return { drain: false, options: {} };
}

type WorkHandler = (jobs: PgBoss.Job<unknown>[]) => Promise<unknown>;
type WorkFn = (
  name: string,
  options: PgBoss.WorkOptions,
  handler: WorkHandler
) => Promise<string>;

const APPLIED = Symbol.for("synap.pgboss.workPolicy");

/**
 * Make every later `boss.work(name, [options], handler)` on this instance
 * follow {@link workPolicyFor}. Call once, before the first registration.
 * Idempotent. pg-boss 10 exposes `work` as an own property of the instance
 * (`#promoteFunctions` in src/index.js), so it is replaced in place.
 */
export function applyWorkPolicy(
  boss: PgBoss,
  ledger: RunLedger = podRunLedger(boss)
): void {
  const target = boss as unknown as Record<string | symbol, unknown>;
  if (target[APPLIED]) return;
  const original = (boss.work as unknown as WorkFn).bind(boss);

  const work = async (
    name: string,
    ...args: [WorkHandler] | [PgBoss.WorkOptions, WorkHandler]
  ): Promise<string> => {
    const [own, raw] =
      args.length === 1 ? [{}, args[0]] : [args[0] ?? {}, args[1]];
    const handler = withRunLedger(name, raw, ledger);
    const policy = workPolicyFor(name);
    const options = { ...policy.options, ...own };
    if (!policy.drain) return original(name, options, handler);

    // Wakes the loop past its sleep: the next fetch runs at once, and the
    // sleep happens only after a fetch that found nothing. A job finished
    // before `work()` returned the worker's id is owed its wake-up, delivered
    // below (notify also aborts a sleep already started).
    const worker: { id?: string; owed?: boolean } = {};
    const wake = () => {
      if (worker.id) boss.notifyWorker(worker.id);
      else worker.owed = true;
    };
    worker.id = await original(name, options, async (jobs) => {
      try {
        return await handler(jobs);
      } finally {
        wake();
      }
    });
    if (worker.owed) boss.notifyWorker(worker.id);
    return worker.id;
  };

  target.work = work;
  target[APPLIED] = true;
}
