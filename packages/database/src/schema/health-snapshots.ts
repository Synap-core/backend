/**
 * Health snapshots (0476) — ONE row per reading of a registered pod health
 * metric (plan 8e355eba, wave W1). The health tick (`@synap/api`
 * `services/health/tick.ts`, every 15 min) writes them; diagnose `work` /
 * `reactions` read the newest per metric and a daily trend.
 *
 * `value` null = could not be measured, never 0. `mark` is the metric's own
 * (`neutral` = shown, never judged; founder decision 565e991e: marks, no
 * single score). `detail` carries what a reader shows beside the number:
 * `breakdown`, `sample`, `error`, `label`, `unit`, `windowDays`.
 *
 * ONE OTHER WRITER: the door report (`@synap/api` `access/door-report.ts`, key
 * `doors.report`), whose rows each hold one process's counts since its last
 * row: they are summed, never read as "the newest reading".
 */

import {
  bigint,
  boolean,
  doublePrecision,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/** A stored mark: diagnose's three, plus `neutral` (shown, not judged). */
export type HealthSnapshotMark = "ok" | "attention" | "degraded" | "neutral";

export const healthSnapshots = pgTable(
  "health_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** `<section>.<name>` of the registered metric (`work.stuck`). */
    metricKey: text("metric_key").notNull(),
    section: text("section").notNull(),
    /** Null = could not be measured (never 0). */
    value: doublePrecision("value"),
    numerator: bigint("numerator", { mode: "number" }),
    denominator: bigint("denominator", { mode: "number" }),
    /** False when the read was capped and the value is a floor. */
    exact: boolean("exact").notNull().default(true),
    mark: text("mark").$type<HealthSnapshotMark>().notNull(),
    /** One sentence in the person's words. */
    reason: text("reason").notNull(),
    detail: jsonb("detail")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("health_snapshots_key_at_idx").on(t.metricKey, t.at.desc()),
    index("health_snapshots_at_idx").on(t.at),
  ]
);

export type HealthSnapshotRow = typeof healthSnapshots.$inferSelect;
export type NewHealthSnapshotRow = typeof healthSnapshots.$inferInsert;
