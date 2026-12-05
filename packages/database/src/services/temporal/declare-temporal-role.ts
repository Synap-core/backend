/**
 * DECLARING a temporal role (decision 34706bfd, option A) — the one write door
 * for "this DATE property says when this kind's (or role's) records happen".
 *
 * Sets `profile_properties.temporal_role` on the profile's link to the
 * property, then brings `entity_property_index` in line for that profile and
 * its descendants, in the same transaction: the role is what puts a date in
 * the index (`isIndexedProperty`), so a declaration that left existing records
 * out of the index would make the window read silently miss them.
 *
 * Rules (each a refusal, returned, never thrown):
 *  - the property must be LINKED to this profile, once (base OR overlay);
 *  - it must be a `date` property;
 *  - one property per role per profile: declaring `due` on B moves it off A
 *    (the partial unique index `profile_properties_one_temporal_role_uniq`
 *    makes a second one a database refusal);
 *  - no ancestor may declare the SAME role on a DIFFERENT property (a child
 *    never adds a second `due` through inheritance), as for the lifecycle.
 *
 * `keepExisting` (a template or the system seeder applying onto a profile a
 * person may have changed): fill-only — never replaces a role the property or
 * the profile already has; answered `kept`, nothing written.
 *
 * `role: null` clears the property's role and drops its index rows.
 */
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../../schema/index.js";
import { profileProperties } from "../../schema/profile-properties.js";
import { propertyDefs } from "../../schema/property-defs.js";
import { ProfileRepository } from "../../repositories/profile-repository.js";
import {
  isTemporalRole,
  type TemporalRole,
} from "../../utils/temporal-role.js";
import { INDEXED_PROPERTY_SLUGS } from "../property-index-service.js";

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
      await setRole(
        tx as unknown as Db,
        input.profileId,
        link.propertyDefId,
        null
      );
      const dropped = await dropIndexRows(
        tx as unknown as Db,
        input.profileId,
        link.propertyDefId,
        link.slug
      );
      return {
        status: "cleared" as const,
        propertyDefId: link.propertyDefId,
        indexRows: dropped,
      };
    });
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

  const role = input.role;
  return db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    // Move the role: the partial unique index allows one per (profile, role).
    if (holder) {
      await setRole(t, input.profileId, holder.propertyDefId, null);
      await dropIndexRows(
        t,
        input.profileId,
        holder.propertyDefId,
        holder.slug
      );
    }
    await setRole(t, input.profileId, link.propertyDefId, role);
    const written = await backfillTemporalIndex(
      t,
      input.profileId,
      link.propertyDefId
    );
    return {
      status: "declared" as const,
      propertyDefId: link.propertyDefId,
      indexRows: written,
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

/** The profile and every descendant (a child inherits its parent's dates). */
function subtreeOf(profileId: string): SQL {
  return sql`WITH RECURSIVE subtree AS (
      SELECT id FROM profiles WHERE id = ${profileId}::uuid
      UNION
      SELECT p.id FROM profiles p JOIN subtree s ON p.parent_profile_id = s.id
    )`;
}

function affectedRows(res: unknown): number {
  const r = res as { count?: number; rowCount?: number; affectedRows?: number };
  return r.count ?? r.rowCount ?? r.affectedRows ?? 0;
}

/**
 * Index rows for one temporal def, from the records' own `properties` (the
 * index is a projection of them), for the profile's subtree. An overlay def
 * only covers records in its own workspace — the lens the writer indexes
 * through. A value that is not a date (`synap_try_timestamptz`, 0477) is left
 * out, as the writer leaves it out.
 */
export async function backfillTemporalIndex(
  db: Db,
  profileId: string,
  propertyDefId: string
): Promise<number> {
  // A kind with no record yet (a fresh pod's boot declaration) has nothing
  // to backfill: answer without the INSERT.
  const found = await db.execute(sql`${subtreeOf(profileId)}
    SELECT 1 AS one FROM entities
     WHERE profile_id IN (SELECT id FROM subtree) AND deleted_at IS NULL
     LIMIT 1`);
  const anyRows = Array.isArray(found)
    ? found
    : (found as { rows?: unknown[] }).rows;
  if (!anyRows || anyRows.length === 0) return 0;
  const res = await db.execute(sql`${subtreeOf(profileId)}
    INSERT INTO entity_property_index (entity_id, property_def_id, value_ts)
    SELECT e.id, pd.id, synap_try_timestamptz(e.properties ->> pd.slug)
      FROM entities e
      JOIN property_defs pd ON pd.id = ${propertyDefId}::uuid
     WHERE e.profile_id IN (SELECT id FROM subtree)
       AND e.deleted_at IS NULL
       AND (pd.workspace_id IS NULL OR pd.workspace_id = e.workspace_id)
       AND synap_try_timestamptz(e.properties ->> pd.slug) IS NOT NULL
    ON CONFLICT (entity_id, property_def_id) DO UPDATE
       SET value_ts = EXCLUDED.value_ts, value_text = NULL, value_num = NULL,
           value_bool = NULL, value_entity_id = NULL, value_jsonb = NULL`);
  return affectedRows(res);
}

async function dropIndexRows(
  db: Db,
  profileId: string,
  propertyDefId: string,
  slug: string
): Promise<number> {
  // A property also indexed by name keeps its rows.
  if (INDEXED_PROPERTY_SLUGS.includes(slug)) return 0;
  const res = await db.execute(sql`${subtreeOf(profileId)}
    DELETE FROM entity_property_index epi
     USING entities e
     WHERE epi.entity_id = e.id
       AND epi.property_def_id = ${propertyDefId}::uuid
       AND e.profile_id IN (SELECT id FROM subtree)`);
  return affectedRows(res);
}
