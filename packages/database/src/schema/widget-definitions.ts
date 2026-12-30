/**
 * Widget Definitions Schema
 *
 * Stores widget type definitions for the dynamic bento widget registry.
 * - workspaceId = null → system-wide built-in widgets
 * - workspaceId set → workspace-specific custom widgets (AI-generated or iframe)
 *
 * configSchema (JSONSchema) drives:
 *   1. IS config generation/validation
 *   2. Settings form auto-generation in the frontend
 */

import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  boolean,
  integer,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  CONTENT_KINDS,
  type ContentKind,
  type Placement,
} from "@synap-core/types/renderables";
import type { AnchorKind } from "@synap-core/types/surfaces";
import type {
  CellBridgeDeclaredReads,
  CellBridgeDeclaredWrites,
} from "@synap-core/types/cell-bridge";
import { workspaces } from "./workspaces.js";

export type WidgetRendererType =
  "builtin" | "iframe" | "native" | "frame" | "mcp-app";

/**
 * The rendering mechanisms a PACKAGE may carry on a cell — the ONE allowlist
 * every package/marketplace door (publish zod, install appliers, export) reads,
 * so a new mechanism is added once and cannot be dropped at one hop.
 *
 *   - `frame`   — sandboxed ESM React cell (in-app).
 *   - `iframe`  — raw HTML document (in-app).
 *   - `mcp-app` — a complete, self-contained HTML document served to OUTSIDE
 *                 agent hosts (Claude, ChatGPT) as an MCP App, chosen through
 *                 a `renderer_bindings` row on the `mcp-app` surface.
 *
 * `builtin` is absent (HOST code, not package payload); `native` is absent by
 * construction everywhere (NATIVE_RENDERER_REJECTED).
 */
export const PACKAGE_CELL_RENDERER_TYPES = [
  "iframe",
  "frame",
  "mcp-app",
] as const;
export type PackageCellRendererType =
  (typeof PACKAGE_CELL_RENDERER_TYPES)[number];

/** True iff `value` is a mechanism a package may carry. Unknown values are dropped by callers, never forwarded. */
export function isPackageCellRendererType(
  value: unknown
): value is PackageCellRendererType {
  return (
    typeof value === "string" &&
    (PACKAGE_CELL_RENDERER_TYPES as readonly string[]).includes(value)
  );
}

/**
 * Trust level of a widget/cell definition — the server-side authority for
 * whether a framed view's mutation may execute directly or must propose.
 *
 * Mirrors `AppTrustLevel` from `@synap-core/overlay-protocol`. Trust is
 * assigned by a human-approved event (marketplace install) — NEVER self-claimed
 * by the frame and NEVER taken from a request body.
 *
 *   - "trusted"   → first-party / user-authored: may act directly in-envelope.
 *   - "installed" → human-approved marketplace install: proposes.
 *   - "generated" → AI-generated, unreviewed: proposes (most conservative).
 *
 * Default is the most conservative ("generated") so an un-migrated or
 * unspecified row can never write directly.
 */
export type WidgetTrustLevel = "trusted" | "installed" | "generated";

/**
 * Where a stored cell type stands (migration 0457). `active` = placeable,
 * `retired` = uninstalled (kept for history and undo). Backfilled from
 * `is_active`; the writers that flip `is_active` write it too.
 *
 * A cell waiting on a person's approval is NOT a row: it lives in its pending
 * `cell/define` proposal until approved (`defineCell` writes no row before
 * that), and "proposed" is derived from those proposals at read time (the
 * frame read door's `{kind: "proposal"}` surface runs one in review). A
 * `proposed` row would clash with the `(type_key, workspace_id)` unique index
 * (a proposed REVISION of an active cell has nowhere to live), with every
 * reader that filters on `is_active`, and with peer sync, which maps any
 * inactive row to `retired` (impact map 7f6aca0c §c). The `draft` and
 * `proposed` values migration 0457 named were never written and are gone
 * (plan 98b7dd37 wave 1); the column has no CHECK, so no migration.
 */
export const CELL_TYPE_STATUSES = ["active", "retired"] as const;
export type CellTypeStatus = (typeof CELL_TYPE_STATUSES)[number];

