/**
 * Property Merging Service
 *
 * Merges properties from multiple profiles for views.
 * Handles property discovery, merging, and indexing status.
 */

import { ProfileResolutionService } from "./profile-resolution-service.js";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import { isIndexedProperty } from "./property-index-service.js";

/**
 * Merged property from multiple profiles
 */
export interface MergedProperty {
  slug: string;
  propertyDefIds: string[]; // property_defs.id values (for indexing)
  valueType: string;
  indexed: boolean; // True when EVERY profile in scope indexes it (isIndexedProperty)
  profiles: string[]; // Profile IDs that have this property
  // UI hints from first profile (or merged)
  uiHints?: Record<string, unknown>;
  // Constraints (most restrictive)
  constraints?: Record<string, unknown>;
}

/**
 * Service to merge properties from multiple profiles
 */
export class PropertyMergingService {
  private profileResolution: ProfileResolutionService;

  constructor(db: PostgresJsDatabase<typeof schema>) {
    this.profileResolution = new ProfileResolutionService(db);
  }

  /**
   * Merge properties from multiple profiles (used by multi-profile views).
   *
   * When `workspaceId` is provided, overlay props owned by other workspaces
   * are excluded from the merge — a view rendered in workspace A sees A's
   * own overlays plus all base props, never B's overlays.
   *
   * `_db` is unused since `indexed` is derived from the declaration (it was
   * read for a `SELECT DISTINCT` over the whole `entity_property_index` on
   * every merge); kept so the callers' signature does not move.
   */
  async mergePropertiesFromProfiles(
    scopeProfileIds: string[],
    _db: PostgresJsDatabase<typeof schema>,
    workspaceId?: string | null
  ): Promise<Map<string, MergedProperty>> {
    if (scopeProfileIds.length === 0) {
      return new Map();
    }

    const merged = new Map<string, MergedProperty>();

    // Get effective properties from all profiles, through the workspace lens
    for (const profileId of scopeProfileIds) {
      const effectiveProps =
        await this.profileResolution.getEffectiveProperties(
          profileId,
          workspaceId
        );

      for (const prop of effectiveProps) {
        // prop.id is property_defs.id (from EffectiveProperty extends PropertyDef)
        const propertyDefId = prop.id;

        if (!merged.has(prop.slug)) {
          // First occurrence - add it
          merged.set(prop.slug, {
            slug: prop.slug,
            propertyDefIds: [propertyDefId],
            valueType: prop.valueType,
            // Derived from the declaration (`isIndexedProperty`, the rule the
            // index WRITER follows), never from a scan of the index itself.
            indexed: isIndexedProperty(prop),
            profiles: [profileId],
            uiHints: (prop.uiHints || {}) as Record<string, unknown>,
            constraints: (prop.constraints || {}) as Record<string, unknown>,
          });
        } else {
          // Property exists in multiple profiles
          const existing = merged.get(prop.slug)!;

          // Validate type compatibility
          if (existing.valueType !== prop.valueType) {
            // Conflict! Same slug, different types
            // Log warning but continue (use first type)
            console.warn(
              `Property "${prop.slug}" has different types across profiles:`,
              `${existing.valueType} vs ${prop.valueType}. Using first type.`
            );
          }

          // Add propertyDefId to list
          existing.propertyDefIds.push(propertyDefId);

          // The indexed path reads `propertyDefId IN (...)` for EVERY profile
          // in scope: it is trusted only when each profile indexes its def,
          // else one profile's rows would silently drop out of the filter
          // (the JSONB path answers it instead).
          if (!isIndexedProperty(prop)) {
            existing.indexed = false;
          }

          // Add profile to list
          existing.profiles.push(profileId);

          // Merge UI hints (prefer more specific/later profile)
          if (prop.uiHints && Object.keys(prop.uiHints).length > 0) {
            existing.uiHints = {
              ...existing.uiHints,
              ...prop.uiHints,
            };
          }

          // Merge constraints (most restrictive)
          if (prop.constraints) {
            existing.constraints = this.mergeConstraints(
              (existing.constraints || {}) as Record<string, unknown>,
              prop.constraints as Record<string, unknown>
            );
          }
        }
      }
    }

    return merged;
  }

  /**
   * Merge constraints (most restrictive wins)
   */
  private mergeConstraints(
    existing: Record<string, unknown>,
    incoming: Record<string, unknown>
  ): Record<string, unknown> {
    const merged = { ...existing };

    for (const [key, value] of Object.entries(incoming)) {
      if (key === "required") {
        // Most restrictive: if either is required, result is required
        merged[key] = existing[key] || value;
      } else if (key === "min" || key === "max") {
        // Most restrictive: min = max of both, max = min of both
        if (key === "min") {
          merged[key] = Math.max(
            (existing[key] as number) || -Infinity,
            (value as number) || -Infinity
          );
        } else {
          merged[key] = Math.min(
            (existing[key] as number) || Infinity,
            (value as number) || Infinity
          );
        }
      } else {
        // Other constraints: incoming takes precedence
        merged[key] = value;
      }
    }

    return merged;
  }

  // Note: the old `resolvePropertyDefIds` and `isPropertyIndexed` helpers
  // were removed as part of Phase 2 — both were thin wrappers around
  // `mergePropertiesFromProfiles` and caused the filter compiler to merge
  // twice per query. Callers read `propertyDefIds` and `indexed` directly
  // from the `MergedProperty` returned by `mergePropertiesFromProfiles`.
}
