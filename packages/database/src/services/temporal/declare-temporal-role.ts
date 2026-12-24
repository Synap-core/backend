/**
 * DECLARING a temporal role (decision 34706bfd, option A) — the one write door
 * for "this DATE property says when this kind's (or role's) records happen".
 *
 * Sets `profile_properties.temporal_role` on the profile's link to the
 * property, then re-derives `entity_property_index` for every record of that
 * profile and its descendants through the database's one door
 * (`synap_index_entity`, migration 0479), in the same transaction: the role
 * is what puts a date in the index (`isIndexedProperty`), so a declaration
 * that left existing records out would make the window read miss them.
 *
 * Rules (each a refusal, returned, never thrown):
 *  - the property must be LINKED to this profile, once (base OR overlay);
 *  - it must be a `date` property;
 *  - one property per role per profile: declaring `due` on B moves it off A
 *    (the partial unique index `profile_properties_one_temporal_role_uniq`
 *    makes a second one a database refusal);
 *  - no ancestor may declare the SAME role on a DIFFERENT property (a child
 *    never adds a second `due` through inheritance), as for the lifecycle;
 *  - a link that already holds a semantic role (amount, title, reference,
 *    identifier: `utils/property-role.ts`) is refused: one role per link.
 *
 * `keepExisting` (a template or the system seeder applying onto a profile a
 * person may have changed): fill-only — never replaces a role the property or
 * the profile already has; answered `kept`, nothing written.
 *
 * `role: null` clears the property's role; the reindex drops its rows, except
 * for a descendant that declares the role itself.
 */
import { and, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../../schema/index.js";
import { profileProperties } from "../../schema/profile-properties.js";
import { propertyDefs } from "../../schema/property-defs.js";
import { ProfileRepository } from "../../repositories/profile-repository.js";
import {
  isTemporalRole,
  type TemporalRole,
} from "../../utils/temporal-role.js";

type Db = PostgresJsDatabase<typeof schema>;

export type DeclareTemporalRoleResult =
  | {
      status: "declared" | "unchanged" | "cleared";
      propertyDefId: string;
      /** Index rows written (declared) or dropped (cleared). */
      indexRows: number;
    }
  | { status: "kept"; existing: string }
  | { status: "refused"; reason: string };

export async function declareTemporalRole(
  db: Db,
  input: {
    profileId: string;
    propertySlug: string;
    role: TemporalRole | null;
    keepExisting?: boolean;
    /** Answer what it would do, and write nothing. */
    dryRun?: boolean;
  }
): Promise<DeclareTemporalRoleResult> {
  if (input.role !== null && !isTemporalRole(input.role)) {
    return {
      status: "refused",
      reason: `"${String(input.role)}" is not a temporal role (at, start, end, due)`,
    };
  }
  const links = await db
    .select({
      propertyDefId: profileProperties.propertyDefId,
      temporalRole: profileProperties.temporalRole,
      semanticRole: profileProperties.semanticRole,
      slug: propertyDefs.slug,
      valueType: propertyDefs.valueType,
    })
    .from(profileProperties)
    .innerJoin(
      propertyDefs,
      eq(propertyDefs.id, profileProperties.propertyDefId)
    )
    .where(eq(profileProperties.profileId, input.profileId));

  const target = links.filter((l) => l.slug === input.propertySlug);
  if (target.length !== 1) {
    return {
      status: "refused",
      reason:
        target.length === 0
          ? `"${input.propertySlug}" is not linked to this profile`
          : `"${input.propertySlug}" is linked more than once (base + overlay); declare on the base def`,
    };
  }
  const link = target[0];
  const holder =
    input.role === null
      ? undefined
      : links.find(
          (l) =>
            l.temporalRole === input.role &&
            l.propertyDefId !== link.propertyDefId
        );

  if (input.keepExisting) {
    if (link.temporalRole && link.temporalRole !== input.role) {
      return { status: "kept", existing: `${link.slug}:${link.temporalRole}` };
    }
    if (holder) {
      return {
        status: "kept",
        existing: `${holder.slug}:${holder.temporalRole}`,
      };
    }
  }

  if (input.role === null) {
    if (!link.temporalRole) {
      return {
        status: "unchanged",
        propertyDefId: link.propertyDefId,
        indexRows: 0,
      };
    }
    return db.transaction(async (tx) => {
      const t = tx as unknown as Db;
      await setRole(t, input.profileId, link.propertyDefId, null);
      return {
        status: "cleared" as const,
        propertyDefId: link.propertyDefId,
        indexRows: await reindexSubtree(t, input.profileId, link.propertyDefId),
      };
    });
  }

  // One role per link (`utils/property-role.ts`): a field that is already the
  // kind's amount, title, reference or identifier is not also its date.
  if (link.semanticRole) {
    if (input.keepExisting) {
      return { status: "kept", existing: `${link.slug}:${link.semanticRole}` };
    }
    return {
      status: "refused",
      reason: `"${input.propertySlug}" is already this kind's ${link.semanticRole}; clear that role first`,
    };
  }

  if (link.valueType !== "date") {
    return {
      status: "refused",
      reason: `"${input.propertySlug}" is a ${link.valueType} property; a temporal role needs a date`,
    };
  }

  // No second property with this role through inheritance.
  const hierarchy = await new ProfileRepository(db).getHierarchy(
    input.profileId
  );
  for (const ancestor of hierarchy.slice(0, -1)) {
    const declared = await db
      .select({ slug: propertyDefs.slug })
      .from(profileProperties)
      .innerJoin(
        propertyDefs,
        eq(propertyDefs.id, profileProperties.propertyDefId)
      )
      .where(
        and(
          eq(profileProperties.profileId, ancestor.id),
          eq(profileProperties.temporalRole, input.role)
        )
      );
    const other = declared.find((d) => d.slug !== input.propertySlug);
    if (other) {
      return {
        status: "refused",
        reason: `ancestor "${ancestor.slug}" already says "${other.slug}" is its ${input.role} date`,
      };
    }
  }

  if (link.temporalRole === input.role && !holder) {
    return {
      status: "unchanged",
      propertyDefId: link.propertyDefId,
      indexRows: 0,
    };
  }

  if (input.dryRun)
    return {
      status: "declared",
      propertyDefId: link.propertyDefId,
      indexRows: 0,
    };

  const role = input.role;
  return db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    // Move the role: the partial unique index allows one per (profile, role).
    if (holder) await setRole(t, input.profileId, holder.propertyDefId, null);
    await setRole(t, input.profileId, link.propertyDefId, role);
    return {
      status: "declared" as const,
      propertyDefId: link.propertyDefId,
      indexRows: await reindexSubtree(t, input.profileId, link.propertyDefId),
    };
  });
}

