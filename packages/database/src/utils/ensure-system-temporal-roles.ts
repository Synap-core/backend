/**
 * The TEMPORAL ROLES of the core (system-seeded) kinds — decision 34706bfd.
 *
 * Which date of a core kind says when its records happen. A second pass of
 * the same boot call (`ensureSystemProfiles`), after the links it needs, as
 * the lifecycles are (`ensure-system-lifecycles.ts`).
 *
 * FILL-ONLY: `declareTemporalRole` with `keepExisting`, so a role a person
 * declared since (another date of the kind, or none) is never replaced. On a
 * pod that already held these kinds, migration 0474 seeded the same roles;
 * this pass gives them to a fresh pod. Template kinds declare their own roles
 * through their catalog templates, never here.
 */
import { and, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";
import { profiles, ProfileScope } from "../schema/profiles.js";
import type { TemporalRole } from "./temporal-role.js";
import { declareTemporalRole } from "../services/temporal/declare-temporal-role.js";

type Db = PostgresJsDatabase<typeof schema>;

export const SYSTEM_TEMPORAL_ROLES: ReadonlyArray<{
  profileSlug: string;
  propertySlug: string;
  role: TemporalRole;
}> = [
  { profileSlug: "task", propertySlug: "dueDate", role: "due" },
  { profileSlug: "event", propertySlug: "startDate", role: "start" },
  { profileSlug: "event", propertySlug: "endDate", role: "end" },
];

export interface EnsureSystemTemporalRolesResult {
  declared: string[];
  refused: Array<{ profileSlug: string; propertySlug: string; reason: string }>;
}

export async function ensureSystemTemporalRoles(
  db: Db
): Promise<EnsureSystemTemporalRolesResult> {
  const out: EnsureSystemTemporalRolesResult = { declared: [], refused: [] };
  for (const decl of SYSTEM_TEMPORAL_ROLES) {
    const [profile] = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(
        and(
          eq(profiles.slug, decl.profileSlug),
          eq(profiles.scope, ProfileScope.SYSTEM),
          eq(profiles.isActive, true)
        )
      )
      .limit(1);
    if (!profile) {
      out.refused.push({
        profileSlug: decl.profileSlug,
        propertySlug: decl.propertySlug,
        reason: "no system profile",
      });
      continue;
    }
    const r = await declareTemporalRole(db, {
      profileId: profile.id,
      propertySlug: decl.propertySlug,
      role: decl.role,
      keepExisting: true,
    });
    if (r.status === "refused") {
      out.refused.push({
        profileSlug: decl.profileSlug,
        propertySlug: decl.propertySlug,
        reason: r.reason,
      });
    } else if (r.status === "declared") {
      out.declared.push(`${decl.profileSlug}.${decl.propertySlug}`);
    }
  }
  return out;
}
