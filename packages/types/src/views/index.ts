/**
 * View Types
 *
 * Single source of truth for all view-related types.
 * Consolidated from multiple files for clarity.
 */

// Direct re-exports from schema definition (pure types)
export * from "./shown-columns.js";
export type { View, NewView } from "./schema.js";

// =============================================================================
// Core Types
// =============================================================================

export * from "./types.js";
export * from "./schemas.js";
export * from "./query.js";
export * from "./filters.js";
export * from "./config.js";
export * from "./config-schemas.js";
export * from "./config-types.js";
export * from "./view-type-enum.js";

import type { ViewTypeKey } from "../renderables/index.js";

// =============================================================================
// View Type Enum
// =============================================================================

/**
 * View types — DERIVED from the one renderables catalog
 * (`@synap-core/types/renderables` `VIEW_TYPE_KEYS`), never re-listed here.
 */
export type ViewType = ViewTypeKey;

// =============================================================================
// API Input Types
// =============================================================================

import type { EntityQuery } from "./query.js";

export interface CreateViewInput {
  workspaceId?: string;
  type: string;
  name: string;
  description?: string;
  // NEW: Scope profiles (required for structured views)
  scopeProfileIds?: string[];
  scopeMode?: "explicit" | "observed";
  // NEW: Consolidated query
  query?: EntityQuery;
  // NEW: Render config (overrides only)
  config?: Record<string, unknown>;
  // NEW: Embedded view IDs (for composite views)
  embeddedViewIds?: string[];
  // Canvas views: initialContent (for whiteboard, mindmap)
  initialContent?: unknown;
}

export interface UpdateViewInput {
  name?: string;
  description?: string;
  scopeProfileIds?: string[];
  scopeMode?: "explicit" | "observed";
  query?: EntityQuery;
  config?: Record<string, unknown>;
  embeddedViewIds?: string[];
  schemaSnapshot?: Record<string, unknown>;
  snapshotUpdatedAt?: Date;
}
