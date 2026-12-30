/**
 * Derived Recompute Schema (0620, computed fields)
 *
 * The records whose computed fields must be recomputed, one row per record
 * (the dedup key). Written ONLY by the 0620 triggers and functions:
 *  - `at_commit`: marked by a write of a record it reads (a payment of an
 *    invoice); recomputed once, at commit, by a deferred constraint trigger;
 *  - otherwise due at `due_at` for the heal job (`derived-fields-heal`): a
 *    kind whose field became computed (backfill), a term counted until a date
 *    (timer), or a recompute that failed (backoff, `attempts`, `last_error`).
 *
 * No FK: a record deleted meanwhile is simply skipped. Never read through
 * governance; never written by application code.
 */

import {
  pgTable,
  uuid,
  boolean,
  timestamp,
  integer,
  text,
} from "drizzle-orm/pg-core";

export const derivedRecompute = pgTable("derived_recompute", {
  entityId: uuid("entity_id").primaryKey(),
  atCommit: boolean("at_commit").default(false).notNull(),
  dueAt: timestamp("due_at", { mode: "date", withTimezone: true })
    .defaultNow()
    .notNull(),
  attempts: integer("attempts").default(0).notNull(),
  lastError: text("last_error"),
});

export type DerivedRecompute = typeof derivedRecompute.$inferSelect;
