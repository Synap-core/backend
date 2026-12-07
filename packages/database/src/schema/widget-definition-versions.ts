/**
 * Every kept VERSION of a cell definition (`widget_definitions`), migration
 * 0480. Shape copied from `playbook_versions` (0416).
 *
 * Append-only (founder decision, 6 Dec 2026, cell page plan 98b7dd37 rev 5):
 * a version, once kept, is never updated or deleted; the cell row points at
 * the one it holds now (`widget_definitions.live_version`). One writer:
 * `recordCellVersion` (`@synap/api` `services/cells/cell-versions.ts`), called
 * by `defineCell` in the transaction of the write it records. The tripwire
 * `__tripwires__/cell-versions-append-only.test.ts` holds both.
 *
 * Who makes a version live (founder decision, 6 Dec 2026), DECIDED, NOT YET
 * ENFORCED: an owner or admin of the cell's space (a pod admin for a pod-wide
 * cell), any version including their own. Today only the agent floor holds
 * (`defineCell` refuses an acting agent): any other writer a door admits makes
 * its version live by the write that records it, until the approve act of
 * slice V3 enforces the owner/admin rule.
 *
 * No `draft` / `proposed` status is stored anywhere (same decision): a
 * proposed cell is a pending `cell/define` proposal.
 *
 * No foreign key, as for playbook versions: a kept version outlives any later
 * cleanup of the cell row.
 */

import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  integer,
  primaryKey,
} from "drizzle-orm/pg-core";

export const widgetDefinitionVersions = pgTable(
  "widget_definition_versions",
  {
    /** The cell row (`widget_definitions.id`). */
    widgetDefinitionId: uuid("widget_definition_id").notNull(),
    /** 1, 2, 3… per cell, in the order they were kept. */
    version: integer("version").notNull(),
    /**
     * The definition as written: the fields of `CELL_VERSION_FIELDS`
     * (`services/cells/cell-versions.ts`), camelCase keys. The 0480 backfill
     * builds the same object in SQL; a test pins the two together.
     */
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    /** The content fingerprint of this version (`content_sha256` as written). */
    contentSha256: text("content_sha256"),
    /** Who wrote it (the person whose write made it live). NULL = the 0480 backfill. */
    createdBy: text("created_by"),
    /** The `cell/define` proposal whose approval wrote it, if any. */
    proposalId: uuid("proposal_id"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.widgetDefinitionId, table.version] }),
  })
);

export type WidgetDefinitionVersion =
  typeof widgetDefinitionVersions.$inferSelect;
