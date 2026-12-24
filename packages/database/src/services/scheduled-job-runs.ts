/**
 * The scheduled jobs' run ledger store (0532). ONE write: a run's outcome,
 * folded into its queue's row. A success stamps `last_success_at` and resets
 * the failure count; a failure stamps `last_failure_at`, counts it and keeps
 * its message. The caller (`@synap/jobs` work-policy.ts) writes after the
 * run's own outcome, never awaited by the job, and swallows a failed write.
 */

import { sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";

/** A failure's message is kept up to this many characters. */
export const SCHEDULED_JOB_ERROR_MAX_CHARS = 300;

export interface ScheduledJobRunOutcome {
  queue: string;
  ok: boolean;
  /** The failure's message (ignored on a success). */
  error?: string | null;
}

// Any drizzle Postgres database (postgres.js on a pod, PGlite in a test).
export type ScheduledJobRunsDb = PgDatabase<PgQueryResultHKT, any, any>;

export async function recordScheduledJobRun(
  db: ScheduledJobRunsDb,
  run: ScheduledJobRunOutcome
): Promise<void> {
  const error = run.ok
    ? null
    : (run.error ?? "").slice(0, SCHEDULED_JOB_ERROR_MAX_CHARS) || null;
  await db.execute(sql`
    INSERT INTO "scheduled_job_runs" AS r
      ("queue", "last_success_at", "last_failure_at", "consecutive_failures", "last_error", "updated_at")
    VALUES (
      ${run.queue},
      ${run.ok ? sql`now()` : sql`NULL`},
      ${run.ok ? sql`NULL` : sql`now()`},
      ${run.ok ? 0 : 1},
      ${error},
      now()
    )
    ON CONFLICT ("queue") DO UPDATE SET
      "last_success_at" = ${run.ok ? sql`now()` : sql`r."last_success_at"`},
      "last_failure_at" = ${run.ok ? sql`r."last_failure_at"` : sql`now()`},
      "consecutive_failures" = ${run.ok ? sql`0` : sql`r."consecutive_failures" + 1`},
      "last_error" = ${run.ok ? sql`r."last_error"` : sql`EXCLUDED."last_error"`},
      "updated_at" = now()
  `);
}
