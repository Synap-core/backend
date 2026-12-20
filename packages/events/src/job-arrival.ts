/**
 * A job's ARRIVAL, pushed to the worker that owns its queue (pollers-vs-push
 * plan b14ac588, step 6, decision D5).
 *
 * D5 finding: pg-boss 10.4.2 has NO notify on send. It has `notifyWorker(id)`
 * (wakes a worker in THIS process, `manager.js`), but nothing that tells a
 * worker, least of all one in another process, that a job was inserted. So:
 *
 *  - SEND SIDE ({@link applyArrivalNotify}): the ONE wrapper. pg-boss promotes
 *    `send`, `sendAfter`, `sendThrottled`, `sendDebounced` and `insert` to own
 *    properties of the instance, and `getBoss()` builds the only instance of a
 *    process, so replacing them there covers every call site of every process
 *    (about 60 in packages/api, jobs and events) without touching one. After
 *    the insert, `pg_notify('pgboss_job_arrived', <queue name>)` is sent on the
 *    same connection the caller chose: the caller's own transaction when it
 *    passes `options.db` (NOTIFY is delivered at COMMIT, and never for a
 *    rolled-back send), else pg-boss's pool. Identical (channel, payload) pairs
 *    inside one transaction fold into one. The cron clock (pg-boss's
 *    Timekeeper calls the manager directly) is not wrapped on purpose:
 *    scheduled jobs stay time-driven (class C).
 *  - LISTEN SIDE ({@link startJobArrivalListener}): the jobs process LISTENs
 *    through the shared `NotifySource` seam of outbox-owed-listener.ts and
 *    wakes the named queue's workers. Wakes are coalesced per queue inside
 *    `debounceMs`, so a burst of sends is one wake, not one per job.
 *
 * Floor: a NOTIFY lost while no LISTEN was up, a delayed job whose sender
 * restarted, or a retry still waits for the idle poll
 * (`DURATIONS.jobIdleFallbackPoll`). Every (re)LISTEN wakes every queue once.
 * A failed notify never fails the send: the job is already inserted.
 */
import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";
import { postgresSource, type NotifySource } from "./outbox-owed-listener.js";

const logger = createLogger({ module: "job-arrival" });

/** The NOTIFY channel; the payload is the queue name. */
export const JOB_ARRIVAL_CHANNEL = "pgboss_job_arrived";

/** A delayed job's own wake timer is kept only up to this far ahead. */
const DELAYED_WAKE_HORIZON_MS = 5 * 60_000;

const APPLIED = Symbol.for("synap.pgboss.arrivalNotify");

type Executor = {
  executeSql(sql: string, values?: unknown[]): Promise<unknown>;
};
type SendOptions = { db?: Executor; startAfter?: unknown } | null | undefined;
type AnyFn = (...args: unknown[]) => Promise<unknown>;

/** Seconds (number), ISO string or Date, as pg-boss reads `startAfter`. */
export function startAfterDelayMs(
  startAfter: unknown,
  now = Date.now()
): number {
  if (startAfter instanceof Date) return startAfter.getTime() - now;
  if (typeof startAfter === "number") return startAfter * 1000;
  if (typeof startAfter === "string") {
    const at = Date.parse(startAfter);
    return Number.isNaN(at) ? 0 : at - now;
  }
  return 0;
}

export function applyArrivalNotify(boss: PgBoss): void {
  const target = boss as unknown as Record<string | symbol, unknown>;
  if (target[APPLIED]) return;

  const notify = async (name: string, db?: Executor) => {
    try {
      await (db ?? (boss.getDb() as unknown as Executor)).executeSql(
        "SELECT pg_notify($1, $2)",
        [JOB_ARRIVAL_CHANNEL, name]
      );
    } catch (err) {
      // The job is in; the idle poll is the floor.
      logger.debug({ err, queue: name }, "job arrival notify failed");
    }
  };

  const announce = async (names: string[], options: SendOptions) => {
    if (names) return; // NEGCTL: no arrival notify
    const delay = startAfterDelayMs(options?.startAfter);
    if (delay > 0) {
      // Not due yet: a wake now finds nothing. Wake at its time instead
      // (best effort, this process only; the idle poll covers a restart).
      if (delay <= DELAYED_WAKE_HORIZON_MS) {
        for (const name of new Set(names)) {
          setTimeout(() => void notify(name), delay + 50).unref?.();
        }
      }
      return;
    }
    for (const name of new Set(names)) await notify(name, options?.db);
  };

  const nameAndOptions = (
    args: unknown[],
    optionsAt: number
  ): { names: string[]; options: SendOptions } => {
    const first = args[0];
    if (first && typeof first === "object") {
      const req = first as { name?: string; options?: SendOptions };
      return { names: req.name ? [req.name] : [], options: req.options };
    }
    return {
      names: typeof first === "string" ? [first] : [],
      options: args[optionsAt] as SendOptions,
    };
  };

  const wrap = (fn: string, optionsAt: number) => {
    const original = target[fn] as AnyFn | undefined;
    if (typeof original !== "function") return;
    const bound = original.bind(boss);
    target[fn] = async (...args: unknown[]) => {
      const result = await bound(...args);
      // A null id: pg-boss skipped the insert (a singleton / throttle hit).
      if (result !== null && result !== undefined) {
        const { names, options } = nameAndOptions(args, optionsAt);
        await announce(names, options);
      }
      return result;
    };
  };

  wrap("send", 2);
  wrap("sendAfter", 2);
  wrap("sendThrottled", 2);
  wrap("sendDebounced", 2);

  const insert = target.insert as AnyFn | undefined;
  if (typeof insert === "function") {
    const bound = insert.bind(boss);
    target.insert = async (...args: unknown[]) => {
      const result = await bound(...args);
      if (result !== null && result !== undefined) {
        const jobs = (args[0] as { name: string }[]) ?? [];
        await announce(
          jobs.map((j) => j.name),
          args[1] as SendOptions
        );
      }
      return result;
    };
  }
  target[APPLIED] = true;
}

export interface JobArrivalListenerOptions {
  /** Wake the workers of one queue. */
  wake: (queue: string) => void;
  /** Wake every queue (after a (re)LISTEN: a NOTIFY in the gap was lost). */
  wakeAll: () => void;
  source?: NotifySource;
  /** Notifies for one queue inside this window become one wake. */
  debounceMs?: number;
}

export async function startJobArrivalListener(
  opts: JobArrivalListenerOptions
): Promise<{ stop: () => Promise<void> }> {
  const source = opts.source ?? postgresSource;
  const debounceMs = opts.debounceMs ?? 50;
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const flush = () => {
    timer = null;
    const queues = [...pending];
    pending.clear();
    for (const q of queues) {
      try {
        opts.wake(q);
      } catch (err) {
        logger.warn({ err, queue: q }, "job arrival wake failed");
      }
    }
  };

  const handle = await source.listen(
    JOB_ARRIVAL_CHANNEL,
    (queue) => {
      if (stopped || !queue) return;
      pending.add(queue);
      if (!timer) timer = setTimeout(flush, debounceMs);
    },
    () => {
      logger.info({ channel: JOB_ARRIVAL_CHANNEL }, "LISTEN established");
      if (!stopped) opts.wakeAll();
    }
  );

  return {
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      await handle.unlisten().catch(() => undefined);
    },
  };
}
