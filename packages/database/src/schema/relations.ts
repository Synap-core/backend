/**
 * Relations Schema - The Knowledge Graph Edges
 *
 * Links between entities, forming the knowledge graph.
 *
 * PostgreSQL-only schema with Row-Level Security (RLS) for multi-user support.
 */

import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  index,
  check,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { cellInstances } from "./cell-instances.js";
import type { ProvenanceKind } from "./provenance.js";

/**
 * The kind of object on one end of a relation edge.
 *
 * Relations are polymorphic: each endpoint is EITHER an entity (kind='entity',
 * resolved via {source,target}EntityId — the original, default behavior) OR a
 * cell instance (kind='cell', resolved via {source,target}CellId).
 *
 * Existing relations default to 'entity' on both ends and keep working
 * unchanged — the entity columns stay populated and the cell columns are NULL.
 */
export type RelationEndpointKind = "entity" | "cell";

/**
 * The STORED state of a relation (migration 0565, design "Link state on
 * relations" W1; decision 0180ee35: a link is never deleted to express a change
 * of state). The same three states and the same meaning as `links` (0495):
 *
 *   - `active`   — the relationship holds.
 *   - `released` — it held, and was let go. Kept, with `released_at` /
 *                  `released_by` / `release_reason`.
 *   - `voided`   — it was NEVER true: a link made by mistake. Kept, never
 *                  counted by a reader.
 *
 * Nothing writes another state yet (W4); every row is `active` through the
 * column default.
 */
export const RELATION_STATES = ["active", "released", "voided"] as const;
export type RelationState = (typeof RELATION_STATES)[number];

export const relations = pgTable(
  "relations",
  {
    // Primary key
    id: uuid("id").defaultRandom().primaryKey(),

    // Context
    userId: text("user_id").notNull(),
    // Nullable for pod-wide relations.
    workspaceId: uuid("workspace_id"),
    // Projects: Use relations table with type "belongs_to_project" (self-referencing)

    // ── Polymorphic endpoints ────────────────────────────────────────────────
    // Each end is (kind='entity' → entityId) OR (kind='cell' → cellId).
    // Entity columns are NULLABLE now (a cell endpoint leaves them NULL) but every
    // pre-existing row keeps both populated with kind defaulting to 'entity'.
    sourceEntityId: uuid("source_entity_id"),
    targetEntityId: uuid("target_entity_id"),

    /** Endpoint kind for the source end. Defaults to 'entity' (legacy behavior). */
    sourceKind: text("source_kind")
      .notNull()
      .default("entity")
      .$type<RelationEndpointKind>(),
    /** Endpoint kind for the target end. Defaults to 'entity' (legacy behavior). */
    targetKind: text("target_kind")
      .notNull()
      .default("entity")
      .$type<RelationEndpointKind>(),

    /** Cell-instance endpoint when sourceKind='cell'. NULL otherwise. */
    sourceCellId: uuid("source_cell_id").references(() => cellInstances.id, {
      onDelete: "cascade",
    }),
    /** Cell-instance endpoint when targetKind='cell'. NULL otherwise. */
    targetCellId: uuid("target_cell_id").references(() => cellInstances.id, {
      onDelete: "cascade",
    }),

    // Relationship type
    type: text("type").notNull(),

    // Metadata (JSONB for extensibility)
    metadata: jsonb("metadata").default("{}"),

    // Provenance (Wave B3) — who/what authored this edge. FKs + indexes in
    // migration 0107 (relations is a flat pgTable with no index callback).
    createdByKind: text("created_by_kind").$type<ProvenanceKind>(),
    createdByUserId: text("created_by_user_id"),
    agentUserId: text("agent_user_id"),
    sourceProposalId: uuid("source_proposal_id"),
    correlationId: uuid("correlation_id"),

    // Timestamps
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),

    // ── History (0565). See RELATION_STATES. ─────────────────────────────────
    state: text("state").$type<RelationState>().notNull().default("active"),
    /**
     * Last change of state or content. Null on rows older than 0565 (never
     * backfilled): read `COALESCE(updated_at, created_at)`.
     */
    updatedAt: timestamp("updated_at", {
      mode: "date",
      withTimezone: true,
    }).defaultNow(),
    /** When it was released or voided. Null while active. */
    releasedAt: timestamp("released_at", { mode: "date", withTimezone: true }),
    /** Who released or voided it: a human or agent-user id. */
    releasedBy: text("released_by"),
    /** Why, in words. */
    releaseReason: text("release_reason"),
    /**
     * The relation that took this one's place (a property changed from A to B:
     * A's row points at B's). Deleting the successor clears it.
     */
    replacedByLinkId: uuid("replaced_by_link_id").references(
      (): AnyPgColumn => relations.id,
      { onDelete: "set null" }
    ),
  },
  (table) => ({
    replacedByIdx: index("idx_relations_replaced_by")
      .on(table.replacedByLinkId)
      .where(sql`replaced_by_link_id IS NOT NULL`),
    stateCheck: check(
      "relations_state_check",
      sql.raw(`state IN (${RELATION_STATES.map((s) => `'${s}'`).join(", ")})`)
    ),
  })
);

/**
 * THE live-relation predicate (design "Link state on relations"): the link
 * still holds. A released or voided relation, or one a newer relation replaced,
 * never reads as live. The same rule as `liveLinkWhere` (schema/links.ts) for
 * the `relations` table.
 *
 * Every reader that asks "what is linked now" filters on it; a reader that
 * wants the history (a timeline, an audit, a read by id) reads unfiltered. The
 * tripwire `relations-reads-live` finds the reads that do neither. W1 ships the
 * helper with NO reader: the readers convert in W2.
 *
 * `table`: an aliased `relations` (a self-join) — default the table itself.
 */
export function liveRelationWhere(table: typeof relations = relations): SQL {
  return and(eq(table.state, "active"), isNull(table.replacedByLinkId)) as SQL;
}

export type Relation = typeof relations.$inferSelect;
export type NewRelation = typeof relations.$inferInsert;

import { createInsertSchema, createSelectSchema } from "drizzle-zod";

/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const insertRelationSchema = createInsertSchema(relations);
/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const selectRelationSchema = createSelectSchema(relations);
export type InsertRelation = NewRelation;
export type SelectRelation = Relation;
