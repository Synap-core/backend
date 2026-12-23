/**
 * Needs-you as ONE table (0568): one row per attention item, to be kept up by
 * reactions on owed facts. A projection: no foreign keys, and no door writes it
 * by hand. A settled item keeps its row with `settledAt` set.
 */
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const needsYouItems = pgTable(
  "needs_you_items",
  {
    /** The Signal id, e.g. `permission:<sessionId>`. */
    attentionKey: text("attention_key").primaryKey(),
    userId: text("user_id").notNull(),
    kind: text("kind").notNull(),
    /** Rows sharing it are one item in the headline (`distinctKeyOf`). */
    groupKey: text("group_key"),
    /**
     * A cause shared across sessions (0569). `distinctKeyOf` prefers it over
     * the group. Nullable: most items have none.
     */
    causeKey: text("cause_key"),
    sessionId: uuid("session_id"),
    workspaceId: text("workspace_id"),
    projectId: uuid("project_id"),
    trackId: uuid("track_id"),
    subjectType: text("subject_type"),
    subjectId: text("subject_id"),
    title: text("title").notNull(),
    why: text("why"),
    /** Nullable until every row carries an action. */
    action: jsonb("action").$type<Record<string, unknown>>(),
    signal: jsonb("signal").$type<Record<string, unknown>>().notNull(),
    needsYouClass: text("needs_you_class").notNull(),
    /** The P level as a number (0 = P0). */
    priority: integer("priority"),
    occurredAt: timestamp("occurred_at", {
      mode: "date",
      withTimezone: true,
    }).notNull(),
    openedFactId: uuid("opened_fact_id"),
    settledAt: timestamp("settled_at", { mode: "date", withTimezone: true }),
    settledFactId: uuid("settled_fact_id"),
    projectedAt: timestamp("projected_at", {
      mode: "date",
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    openUserIdx: index("idx_needs_you_items_open_user")
      .on(t.userId)
      .where(sql`${t.settledAt} IS NULL`),
    sessionIdx: index("idx_needs_you_items_session").on(t.sessionId),
    openGroupIdx: index("idx_needs_you_items_open_group")
      .on(t.userId, t.groupKey)
      .where(sql`${t.settledAt} IS NULL`),
    openCauseIdx: index("idx_needs_you_items_open_cause")
      .on(t.userId, t.causeKey)
      .where(sql`${t.settledAt} IS NULL AND ${t.causeKey} IS NOT NULL`),
  })
);

export type NeedsYouItemRow = typeof needsYouItems.$inferSelect;