/**
 * Functional role of a widget/cell definition — what surface it targets.
 *
 *   - "widget"          → bento add-block picker item (the default)
 *   - "view-renderer"   → renders a typed view (e.g. custom kanban board)
 *   - "entity-renderer" → renders a profile's entity detail page
 *   - "panel"           → side or floating panel surface
 */
export type WidgetRole =
  "widget" | "view-renderer" | "entity-renderer" | "panel";

/**
 * Content kind — the single de-conflated taxonomy for WHAT a cell renders. It
 * REPLACES `role` (which conflated content with placement). DISTINCT from
 * `rendererType` (the rendering MECHANISM: frame/builtin/iframe/native).
 * Declared ONCE, as `CONTENT_KINDS` in `@synap-core/types/renderables`, and
 * re-exported here.
 *
 *   - "entity-detail"  → renders ONE entity (its full page)
 *   - "entity-card"    → renders ONE entity (its small, embeddable block)
 *   - "entity-profile" → renders the WHOLE profile/type (its dashboard / home)
 *   - "collection"     → renders a view of MANY entities
 *   - "widget"         → generic, content-agnostic — the DEFAULT; never a
 *                        profile assignment, only placeable
 *   - "document"       → renders ONE text document (a bundle's document cell,
 *                        a document's look); no profile assignment
 *   - "command-bar"    → renders the host's command bar (the host slot a
 *                        binding of `command-bar` names); no profile assignment
 *
 * The column is plain `text` with no CHECK (migration 0111), so widening the
 * list needs no migration. Every zod door that accepts a `contentKind` MUST
 * build its enum from this const (`z.enum(CONTENT_KINDS)`) rather than
 * retyping the literals: a hand-copied projection has already drifted
 * once (`entity-card` existed here but not in the Control Plane's publish
 * schema, so an entity-card cell could not be shipped as a package at all).
 */
export { CONTENT_KINDS, type ContentKind };

