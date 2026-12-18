/**
 * Connection sync state (0547): one person's sync record for one connection of
 * a provider tool, per kind.
 *
 * WHY (finding b2c546a4): the run state (cursor, counts, errors, proposal,
 * skipped-item samples) and the person's intake rules used to live on the
 * provider TOOL row (`tools.metadata.sync.kinds.<kind>.connections|intake.
 * <connectionId>`). One workspace's tool row serves every member's connection,
 * and `tools.list` / `tools.get` (and every door that returns a tool row)
 * return its metadata whole, so each member read every other member's sync
 * details and rules. The tool row keeps only the kind's CONFIG (`enabled`,
 * `windowDays`, `mapping`, `suggestedRules`…); what belongs to one person's
 * connection lives here, read only by the sync runner and by doors that check
 * the connection's owner first. No door returns these rows.
 *
 * One row per tool × kind × connection. `state` and `intake` are separate so a
 * disconnect clears the run state (`state` = NULL) and keeps the person's
 * rules. The store is `packages/api/src/services/event-sync/sync-state-store.ts`.
 */

import {
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { secrets } from "./secrets-vault.js";

export const connectionSyncState = pgTable(
  "connection_sync_state",
  {
    /** The provider tool row whose kind config the runs follow (`tools` has no FKs by design). */
    toolId: uuid("tool_id").notNull(),
    /** The sync kind key (`event`, `contact`, `email.thread`…). */
    kind: text("kind").notNull(),
    /** The connection registry row (`secrets.id`): its owner is the only reader. */
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => secrets.id, { onDelete: "cascade" }),
    /** The run state (`KindSyncState`); NULL = none (never ran, or cleared on disconnect). */
    state: jsonb("state").$type<Record<string, unknown>>(),
    /** The person's intake rules for this kind (`IntakeRules`); NULL = none. */
    intake: jsonb("intake").$type<Record<string, unknown>>(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    pk: primaryKey({
      name: "connection_sync_state_pk",
      columns: [t.toolId, t.kind, t.connectionId],
    }),
    connectionIdx: index("connection_sync_state_connection_idx").on(
      t.connectionId
    ),
  })
);

export type ConnectionSyncStateRow = typeof connectionSyncState.$inferSelect;
