/**
 * Profile Properties Junction Table
 *
 * Links profiles to property definitions.
 * Defines which properties are available for each profile, with requirements and defaults.
 */

import {
  pgTable,
  uuid,
  boolean,
  text,
  jsonb,
  integer,
  primaryKey,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { profiles } from "./profiles.js";
import { propertyDefs } from "./property-defs.js";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import type { TemporalRole } from "../utils/temporal-role.js";
import type { SemanticRole } from "../utils/property-role.js";

export const profileProperties = pgTable(
  "profile_properties",
  {
    // Foreign keys (composite primary key)
    profileId: uuid("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    propertyDefId: uuid("property_def_id")
      .notNull()
      .references(() => propertyDefs.id, { onDelete: "cascade" }),

    // Property configuration
    required: boolean("required").default(false).notNull(),
    defaultValue: jsonb("default_value"), // Default value for this property in this profile

    // Display order (for UI)
    displayOrder: integer("display_order").default(0).notNull(),

    // LIFECYCLE (0319, W12): this property IS the profile's lifecycle. At most
    // one per profile — `profile_properties_one_lifecycle_uniq` (partial unique
    // on profile_id WHERE is_lifecycle). Its options live on the def at
    // `constraints.enumOptions` (`utils/property-enum.ts`, the one mapper).
    isLifecycle: boolean("is_lifecycle").default(false).notNull(),

    // TEMPORAL ROLE (0477, decision 34706bfd): this DATE property says when
    // the profile's records happen — `at | start | end | due`
    // (`utils/temporal-role.ts`). Null = no role (a history date, or not a
    // date). At most one property per role per profile —
    // `profile_properties_one_temporal_role_uniq`. Declared through
    // `declareTemporalRole` (`services/temporal/declare-temporal-role.ts`).
    temporalRole: text("temporal_role").$type<TemporalRole>(),

    // PROPERTY ROLE, semantic half (0551, founder decision D1): this property
    // is the profile's `amount | reference | title | identifier`
    // (`utils/property-role.ts`; the temporal roles stay above, `status` is
    // `isLifecycle`). Null = none. At most one property per role per profile —
    // `profile_properties_one_semantic_role_uniq`. Declared through
    // `declarePropertyRole` (`services/properties/declare-property-role.ts`).
    semanticRole: text("semantic_role").$type<SemanticRole>(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.profileId, table.propertyDefId] }),
    profileIdx: index("profile_properties_profile_id_idx").on(table.profileId),
    propertyDefIdx: index("profile_properties_property_def_id_idx").on(
      table.propertyDefId
    ),
    oneLifecycleUniq: uniqueIndex("profile_properties_one_lifecycle_uniq")
      .on(table.profileId)
      .where(sql`${table.isLifecycle}`),
    oneTemporalRoleUniq: uniqueIndex(
      "profile_properties_one_temporal_role_uniq"
    )
      .on(table.profileId, table.temporalRole)
      .where(sql`${table.temporalRole} IS NOT NULL`),
    oneSemanticRoleUniq: uniqueIndex(
      "profile_properties_one_semantic_role_uniq"
    )
      .on(table.profileId, table.semanticRole)
      .where(sql`${table.semanticRole} IS NOT NULL`),
  })
);

export type ProfileProperty = typeof profileProperties.$inferSelect;
export type NewProfileProperty = typeof profileProperties.$inferInsert;

/**
 * @internal For monorepo usage - enables schema composition in API layer
 */
export const insertProfilePropertySchema =
  createInsertSchema(profileProperties);
export const selectProfilePropertySchema =
  createSelectSchema(profileProperties);
