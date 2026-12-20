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
 * run (`beenNotified`, set by `boss.notifyWorker(id)`). Every on-demand queue's
 * handler notifies its own worker when it finishes a job, so the worker fetches
 * the next one at once while there is a backlog, and sleeps its polling
 * interval only when a fetch comes back empty. Still one worker and one job at
 * a time per queue: jobs start in the order pg-boss fetches them (priority, then
 * created_on, then id), exactly as before. `batchSize` stays 1 on purpose:
 * pg-boss completes or fails a batch as ONE unit, and every handler here reads
 * only `[job]`.
 *
 * ARRIVAL IS PUSHED (pollers plan b14ac588, step 6, D5). pg-boss 10.4.2 has no
 * notify on send, so `getBoss()` wraps every send path (events/job-arrival.ts)
 * to `pg_notify` the queue name, and {@link startArrivalWakeups} wakes that
 * queue's worker. The idle poll is therefore a 30 s safety net, not the wake.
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
import { DURATIONS } from "@synap-core/types/time";
import {
  DELAYED_WAKE_HORIZON_MS,
  PGBOSS_SCHEMA,
  startJobArrivalListener,
  type JobArrivalListenerOptions,
} from "@synap/events";
import { podRunLedger, withRunLedger, type RunLedger } from "./run-ledger.js";

/**
 * How often ANY on-demand queue polls when idle. A safety net: a job's arrival
 * wakes its worker at once ({@link startArrivalWakeups}), so this only covers a
 * lost NOTIFY, a delayed job or a retry. Every on-demand queue also drains
 * (step 6, D5): at this interval a worker that slept after each job would work
 * one job in 30 s.
 */
export const IDLE_POLLING_SECONDS = DURATIONS.jobIdleFallbackPoll.seconds;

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

/**
 * The policy for one queue. A scheduled-only queue polls slowly and never
 * drains; every other queue is woken by its jobs' arrival, drains its backlog,
 * and polls {@link IDLE_POLLING_SECONDS} when idle.
 */
export function workPolicyFor(name: string): WorkPolicy {
  if (SCHEDULED_ONLY_QUEUES.has(name)) {
    return {
      drain: false,
      options: { pollingIntervalSeconds: SCHEDULED_ONLY_POLLING_SECONDS },
    };
  }
  return {
    drain: true,
    options: { pollingIntervalSeconds: IDLE_POLLING_SECONDS },
  };
}

type WorkHandler = (jobs: PgBoss.Job<unknown>[]) => Promise<unknown>;
type WorkFn = (
  name: string,
  options: PgBoss.WorkOptions,
  handler: WorkHandler
) => Promise<string>;

const APPLIED = Symbol.for("synap.pgboss.workPolicy");
const WORKERS = Symbol.for("synap.pgboss.workersByQueue");

type Registry = Map<string, Set<string>>;

function registryOf(boss: PgBoss): Registry {
  const target = boss as unknown as Record<string | symbol, unknown>;
  return (target[WORKERS] ??= new Map()) as Registry;
}

/**
 * Wake the workers of one queue (all queues when none is named): the next
 * fetch runs at once instead of after the idle sleep. Cheap and idempotent: it
 * sets a flag, so a wake for a busy worker is one extra fetch.
 */
export function wakeQueue(boss: PgBoss, name?: string): void {
  const registry = registryOf(boss);
  const ids = name ? [registry.get(name)] : [...registry.values()];
  for (const set of ids) {
    for (const id of set ?? []) boss.notifyWorker(id);
  }
}

/**
 * LISTEN for job arrivals (pg-boss has no notify on send, D5) and wake the
 * queue's worker. Call once, after {@link applyWorkPolicy}.
 */
export async function startArrivalWakeups(
  boss: PgBoss,
  source?: JobArrivalListenerOptions["source"]
) {
  return startJobArrivalListener({
    source,
    wake: (queue) => wakeQueue(boss, queue),
    wakeAll: () => wakeQueue(boss),
  });
}

/**
 * A failed job goes to `retry` with a start_after that pg-boss computes (retry
 * delay, with backoff and jitter, plans.js `failJobs`): 5-10 s the first time,
 * longer after. pg-boss records the failure AFTER the handler throws, so the
 * wake reads the row: the soonest retry of this queue, as seconds from the
 * database's own now(), and wakes the worker then. Past the horizon, or when
 * the read fails, the idle poll is the floor.
 */
async function wakeAtRetryDue(boss: PgBoss, name: string, wake: () => void) {
  try {
    const db = boss.getDb() as unknown as {
      executeSql(
        sql: string,
        values: unknown[]
      ): Promise<{ rows: { seconds: string | number | null }[] }>;
    };
    const { rows } = await db.executeSql(
      `SELECT extract(epoch FROM (min(start_after) - now())) AS seconds
         FROM ${PGBOSS_SCHEMA}.job WHERE name = $1 AND state = 'retry'`,
      [name]
    );
    const seconds = Number(rows[0]?.seconds);
    if (!Number.isFinite(seconds)) return;
    const ms = Math.max(0, seconds * 1000) + 100;
    if (ms <= DELAYED_WAKE_HORIZON_MS) setTimeout(wake, ms).unref?.();
  } catch {
    // The idle poll is the floor.
  }
}

/** pg-boss records a failure just after the handler throws; read it after. */
const RETRY_READ_DELAY_MS = 250;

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
    const register = (id: string) => {
      const registry = registryOf(boss);
      if (!registry.has(name)) registry.set(name, new Set());
      registry.get(name)!.add(id);
      return id;
    };
    if (!policy.drain) return register(await original(name, options, handler));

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
      } catch (err) {
        // The retry becomes due after its delay: wake for it then.
        setTimeout(
          () => void wakeAtRetryDue(boss, name, wake),
          RETRY_READ_DELAY_MS
        ).unref?.();
        throw err;
      } finally {
        wake();
      }
    });
    register(worker.id);
    if (worker.owed) boss.notifyWorker(worker.id);
    return worker.id;
  };

  target.work = work;
  target[APPLIED] = true;
}
