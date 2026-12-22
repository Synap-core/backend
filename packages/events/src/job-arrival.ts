/**
 * A job's ARRIVAL, pushed to the worker that owns its queue (pollers-vs-push
 * plan b14ac588, step 6, decision D5).
 *
 * D5 finding: pg-boss 10.4.2 has NO notify on send. It has `notifyWorker(id)`
 * (wakes a worker in THIS process, `manager.js`), but nothing that tells a
 * worker, least of all one in another process, that a job was inserted. So:
 *
 *  - SEND SIDE ({@link applyArrivalNotify}): every job row pg-boss inserts goes
 *    through `db.executeSql` of the instance's own database adapter (its
 *    `insertJob` / `insertJobs` statements), whoever calls: `send` and its
 *    variants, `insert`, AND the cron clock (the Timekeeper inserts through
 *    the manager directly and its `__pgboss__send-it` worker inserts the due
 *    jobs, so a method wrapper would miss every cron-fed queue). That one
 *    executor is wrapped: after an insert that wrote a row,
 *    `pg_notify('pgboss_job_arrival', <queue>)`. A job with a `startAfter` is
 *    announced when it is due (a timer in the inserting process, up to
 *    {@link DELAYED_WAKE_HORIZON_MS} ahead; a debounced send's re-slotted
 *    `startAfter` is read from the insert itself).
 *  - A send with `options.db` (the caller's own transaction) bypasses that
 *    adapter, so the methods are wrapped too, for that case only: the NOTIFY
 *    is issued INSIDE the caller's transaction (delivered at COMMIT, never for
 *    a rollback), under a savepoint so a failed NOTIFY cannot abort it.
 *  - LISTEN SIDE ({@link startJobArrivalListener}): the jobs process LISTENs
 *    through the shared `listenWithHeartbeat` (retry, heartbeat, re-LISTEN)
 *    and wakes the named queue's workers, coalesced per queue inside
 *    `debounceMs`, so a burst of sends is one wake, not one per job.
 *
 * Floor: a NOTIFY lost while no LISTEN was up, a delayed job past the horizon
 * or whose inserter restarted, or a retry whose wake was lost waits for the
 * idle poll (`DURATIONS.jobIdleFallbackPoll`). Every (re)LISTEN wakes every
 * queue once. A failed notify never fails the send: the job is already in.
 */
import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";
import { windowMs } from "@synap-core/types/time";
import { PGBOSS_SCHEMA } from "./boss-schema.js";
import {
  listenWithHeartbeat,
  postgresSource,
  type NotifySource,
} from "./notify-listener.js";

const logger = createLogger({ module: "job-arrival" });

/** The NOTIFY channel; the payload is the queue name. */
export const JOB_ARRIVAL_CHANNEL = "pgboss_job_arrival";

/** A delayed job's own wake timer is kept only up to this far ahead. */
export const DELAYED_WAKE_HORIZON_MS = windowMs("delayedWakeHorizon");

const APPLIED = Symbol.for("synap.pgboss.arrivalNotify");
const NEXT_DUE = Symbol.for("synap.pgboss.arrivalNextDue");

/** pg-boss records a failure just after the handler throws; read it after. */
const NEXT_DUE_READ_DELAY_MS = windowMs("jobNextDueReadDelay");

const WAKE_SLACK_MS = windowMs("delayedWakeSlack");

type Executor = {
  executeSql(sql: string, values?: unknown[]): Promise<unknown>;
};
type Inserted = { name: string; startAfter?: unknown };

/** pg-boss's `startAfter` as the insert carries it: ISO 'Z' string, or seconds. */
export function startAfterDelayMs(
  startAfter: unknown,
  now = Date.now()
): number {
  if (startAfter instanceof Date) return startAfter.getTime() - now;
  if (typeof startAfter === "number") return startAfter * 1000;
  if (typeof startAfter !== "string" || startAfter === "") return 0;
  if (startAfter.endsWith("Z")) {
    const at = Date.parse(startAfter);
    return Number.isNaN(at) ? 0 : at - now;
  }
  const seconds = Number(startAfter);
  return Number.isFinite(seconds) ? seconds * 1000 : 0;
}

/**
 * The jobs a statement inserted, or [] when it is not pg-boss's `insertJob`
 * (19 values, name second; INSERT first) or `insertJobs` (6 values, a JSON
 * array first) or wrote no row (a singleton / throttle conflict).
 */
