/**
 * Renderer Bindings — the ONE store for "which renderer answers for this
 * subject", layered ABOVE the three legacy stores it is meant to replace:
 * `workspaces.settings.profileRenderers`, `profiles.defaultRenderers`, and the
 * deprecated `profiles.default_(list|detail|dashboard)_renderer` columns.
 *
 * ⚠️ STALENESS CORRECTED 2026-09-07. This header previously read "INERT ON
 * ARRIVAL … there is no writer", which was true only for the wave that landed
 * the table. **The writer now exists** and is a single door:
 * `packages/api/src/services/profiles/set-profile-renderer.ts` — shared by the
 * Hub REST route, the `profile/renderer.set` proposal executor, tRPC, and MCP
 * `synap_promote_cell_to_renderer`. The table is NO LONGER empty on a pod where
 * anyone has promoted a cell, and the new rungs below DO answer.
 *
 * The correction is recorded rather than silently deleted because the stale
 * sentence actively misled a reader into believing the feature was unbuilt.
 * (Migration `0243_renderer_bindings.sql` carries the same stale sentence and is
 * deliberately NOT edited — an applied migration is a historical record of what
 * ran, and it was accurate when written. This file is the live documentation.)
 *
 * A binding says: for this scope (one user, one project, one workspace, or
 * the whole pod), for this subject (a whole KIND, or one object), for this
 * content kind — use this `RendererRef`. Resolution walks the ladder MOST
 * SPECIFIC FIRST:
 *
 *   user·object → user·kind → project·object → project·kind
 *   → workspace·object → workspace·kind → pod·object → pod·kind
 *   → (legacy stores) → hardcoded fallback
 *
 * The two `project` rungs (migration 0487, founder 7 Dec 2026: "inside a
 * project the project's choice beats the space's") answer only when the host
 * passes a project context the caller can read; without one the ladder is
 * exactly the six rungs it was before.
 *
 * `subject_kind` for an ENTITY is the PROFILE SLUG — deliberately the same key
 * existing callers already pass, so nothing has to learn a second vocabulary.
 * Every non-entity subject uses its object-nav kind string (`capability`,
 * `session`, `automation`, `playbook`, …), the same tokens `objectNavTarget`
 * routes on.
 *
 * Shape mirrors `governance_rules` (0215) and `config_settings` (0235): scoped
 * rows a specificity-ranking resolver reads, `revoked_at` as a tombstone rather
 * than a DELETE (so a revocation is history, not an erasure), and
 * `source_proposal_id` lineage for a row minted by a proposal approval.
 *
 * WHOLE-KIND ONLY (decision 2026-09-07, founder). `subject_id` above can in
 * principle pin one OBJECT rather than a whole kind — the `·object` rungs in
 * the resolution ladder exist and stay read-side — but the write door
 * (`setProfileRenderer` in `packages/api/src/services/profiles/
 * set-profile-renderer.ts`) REFUSES any non-null `subject_id`, unconditionally,
 * for every scope. Six prior-art systems were checked before deciding this:
 * Salesforce Lightning page assignment, ServiceNow view rules, Dynamics forms,
 * VS Code editor associations, Notion, and Backstage — every one of them stops
 * layout/renderer assignment at the class (kind) and refuses a per-instance
 * override. No Synap caller needs one today, and the three legacy stores this
 * table replaces already cannot express one. The column and the read rungs
 * stay in place — a future revisit only has to lift the write-door refusal,
 * not re-add a column or a resolver rung.
 *
 * ONE EXCEPTION (2026-11-09): a target whose renderer IS one object's page —
 * a playbook or a view (`packages/api/src/services/renderers/
 * renderer-targets.ts`) — may be bound per object. A playbook or a view is a
 * definition, not an entity instance; its page is what a person asks a custom
 * UI for, the shape a capability's page-set always had.
 */

