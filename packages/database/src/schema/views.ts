/**
 * Views Schema - Extensible view system
 *
 * Supports multiple view types:
 * - whiteboard (visual canvas with entities)
 * - timeline (chronological view)
 * - kanban (board view)
 * - table (spreadsheet view)
 * - mindmap (hierarchical view)
 */

import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { workspaces } from "./workspaces.js";
import { documents } from "./documents.js";
import { profiles } from "./profiles.js";
import { projects } from "./projects.js";

export const views = pgTable(
  "views",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    // Ownership & Context
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    userId: text("user_id").notNull(), // Creator
    // Project scope (cross-cutting lens): pins a scoped surface (whiteboard/home/
    // bento) to a project, independently of workspace_id (domain lens). Nullable —
    // ordinary views and pod/workspace surfaces leave it NULL. See 0166.
    // Two meanings, told apart by `exposedAt` (0276):
    //   project_id + exposed_at NULL = a surface PINNED to the project;
    //   project_id + exposed_at set  = SHARED with that project's members.
    // CHECK views_exposed_requires_project: exposed_at IS NULL OR project_id IS NOT NULL.
    projectId: uuid("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    // Exposure marker (0276): when / by whom the view was shared with `projectId`.
    exposedAt: timestamp("exposed_at", { mode: "date", withTimezone: true }),
    exposedBy: text("exposed_by"),

    // View type (extensible)
    type: text("type").notNull(),
    // 'whiteboard' | 'timeline' | 'kanban' | 'table' | 'mindmap' | 'graph'

    // Category (computed from type)
    // 'structured' = query-based views (table, kanban, graph, etc.)
    // 'canvas' = freeform views (whiteboard, mindmap)
    category: text("category").notNull(),

    // Metadata
    name: text("name").notNull(),
    description: text("description"),

    // NEW: Declared schema scope (stable anchor for deterministic defaults)
    scopeProfileIds: uuid("scope_profile_ids")
      .array()
      .references(() => profiles.id, { onDelete: "cascade" }), // FK array to profiles
    scopeMode: text("scope_mode"), // 'explicit' | 'observed' (optional)

    // NEW: Consolidated query (dynamic - filters/sorts/search)
    query: jsonb("query").default("{}"), // EntityQuery: { filters, sorts, search, limit, offset, groupBy }

    // NEW: Render overrides (deltas from defaults only)
    config: jsonb("config").default("{}"), // { hiddenColumns, visibleColumns, columnOrder, columnWidths, ... }

    // Legacy columns (kept for backward compatibility during migration)
    filter: jsonb("filter").default("{}"), // @deprecated - use query.filters
    sort: jsonb("sort").default("{}"), // @deprecated - use query.sorts
    columns: jsonb("columns").default("[]"), // @deprecated - columns computed from profiles
    layoutConfig: jsonb("layout_config").default("{}"), // @deprecated - use config

    // Content reference (stores actual view data as JSON)
    documentId: uuid("document_id").references(() => documents.id, {
      onDelete: "set null",
    }),

    // Canvas-specific fields (nullable for structured views)
    yjsRoomId: text("yjs_room_id"), // For real-time collaboration
    thumbnailUrl: text("thumbnail_url"), // Preview image

    // Optional: Schema snapshot cache (performance optimization)
    schemaSnapshot: jsonb("schema_snapshot"), // Cached property info from scopeProfileIds
    snapshotUpdatedAt: timestamp("snapshot_updated_at", {
      mode: "date",
      withTimezone: true,
    }),

    // Composition support (for composite views like bento grid)
    embeddedViewIds: uuid("embedded_view_ids").array(), // Views embedded in this view

    // Quick-access metadata (for listings, thumbnails, search)
    metadata: jsonb("metadata").default("{}").notNull(),
    // {
    //   thumbnail: 'url-to-thumbnail.png',
    //   entityCount: 10,
    //   lastEditedBy: 'user-123',
    //   bounds: { width: 1920, height: 1080 },
    //   // Legacy: viewConfig moved to query + config
    // }

    // Timestamps
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    // The board of a place (0166, made per person for the pod place by 0566):
    // ONE marked scoped surface per (type, space, project), plus the owner
    // only when the row names neither a space nor a project, so each person
    // has their own pod board and every other place one shared board. The
    // resolver (`services/whiteboards/scoped-board.ts`) converges a racing
    // second create on it. Declared here so the boot index check
    // (`findMissingIndexes`) refuses a pod that lacks it.
    scopedSurfaceUnique: uniqueIndex("views_scoped_surface_uniq_idx")
      .on(
        table.type,
        sql`COALESCE(${table.workspaceId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        sql`COALESCE(${table.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        sql`(CASE WHEN ${table.workspaceId} IS NULL AND ${table.projectId} IS NULL THEN ${table.userId} ELSE '' END)`
      )
      .where(sql`(${table.metadata}->>'scopedSurface') = 'true'`),
  })
);

// Generate Zod schemas (Single Source of Truth)
import { createInsertSchema, createSelectSchema } from "drizzle-zod";

export type View = typeof views.$inferSelect;
export type NewView = typeof views.$inferInsert;

/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const insertViewSchema = createInsertSchema(views);
/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const selectViewSchema = createSelectSchema(views);
