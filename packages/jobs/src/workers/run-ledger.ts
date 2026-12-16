/**
 * The scheduled jobs' run ledger, write side (0532 `scheduled_job_runs`).
 * Every `boss.work` handler goes through {@link withRunLedger}
 * (`applyWorkPolicy`): after a run's OWN outcome, the outcome of a run of a
 * SCHEDULED queue is written to its queue's row, so the pod health tick can
 * file a card for a job that keeps failing (findings e59b8323, b5cac3b8).
 *
 * BEST-EFFORT, NEVER IN THE JOB'S WAY. The handler's result is returned, and
 * its error rethrown, exactly as they were; the write starts after and is
 * never awaited by the job (pg-boss completes or fails the job on its own
 * clock). A failed write, or a failed read of the schedule list, is logged and
 * counted ({@link runLedgerStats}), never thrown.
 *
 * WHY NOT PG-BOSS'S OWN TABLES: `pgboss.job` has no index on `completed_on`
 * (pg-boss 10.4.2), so "did this schedule succeed lately" scans every queue
 * partition: 773 ms on the live pod (15 Dec 2026). That schema is the
 * library's to manage, not ours to index.
 *
 * Which queues: those with a schedule (`boss.getSchedules()`, read at most
 * every {@link SCHEDULE_LIST_TTL_MS}). A queue with no schedule (the hot event
 * queues) costs nothing: no read, no write.
 */
import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";
import {
  db,
  recordScheduledJobRun,
  type ScheduledJobRunOutcome,
} from "@synap/database";

const logger = createLogger({ module: "run-ledger" });

/** How long one read of the schedule list serves. */
export const SCHEDULE_LIST_TTL_MS = 10 * 60 * 1000;

export interface RunLedger {
  /** The queues that have a schedule; null = the list could not be read. */
  scheduled(): Promise<ReadonlySet<string> | null>;
  write(run: ScheduledJobRunOutcome): Promise<void>;
}

/** What the ledger did since boot (a write that failed is counted, not thrown). */
export const runLedgerStats = { written: 0, failed: 0 };

/** The pod's ledger: the schedule list from pg-boss, the write to the pod's database. */
export function podRunLedger(
  boss: Pick<PgBoss, "getSchedules">,
  now: () => number = Date.now
): RunLedger {
  let kept: { at: number; names: ReadonlySet<string> } | null = null;
  return {
    async scheduled() {
      if (kept && now() - kept.at < SCHEDULE_LIST_TTL_MS) return kept.names;
      try {
        const rows = await boss.getSchedules();
        const names = new Set(
          (rows ?? [])
            .map((s) => s?.name)
            .filter((n): n is string => typeof n === "string")
        );
        kept = { at: now(), names };
        return names;
      } catch (err) {
        logger.warn({ err }, "Could not read the pg-boss schedules");
        return null;
      }
    },
    write: (run) => recordScheduledJobRun(db, run),
  };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Write one run's outcome, in the background. Returns at once, never throws.
 * Returns the background promise (tests await it; the job never does).
 */
export function noteRun(
  ledger: RunLedger,
  queue: string,
  outcome: { ok: true } | { ok: false; error: unknown }
): Promise<void> {
  try {
    return (async () => {
      const scheduled = await ledger.scheduled();
      if (!scheduled?.has(queue)) return;
      await ledger.write({
        queue,
        ok: outcome.ok,
        ...(outcome.ok ? {} : { error: messageOf(outcome.error) }),
      });
      runLedgerStats.written++;
    })().catch((err) => {
      runLedgerStats.failed++;
      logger.warn(
        { err, queue },
        "Scheduled job run not recorded (the job itself is unaffected)"
      );
    });
  } catch (err) {
    runLedgerStats.failed++;
    logger.warn({ err, queue }, "Scheduled job run not recorded");
    return Promise.resolve();
  }
}

type WorkHandler = (jobs: PgBoss.Job<unknown>[]) => Promise<unknown>;

/**
 * The handler, with its outcome noted after it: same result, same error,
 * nothing awaited on the ledger.
 */
export function withRunLedger(
  queue: string,
  handler: WorkHandler,
  ledger: RunLedger
): WorkHandler {
  return async (jobs) => {
    let result: unknown;
    try {
      result = await handler(jobs);
    } catch (err) {
      void noteRun(ledger, queue, { ok: false, error: err });
      throw err;
    }
    void noteRun(ledger, queue, { ok: true });
    return result;
  };
}