async function setRole(
  db: Db,
  profileId: string,
  propertyDefId: string,
  role: TemporalRole | null
): Promise<void> {
  await db
    .update(profileProperties)
    .set({ temporalRole: role })
    .where(
      and(
        eq(profileProperties.profileId, profileId),
        eq(profileProperties.propertyDefId, propertyDefId)
      )
    );
}

/**
 * Re-derive the index of every record of the profile and its descendants
 * through the database's one door (`synap_index_entity`, migration 0479),
 * the same one its trigger uses on every entity write. Each record gets the
 * index its OWN effective properties call for, so a descendant that declares
 * the role itself keeps its rows when an ancestor's role moves or is cleared.
 * Answers how many index rows the property holds for the subtree after it.
 */
async function reindexSubtree(
  db: Db,
  profileId: string,
  propertyDefId: string
): Promise<number> {
  const subtree = sql`WITH RECURSIVE subtree AS (
      SELECT id FROM profiles WHERE id = ${profileId}::uuid
      UNION
      SELECT p.id FROM profiles p JOIN subtree s ON p.parent_profile_id = s.id
    )`;
  // A kind with no record yet (a fresh pod's boot declaration) has nothing
  // to reindex: answer without calling the door.
  const found = rowsOf(
    await db.execute(sql`${subtree}
      SELECT 1 AS one FROM entities
       WHERE profile_id IN (SELECT id FROM subtree) LIMIT 1`)
  );
  if (found.length === 0) return 0;
  await db.execute(sql`${subtree}
    SELECT synap_index_entity(e.id) FROM entities e
     WHERE e.profile_id IN (SELECT id FROM subtree)`);
  const [count] = rowsOf(
    await db.execute(sql`${subtree}
      SELECT count(*)::int AS n FROM entity_property_index epi
        JOIN entities e ON e.id = epi.entity_id
       WHERE epi.property_def_id = ${propertyDefId}::uuid
         AND e.profile_id IN (SELECT id FROM subtree)`)
  );
  return Number(count?.n ?? 0);
}

function rowsOf(res: unknown): Array<Record<string, unknown>> {
  return Array.isArray(res)
    ? (res as Array<Record<string, unknown>>)
    : ((res as { rows?: Array<Record<string, unknown>> }).rows ?? []);
}
