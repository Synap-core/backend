/**
 * User Preferences Schemas - UI-Specific Validation Only
 *
 * Database schemas come from @synap/database/schema
 * This file contains ONLY frontend/UI-specific Zod schemas
 */

import { z } from "zod";
import { CONSOLE_VIEW_AS } from "../console/index.js";
import {
  REVIEW_GROUP_BYS,
  REVIEW_LAYOUTS,
  type ReviewPackage,
} from "../proposals/review-package.js";

// ============================================================================
// UI-SPECIFIC SCHEMAS (Not in database)
// ============================================================================

// Custom Theme Schema (nested JSONB validation for UI)
export const CustomThemeSchema = z
  .object({
    colors: z
      .object({
        primary: z.string().optional(),
        accent: z.string().optional(),
        background: z.string().optional(),
        border: z.string().optional(),
        text: z.string().optional(),
      })
      .optional(),
    spacing: z
      .object({
        small: z.string().optional(),
        medium: z.string().optional(),
        large: z.string().optional(),
      })
      .optional(),
    radii: z
      .object({
        small: z.string().optional(),
        medium: z.string().optional(),
        large: z.string().optional(),
      })
      .optional(),
    animations: z
      .object({
        enabled: z.boolean().optional(),
        speed: z.enum(["slow", "normal", "fast"]).optional(),
      })
      .optional(),
  })
  .optional();

/**
 * `uiPreferences.review` — the person's review grouping and per-package
 * layouts (`ReviewPreferences`). Its own schema so the merge door
 * (`preferences.updateReview`) validates exactly this key.
 */
const reviewLayout = z.enum(REVIEW_LAYOUTS).optional();

export const ReviewPreferencesSchema = z.object({
  groupBy: z.enum(REVIEW_GROUP_BYS),
  // One optional key per package. Spelled out (not built from the list) so
  // the inferred type stays exact; `satisfies` fails the build when a package
  // is added without its key here.
  layouts: z
    .object({
      questions: reviewLayout,
      access: reviewLayout,
      releases: reviewLayout,
      "how-things-work": reviewLayout,
      "data-changes": reviewLayout,
      "hand-offs": reviewLayout,
      knowledge: reviewLayout,
      bookkeeping: reviewLayout,
      "heads-up": reviewLayout,
    } satisfies Record<ReviewPackage, unknown>)
    .optional(),
});

// UI Preferences Schema (nested JSONB validation for UI)
export const UIPreferencesSchema = z
  .object({
    sidebarCollapsed: z.boolean().optional(),
    panelPositions: z
      .record(
        z.string(),
        z.object({
          x: z.number(),
          y: z.number(),
        })
      )
      .optional(),
    lastActiveView: z.string().optional(),
    compactMode: z.boolean().optional(),
    fontSize: z.string().optional(),
    animations: z.boolean().optional(),
    defaultView: z.enum(["list", "grid", "timeline"]).optional(),
    /** Where to open entity detail: floating | side | modal */
    entityOpenMode: z.enum(["floating", "side", "modal"]).optional(),
    /**
     * The setup offers the person declined (decision 6fa8eb11). Declared here
     * because this object strips unknown keys: a later save would drop them.
     */
    declinedSetupOffers: z.array(z.string().max(300)).max(500).optional(),
    /**
     * The view a person prefers per kind (onboarding §2.3). Declared here
     * because this object strips unknown keys.
     */
    kindViews: z
      .record(
        z.string(),
        z.object({
          view: z.string(),
          type: z.string(),
          at: z.string(),
          source: z.enum(["onboarding", "settings"]),
        })
      )
      .optional(),
    /** How the person reviews: grouping + per-package layouts. */
    review: ReviewPreferencesSchema.optional(),
    /**
     * The person's own "View as" choice (and the older owner switch).
     * Declared here because this object strips unknown keys: a whole
     * `preferences.update` would otherwise drop it.
     */
    console: z
      .object({
        viewAs: z.enum(CONSOLE_VIEW_AS).optional(),
        showOperations: z.boolean().optional(),
      })
      .optional(),
  })
  .optional();

// Graph Preferences Schema (nested JSONB validation for UI)
export const GraphPreferencesSchema = z
  .object({
    forceSettings: z
      .object({
        linkDistance: z.number().optional(),
        chargeStrength: z.number().optional(),
        alphaDecay: z.number().optional(),
        velocityDecay: z.number().optional(),
      })
      .optional(),
    defaultFilters: z
      .object({
        entityTypes: z.array(z.string()).optional(),
        relationTypes: z.array(z.string()).optional(),
      })
      .optional(),
    zoom: z.number().optional(),
    pan: z
      .object({
        x: z.number(),
        y: z.number(),
      })
      .optional(),
    showMinimap: z.boolean().optional(),
  })
  .optional();

// ============================================================================
// API INPUT SCHEMAS (All fields optional for partial updates)
// ============================================================================

export const UpdatePreferencesInputSchema = z.object({
  theme: z.enum(["light", "dark", "system"]).optional(),
  customTheme: CustomThemeSchema,
  defaultTemplates: z.record(z.string(), z.string()).optional(),
  customEntityTypes: z.array(z.any()).optional(),
  entityMetadataSchemas: z
    .record(z.string(), z.record(z.string(), z.any()))
    .optional(),
  uiPreferences: UIPreferencesSchema,
  graphPreferences: GraphPreferencesSchema,
  onboardingCompleted: z.boolean().optional(),
  onboardingStep: z.string().optional(),
});
