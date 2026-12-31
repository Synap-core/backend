/**
 * A template's PROPERTY ROLES on one profile (founder decision D1): each
 * `properties[].role` (or `propertyDefs[].role`) a definition declares,
 * applied through the one role door (`declarePropertyRole`), for the create
 * door and the reconcile door alike.
 *
 * Fill-only on a REUSED profile (`keepExisting`): a role a person gave another
 * field since, or a field that already holds another role, is kept and said.
 * `status` is the kind's lifecycle: a field named in `lifecycle.property` is
 * already it (nothing to apply), any other field is refused, never declared a
 * second way.
 */
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import { declarePropertyRole } from "../services/properties/declare-property-role.js";
import { isPropertyRole } from "./property-role.js";

type Db = PostgresJsDatabase<typeof schema>;

export interface TemplatePropertyRolesReport {
  declared: Array<{ profile: string; property: string; role: string }>;
  refused: Array<{
    profile: string;
    property: string;
    role: string;
    reason: string;
  }>;
  /** A reused profile kept a role a person (or another template) set. */
  kept: Array<{
    profile: string;
    property: string;
    role: string;
    existing: string;
  }>;
}

export function emptyTemplatePropertyRolesReport(): TemplatePropertyRolesReport {
  return { declared: [], refused: [], kept: [] };
}

export async function applyTemplatePropertyRoles(
  db: Db,
  input: {
    profileId: string;
    profileSlug: string;
    properties: ReadonlyArray<{ slug: string; role?: unknown }>;
    /** The profile's `lifecycle.property`, when the template declares one. */
    lifecycleProperty?: string | null;
    keepExisting: boolean;
    /** Report what would be declared, and declare nothing. */
    dryRun?: boolean;
  },
  report: TemplatePropertyRolesReport
): Promise<void> {
  for (const prop of input.properties) {
    if (prop.role === undefined || prop.role === null) continue;
    const role = String(prop.role);
    const entry = { profile: input.profileSlug, property: prop.slug, role };
    if (!isPropertyRole(prop.role)) {
      report.refused.push({
        ...entry,
        reason: `"${role}" is not a property role`,
      });
      continue;
    }
    if (prop.role === "status") {
      if (prop.slug !== input.lifecycleProperty) {
        report.refused.push({
          ...entry,
          reason:
            "`status` is the kind's lifecycle: name this field in the profile's `lifecycle.property` instead",
        });
      }
      continue;
    }
    const result = await declarePropertyRole(db, {
      profileId: input.profileId,
      propertySlug: prop.slug,
      role: prop.role,
      keepExisting: input.keepExisting,
      ...(input.dryRun ? { dryRun: true } : {}),
    });
    if (result.status === "declared") report.declared.push(entry);
    else if (result.status === "kept")
      report.kept.push({ ...entry, existing: result.existing });
    else if (result.status === "refused")
      report.refused.push({ ...entry, reason: result.reason });
  }
}
