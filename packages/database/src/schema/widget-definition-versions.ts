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
 * Who makes a version live (founder decisions, 6 and 7 Dec 2026), ENFORCED
 * since slice V3: an owner or admin of the cell's space (a pod admin for a
 * pod-wide cell), any version including their own. An agent always proposes
 * (`defineCell` refuses an acting agent); a space editor proposes too (the
 * governance gate asks `manage` of a person for `cell/define`, the review
 * ladder's cell rung admits only an owner or admin). The rule and the doors:
 * `@synap/api` `services/cells/cell-live-rule.ts`. Installs a person approves
 * (stamped `installed`) keep their own gates.
 *
 * A DRAFT (0482, `draft` true) is a version kept beside the live one: the row
 * and its pointer do not move. Approving it writes the cell through
 * `defineCell`, which keeps a NEW live version naming the draft in
 * `approved_from`; the draft itself stays a draft. No `proposed` status is
 * stored anywhere: a version in review is a pending `cell/define` proposal
 * that names it.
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
  boolean,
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
    /** A draft, saved beside the live version and never live itself (0482). */
    draft: boolean("draft").notNull().default(false),
    /** On a version made live by approving a draft: that draft's number (0482). */
    approvedFrom: integer("approved_from"),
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
