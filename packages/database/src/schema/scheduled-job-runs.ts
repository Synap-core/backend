/**
 * The scheduled jobs' run ledger (0532): ONE row per scheduled pg-boss queue,
 * its newest success and failure and the failures since that success. Written
 * best-effort by the one `boss.work` wrapper (`@synap/jobs` work-policy.ts),
 * through `recordScheduledJobRun` (services/scheduled-job-runs.ts); read by the
 * pod health tick (`@synap/api` services/pod-health).
 */

import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const scheduledJobRuns = pgTable("scheduled_job_runs", {
  queue: text("queue").primaryKey(),
  lastSuccessAt: timestamp("last_success_at", {
    mode: "date",
    withTimezone: true,
  }),
  lastFailureAt: timestamp("last_failure_at", {
    mode: "date",
    withTimezone: true,
  }),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type ScheduledJobRun = typeof scheduledJobRuns.$inferSelect;