export const widgetDefinitions = pgTable(
  "widget_definitions",
  {
    id: uuid("id").defaultRandom().primaryKey(),

    /** Unique type key within scope, e.g. "entity-list", "win-rate-gauge" */
    typeKey: text("type_key").notNull(),

    /**
     * NULL = pod-wide (installed for every workspace). Built-ins are NOT rows:
     * the pod reads them from `@synap-core/types/renderables` in-process.
     * Set = workspace-specific custom widget.
     */
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),

    // ── Display ──────────────────────────────────────────────────────────

    name: text("name").notNull(),
    description: text("description"),

    /** Lucide icon name, e.g. "bar-chart-3" */
    icon: text("icon"),

    /** Grouping label: "core" | "data" | "ai" | "app-specific" */
    category: text("category"),

    // ── Renderer ─────────────────────────────────────────────────────────

    /** "builtin" = precompiled React component; "iframe" = sandboxed HTML */
    rendererType: text("renderer_type")
      .notNull()
      .default("builtin")
      .$type<WidgetRendererType>(),

    /**
     * Full HTML document for iframe widgets (includes SynapWidget SDK).
     * NULL for built-ins — they are resolved by the frontend cell registry.
     */
    rendererSource: text("renderer_source"),

    /**
     * Original JSX/TSX source code for native widgets.
     * Stored for editing — the compiled bundle is in bundleSource.
     * NULL for built-ins and iframe widgets.
     */
    source: text("source"),

    /**
     * Compiled IIFE bundle for native widgets.
     * Generated by the widget compiler from `source`.
     * The bundle reads shared deps from window.__SYNAP_MODULES__.
     * NULL for built-ins and iframe widgets.
     */
    bundleSource: text("bundle_source"),

    // ── Config schema ────────────────────────────────────────────────────

    /**
     * JSONSchema describing the per-instance config this widget accepts.
     * Stored as JSONB; used for IS config validation + settings form auto-gen.
     */
    configSchema: jsonb("config_schema")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),

    /** Sensible defaults applied when a new block is created. */
    defaultConfig: jsonb("default_config")
      .$type<Record<string, unknown>>()
      .default({}),

    /** Default grid size in 12-column units. */
    defaultSize: jsonb("default_size")
      .$type<{ w: number; h: number }>()
      .notNull()
      .default({ w: 6, h: 4 }),

    /** Minimum grid size; optional. */
    minSize: jsonb("min_size").$type<{ w: number; h: number }>(),

    /**
     * npm package version pins for frame widgets.
     * e.g. { 'recharts': '2.12.0' }
     * NULL for non-frame widgets.
     */
    deps: jsonb("deps").$type<Record<string, string>>().default({}),

    // ── Lifecycle ────────────────────────────────────────────────────────

    isActive: boolean("is_active").notNull().default(true),
    version: text("version").default("1.0.0"),

    /**
     * Server-side trust authority for governing this definition's writes.
     * Set by the human-approved install/publish path, never self-claimed.
     * Conservative default: "generated" → a framed view always proposes
     * unless an approval event has elevated it.
     */
    trustLevel: text("trust_level")
      .notNull()
      .default("generated")
      .$type<WidgetTrustLevel>(),

    /** @deprecated Use `rendererType`. Kept during transition (migration 0111). */
    role: text("role").notNull().default("widget").$type<WidgetRole>(),

    /**
     * Content kind — the de-conflated taxonomy: WHAT this cell renders + which
     * profile assignment it fills (distinct from `rendererType`, the rendering
     * mechanism). The creator (AI generator / importer) selects it; defaults to
     * the content-agnostic `widget`. See migration 0111.
     */
    contentKind: text("content_kind")
      .notNull()
      .default("widget")
      .$type<ContentKind>(),

    /**
     * View-type affinity when this cell acts as a VIEW RENDERER, e.g.
     * `["list", "table"]`. Mirrors `CellRegistration.viewRenderer.viewTypes` in
     * `@synap-core/cell-runtime` — the browser's frame-cell registration copies
     * it straight onto the registration.
     *
     * The render chokepoint (`StructuredViewRenderer`) honours a per-view
     * `rendererRef: { kind: "cell", cellKey }` binding ONLY when the resolved
     * registration is sandboxed (`runtime === "frame"`) AND declares the view's
     * type here; the "Rendering style" picker offers the cell under the same
     * rule. Without this column an installed renderer could satisfy neither.
     *
     * NULL / empty = declares NO affinity → the registration omits
     * `viewRenderer` and the view falls through to the first-party adapter.
     *
     * NOT a `runtime` column: `CellRegistration.runtime` is DERIVED from
     * `rendererType` (`"frame"` → `"frame"`, else `"direct"`), so the rendering
     * mechanism keeps exactly one authority. See migration 0221.
     */
    viewRendererViewTypes: jsonb("view_renderer_view_types").$type<string[]>(),

    /**
     * Origins this cell's SANDBOXED FRAME is allowed to reach, e.g.
     * `["https://api.vendor.com"]`. Declared by the PACKAGE that ships the cell
     * (`PackageCellDef.externalHosts`) or allowed by the person who saves it
     * (below), and carried verbatim to
     * `buildFrameCsp` in `@synap-core/cell-runtime`, which adds them to the
     * per-frame `connect-src` / `img-src` and to NOTHING else.
     *
     * NULL / empty = the frame is network-contained: `connect-src` names no
     * external origin, so fetch/XHR/WebSocket/EventSource out of the cell are
     * all refused and its only data path is the governed host bridge. That is
     * the default and the safe state; this column only ever WIDENS it.
     *
     * Egress is a grant only a PERSON gives, after they have seen the list, and
     * they give it in one of two places:
     *   - installing a package (`installCellFromDefinition`, after
     *     `EgressDisclosure` has shown them the list);
     *   - saving a cell from their own browser session (tRPC
     *     `widgetDefinitions.upsert`; founder, 30 Dec 2026, decision 5085b77b).
     *     The yes names the fingerprint of the exact source and list shown
     *     (`services/cells/cell-sites.ts`).
     * Deliberately NOT accepted by the AI cell-define doors
     * (`POST /cells/define`, `synap_create_cell`), nor from any key on `upsert`:
     * an agent authoring a cell must not be able to widen its own frame.
     *
     * Changing the list on an existing row DEMOTES `trust_level` back to
     * `generated`, mirroring `allowedHostsChanged` for skills. See migration 0249.
     */
    externalHosts: jsonb("external_hosts").$type<string[]>(),

    /**
     * sha256 (hex) of the cell's CONTENT as stored: mechanism, source, runtime
     * deps and egress grant (`cellContentFingerprint`,
     * `@synap/api` `services/cells/cell-content-fingerprint.ts`). Written by
     * `defineCell`, the one writer, from the row as written, so a person's
     * approval (or an operator's own write) is tied to exactly this content
     * (decision Q9, approval per fingerprint).
     *
     * NULL = written before fingerprints (migration 0396, no backfill: the next
     * write stamps it), or replicated from another pod (`routers/sync.ts`
     * clears it: nobody approved that content here).
     */
    contentSha256: text("content_sha256"),

    /**
     * The reads this cell type's frame DECLARES it makes
     * (`CellBridgeDeclaredReads`, `@synap-core/types/cell-bridge`): a subset
     * of the ceiling `CELL_BRIDGE_READ_OPS`, checked by the server on its one
     * frame read door (`surfaces.frameRead`, Hub `POST /frame/read`), which
     * refuses a read outside it (`FRAME_READ_UNDECLARED`).
     *
     * NULL = declares nothing: the door refuses every read (as `[]`, logged
     * `declared: false`; finding e8258461). Every write stores a declaration
     * (`defineCell`: the writer's, else the read ops the source names; a
     * synced row: its source's), and conversion `d1.surfaces.cell-reads`
     * filled the rows written before. `[]` = reads nothing. See migration
     * 0456.
     */
    reads: jsonb("reads").$type<CellBridgeDeclaredReads>(),

    /**
     * The writes this cell type's frame DECLARES (`CellBridgeDeclaredWrites`,
     * a subset of `CELL_BRIDGE_WRITE_OPS`). Stored for the hosts to check;
     * the server does not enforce it yet (a frame write still goes through
     * the governed doors and the cell type's trust). NULL = declares nothing.
     */
    writes: jsonb("writes").$type<CellBridgeDeclaredWrites>(),

    /**
     * Where this cell type stands: active | retired
     * (`CELL_TYPE_STATUSES`; a proposed cell is a pending proposal, never a
     * row). Backfilled from `is_active` (migration 0457);
     * written with it by every writer that flips it.
     */
    status: text("status").notNull().default("active").$type<CellTypeStatus>(),

    /** The markdown a host without this cell shows (the catalog's `fallback`). NULL = none. */
    fallback: text("fallback"),

    /** The bodies it may be placed in (the catalog's `placements`). NULL = every placement. */
    placements: jsonb("placements").$type<Placement[]>(),

    /** The objects it may be anchored to (`AnchorKind`). NULL = any. */
    anchorKinds: jsonb("anchor_kinds").$type<AnchorKind[]>(),

    /**
     * The kept version this row holds now: `widget_definition_versions.version`
     * of this cell (migration 0480). Set only by `recordCellVersion`
     * (`@synap/api` `services/cells/cell-versions.ts`), in the transaction of
     * the write it records.
     *
     * NULL = no kept version describes the row: a row replicated from another
     * pod (`routers/sync.ts` clears it on every replicated write, as it clears
     * `content_sha256`). Its next local write records the next version.
     */
    liveVersion: integer("live_version"),

    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    /** typeKey is unique within a workspace scope (null = system) */
    typeKeyWorkspaceUniq: uniqueIndex("widget_def_type_key_workspace_uniq").on(
      table.typeKey,
      table.workspaceId
    ),

    workspaceIdIdx: index("widget_def_workspace_id_idx").on(table.workspaceId),
    isActiveIdx: index("widget_def_is_active_idx").on(table.isActive),
  })
);

export type WidgetDefinition = typeof widgetDefinitions.$inferSelect;
export type NewWidgetDefinition = typeof widgetDefinitions.$inferInsert;