import {
  pgTable,
  pgEnum,
  uuid,
  text,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { workspaces } from "./workspaces.js";
import { projects } from "./projects.js";
import type { RendererRef } from "../services/profile-resolution-service.js";

/**
 * Which scope a binding attaches at, ordered general → specific by the resolver
 * (pod < workspace < project < user). `user` is the personal override: MY
 * choice for this subject, invisible to everyone else. `project` (0487) is a
 * project's choice, read only inside that project and only by someone who can
 * read the project.
 */
export const rendererBindingScopeEnum = pgEnum("renderer_binding_scope", [
  "user",
  "workspace",
  "pod",
  "project",
]);
export const RENDERER_BINDING_SCOPES = rendererBindingScopeEnum.enumValues;
export type RendererBindingScope = (typeof RENDERER_BINDING_SCOPES)[number];

/**
 * WHICH HOST renders the binding — the surface dimension (migration 0299).
 *
 *   - `app`     — the in-app renderer (browser + relay). Every row written
 *                 before 0299 is this, and it is the column default.
 *   - `mcp-app` — an OUTSIDE agent host (Claude, ChatGPT) rendering Synap UI
 *                 inline via MCP Apps. The bound cell must be a
 *                 `rendererType: "mcp-app"` cell (a self-contained HTML
 *                 document); `resolveSurfaceRenderer` refuses any other.
 *
 * The two surfaces never see each other's rows: the in-app ladder
 * (`getEffectiveRendererWithSource`) reads `app` ONLY, so an `mcp-app` binding
 * can never be served to the browser/relay renderer, and vice versa. Kept
 * `text`, not a DB enum, for the same reason `content_kind` is.
 */
export const RENDERER_SURFACES = ["app", "mcp-app"] as const;
export type RendererSurface = (typeof RENDERER_SURFACES)[number];
/** The surface every pre-0299 row and every legacy caller means. */
export const DEFAULT_RENDERER_SURFACE: RendererSurface = "app";

export const rendererBindings = pgTable(
  "renderer_bindings",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    scopeKind: rendererBindingScopeEnum("scope_kind").notNull(),
    // Set when scopeKind = 'user' (DB CHECK below).
    userId: text("user_id"),
    // Set when scopeKind = 'workspace' (DB CHECK below). Cascades — a deleted
    // workspace's bindings are meaningless, never orphans a resolver reads.
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    // Set when scopeKind = 'project' (DB CHECK below, 0487). Cascades for the
    // same reason as `workspace_id`.
    projectId: uuid("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),

    /** Entity subjects: the profile slug. Everything else: the object-nav kind. */
    subjectKind: text("subject_kind").notNull(),
    /** NULL = the whole KIND; a value pins one object. */
    subjectId: text("subject_id"),
    /**
     * A `ProfileRendererContentKind` (entity-detail | entity-card |
     * entity-profile | collection). Kept `text`, not a DB enum, so a new
     * content kind is a code change and not a migration — the same reasoning
     * 0238/0240 use for their vocabularies.
     */
    contentKind: text("content_kind").notNull(),

    /** A {@link RendererSurface}. Defaults to the in-app surface (0299). */
    surface: text("surface").$type<RendererSurface>().notNull().default("app"),

    /** The bound renderer itself (cell | view | declarative | …). */
    ref: jsonb("ref").$type<RendererRef>().notNull(),

    sourceProposalId: uuid("source_proposal_id"),

    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    revokedAt: timestamp("revoked_at", { mode: "date", withTimezone: true }),
  },
  (table) => ({
    /**
     * A 'user' row without an owner is unreadable by construction (the
     * visibility predicate floors user rows on `user_id`), and a 'workspace'
     * row without a workspace would silently widen into a pod row. Both are
     * refused at the DB rather than trusted to a write door. A 'project' row
     * without a project is refused the same way (0487; compared as text so
     * the migration that adds the enum value can use it in one transaction).
     */
    scopeOwnerCheck: check(
      "renderer_bindings_scope_owner_check",
      sql`
      (scope_kind = 'user'      AND user_id IS NOT NULL) OR
      (scope_kind = 'workspace' AND workspace_id IS NOT NULL) OR
      (scope_kind::text = 'project' AND project_id IS NOT NULL) OR
      (scope_kind = 'pod')
    `
    ),

    /**
     * ONE active binding per (scope, owner, subject, content kind, surface) —
     * `surface` joined the key in 0299 so an in-app and an MCP-App binding for
     * the same subject coexist; `project_id` joined it in 0487. `coalesce`
     * over the nullable owner/subject columns because NULLs never collide in a
     * plain UNIQUE — without it two active whole-KIND pod bindings could
     * coexist and make resolution order-dependent.
     */
    activeUnique: uniqueIndex("renderer_bindings_active_unique")
      .on(
        table.scopeKind,
        sql`coalesce(${table.userId}, '')`,
        sql`coalesce(${table.workspaceId}::text, '')`,
        sql`coalesce(${table.projectId}::text, '')`,
        table.subjectKind,
        sql`coalesce(${table.subjectId}, '')`,
        table.contentKind,
        table.surface
      )
      .where(sql`${table.revokedAt} IS NULL`),

    /** Resolver's primary lookup; the ladder ranks the matches in code. */
    subjectIdx: index("renderer_bindings_subject_idx")
      .on(table.subjectKind, table.contentKind)
      .where(sql`${table.revokedAt} IS NULL`),

    sourceProposalIdx: index("renderer_bindings_source_proposal_idx").on(
      table.sourceProposalId
    ),

    /** A project's rows (0487): the cascade on delete, and a project's looks. */
    projectIdx: index("renderer_bindings_project_idx")
      .on(table.projectId)
      .where(sql`${table.projectId} IS NOT NULL`),
  })
);

export type RendererBinding = typeof rendererBindings.$inferSelect;
export type NewRendererBinding = typeof rendererBindings.$inferInsert;