export function insertedJobs(
  sql: string,
  values: unknown[] | undefined,
  result: unknown
): Inserted[] {
  const rows = (result as { rows?: unknown[] } | undefined)?.rows;
  if (!rows?.length || !values) return [];
  if (
    values.length === 19 &&
    typeof values[1] === "string" &&
    /^\s*INSERT INTO\s+\S+\.job\s*\(/.test(sql)
  ) {
    return [{ name: values[1], startAfter: values[4] }];
  }
  if (
    values.length === 6 &&
    typeof values[0] === "string" &&
    /^\s*WITH defaults as/.test(sql)
  ) {
    const jobs = JSON.parse(values[0]) as Inserted[];
    return jobs.filter((j) => typeof j?.name === "string");
  }
  return [];
}

/** A statement that wrote job rows but did not match {@link insertedJobs}. */
function looksLikeJobInsert(sql: string, result: unknown): boolean {
  const rows = (result as { rows?: unknown[] } | undefined)?.rows;
  return (
    !!rows?.length &&
    /^\s*(INSERT INTO\s+\S+\.job\s*\(|WITH defaults as)/.test(sql)
  );
}

/**
 * After a failure: wake the queue's worker when its soonest retry (or delayed
 * job) is due. One coalesced read and one timer per queue.
 */
export function wakeQueueWhenNextDue(boss: PgBoss, name: string): void {
  (
    (boss as unknown as Record<symbol, unknown>)[NEXT_DUE] as
      | ((n: string) => void)
      | undefined
  )?.(name);
}

export function applyArrivalNotify(boss: PgBoss): void {
  const target = boss as unknown as Record<string | symbol, unknown>;
  if (target[APPLIED]) return;
  target[APPLIED] = true;

  // A test double is not a pg-boss: no adapter to hook, so no arrival push.
  // (A real PgBoss always has getDb().executeSql; that path is unchanged.)
  const db = (typeof boss.getDb === "function" ? boss.getDb() : undefined) as
    | Executor
    | undefined;
  if (!db || typeof db.executeSql !== "function") {
    logger.warn("pg-boss has no db adapter to hook; job arrival is not pushed");
    return;
  }
  const rawExecute = db.executeSql.bind(db);

  const notifyNow = async (name: string) => {
    try {
      await rawExecute("SELECT pg_notify($1, $2)", [JOB_ARRIVAL_CHANNEL, name]);
    } catch (err) {
      // The job is in; the idle poll is the floor.
      logger.debug({ err, queue: name }, "job arrival notify failed");
    }
  };

  // ONE timer per queue, at its earliest due time. When it fires it
  // announces the queue and reads the next due time from the table, so a bulk
  // insert of N delayed jobs, or a burst of failures, is one timer and one
  // read per queue, never one per job.
  const timers = new Map<string, { at: number; timer: NodeJS.Timeout }>();

  const arm = (name: string, delayMs: number) => {
    if (delayMs > DELAYED_WAKE_HORIZON_MS) return; // the idle poll is the floor
    const at = Date.now() + delayMs;
    const current = timers.get(name);
    if (current && current.at <= at) return;
    if (current) clearTimeout(current.timer);
    const timer = setTimeout(
      () => {
        timers.delete(name);
        void notifyNow(name).then(() => armNext(name));
      },
      Math.max(0, delayMs) + WAKE_SLACK_MS
    );
    timer.unref?.();
    timers.set(name, { at, timer });
  };

  /** The soonest FUTURE due time among the queue's delayed and retry jobs. */
  const armNext = async (name: string) => {
    try {
      const { rows } = (await rawExecute(
        `SELECT extract(epoch FROM (min(start_after) - now())) AS seconds
           FROM ${PGBOSS_SCHEMA}.job
          WHERE name = $1 AND state IN ('created', 'retry') AND start_after > now()`,
        [name]
      )) as { rows: { seconds: string | number | null }[] };
      // No due job: min() is NULL, and Number(null) is 0, which would re-arm
      // at once forever.
      const raw = rows[0]?.seconds;
      const seconds = raw === null || raw === undefined ? NaN : Number(raw);
      if (Number.isFinite(seconds) && seconds > 0) arm(name, seconds * 1000);
    } catch {
      // The idle poll is the floor.
    }
  };

  // A failed job's retry is a delayed job pg-boss computes AFTER the handler
  // throws: one coalesced read per queue finds the soonest one.
  const reading = new Set<string>();
  target[NEXT_DUE] = (name: string) => {
    if (reading.has(name)) return;
    reading.add(name);
    setTimeout(() => {
      reading.delete(name);
      void armNext(name);
    }, NEXT_DUE_READ_DELAY_MS).unref?.();
  };

  let warned = false;
  db.executeSql = async (sql: string, values?: unknown[]) => {
    const result = await rawExecute(sql, values);
    try {
      const jobs = insertedJobs(sql, values, result);
      if (!jobs.length && !warned && looksLikeJobInsert(sql, result)) {
        // pg-boss rewrote its insert statements: every wake is lost until
        // this module is updated (job-arrival.test.ts fails on the upgrade).
        warned = true;
        logger.warn(
          "pg-boss inserted job rows in a shape job arrival does not recognise; workers fall back to the idle poll"
        );
      }
      const now = new Set<string>();
      const soonest = new Map<string, number>();
      for (const job of jobs) {
        const delay = startAfterDelayMs(job.startAfter);
        if (delay <= 0) now.add(job.name);
        else
          soonest.set(
            job.name,
            Math.min(delay, soonest.get(job.name) ?? delay)
          );
      }
      for (const [name, delay] of soonest) arm(name, delay);
      await Promise.all([...now].map(notifyNow));
    } catch (err) {
      logger.debug({ err }, "job arrival hook failed");
    }
    return result;
  };

  // A send inside the caller's own transaction: notify on that connection.
  const notifyInTx = async (names: string[], tx: Executor) => {
    for (const name of new Set(names)) {
      try {
        await tx.executeSql("SAVEPOINT job_arrival_notify");
        try {
          await tx.executeSql("SELECT pg_notify($1, $2)", [
            JOB_ARRIVAL_CHANNEL,
            name,
          ]);
          await tx.executeSql("RELEASE SAVEPOINT job_arrival_notify");
        } catch (err) {
          await tx.executeSql("ROLLBACK TO SAVEPOINT job_arrival_notify");
          throw err;
        }
      } catch (err) {
        logger.debug({ err, queue: name }, "in-transaction notify failed");
      }
    }
  };

  const wrap = (fn: string, optionsAt: number) => {
    const original = target[fn] as
      | ((...a: unknown[]) => Promise<unknown>)
      | undefined;
    if (typeof original !== "function") return;
    const bound = original.bind(boss);
    target[fn] = async (...args: unknown[]) => {
      const result = await bound(...args);
      const first = args[0];
      const options = (
        first && typeof first === "object"
          ? (first as { options?: unknown }).options
          : args[optionsAt]
      ) as { db?: Executor } | undefined;
      if (result !== null && result !== undefined && options?.db) {
        const name =
          first && typeof first === "object"
            ? (first as { name?: string }).name
            : first;
        if (typeof name === "string") await notifyInTx([name], options.db);
      }
      return result;
    };
  };
  wrap("send", 2);
  wrap("sendAfter", 2);
  wrap("sendThrottled", 2);
  wrap("sendDebounced", 2);

  const insert = target.insert as
    | ((...a: unknown[]) => Promise<unknown>)
    | undefined;
  if (typeof insert === "function") {
    const bound = insert.bind(boss);
    target.insert = async (...args: unknown[]) => {
      const result = await bound(...args);
      const tx = (args[1] as { db?: Executor } | undefined)?.db;
      if (result !== null && result !== undefined && tx) {
        const jobs = (args[0] as { name: string }[]) ?? [];
        await notifyInTx(
          jobs.map((j) => j.name),
          tx
        );
      }
      return result;
    };
  }
}

export interface JobArrivalListenerOptions {
  /** Wake the workers of one queue. */
  wake: (queue: string) => void;
  /** Wake every queue (after a (re)LISTEN: a NOTIFY in the gap was lost). */
  wakeAll: () => void;
  source?: NotifySource;
  /** Notifies for one queue inside this window become one wake. */
  debounceMs?: number;
  heartbeatMs?: number;
}

export async function startJobArrivalListener(
  opts: JobArrivalListenerOptions
): Promise<{ stop: () => Promise<void> }> {
  const source = opts.source ?? postgresSource;
  const debounceMs = opts.debounceMs ?? windowMs("notifyDebounce");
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

  const listener = await listenWithHeartbeat({
    channel: JOB_ARRIVAL_CHANNEL,
    source,
    heartbeatMs: opts.heartbeatMs,
    log: logger,
    onNotify: (queue) => {
      if (stopped || !queue) return;
      pending.add(queue);
      if (!timer) timer = setTimeout(flush, debounceMs);
    },
    // A (re)LISTEN: a NOTIFY in the gap was lost, so every queue looks once.
    onListen: () => {
      if (!stopped) opts.wakeAll();
    },
  });

  return {
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      await listener.stop();
    },
  };
}
