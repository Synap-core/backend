/**
 * DECLARING a property role (founder decision D1, pod session 171ed5f8) — the
 * one write door for "this property is this kind's <role>"
 * (`utils/property-role.ts`). Each role goes to its ONE store:
 *
 *  - `at | start | end | due` → `declareTemporalRole`, unchanged (the column
 *    that feeds the index and the time window, with its reindex);
 *  - `status` → refused here: it IS the kind's lifecycle, declared through the
 *    lifecycle door (its options carry categories this door cannot judge);
 *  - `amount | reference | title | identifier` →
 *    `profile_properties.semantic_role` (0551), below.
 *
 * Rules for the semantic half (each a refusal, returned, never thrown), the
 * temporal door's own:
 *  - the property must be LINKED to this profile, once (base OR overlay);
 *  - its value type must hold the role (`SEMANTIC_ROLE_VALUE_TYPES`);
 *  - one role per link: a link that is the lifecycle or holds a temporal role
 *    is refused;
 *  - one property per role per profile: declaring `amount` on B moves it off A
 *    (the partial unique index makes a second one a database refusal);
 *  - no ancestor may declare the SAME role on a DIFFERENT property.
 *
 * `keepExisting` (a template applying onto a kind a person may have changed):
 * fill-only — never replaces a role the property or the profile already has;
 * answered `kept`, nothing written.
 *
 * `role: null` clears whichever role the property holds (a temporal one through
 * its own door, so its index rows go too); the lifecycle is never cleared here.
 */
import { and, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../../schema/index.js";
import { profileProperties } from "../../schema/profile-properties.js";
import { propertyDefs } from "../../schema/property-defs.js";
import { ProfileRepository } from "../../repositories/profile-repository.js";
import { isTemporalRole } from "../../utils/temporal-role.js";
import {
  isPropertyRole,
  isSemanticRole,
  SEMANTIC_ROLE_VALUE_TYPES,
  type PropertyRole,
  type SemanticRole,
} from "../../utils/property-role.js";
import {
  declareTemporalRole,
  type DeclareTemporalRoleResult,
} from "../temporal/declare-temporal-role.js";

type Db = PostgresJsDatabase<typeof schema>;

export type DeclarePropertyRoleResult = DeclareTemporalRoleResult;

export async function declarePropertyRole(
  db: Db,
  input: {
    profileId: string;
    propertySlug: string;
    role: PropertyRole | null;
    keepExisting?: boolean;
    /** Answer what it would do, and write nothing. */
    dryRun?: boolean;
  }
): Promise<DeclarePropertyRoleResult> {
  if (input.role !== null && !isPropertyRole(input.role)) {
    return {
      status: "refused",
      reason: `"${String(input.role)}" is not a property role (at, start, end, due, status, amount, reference, title, identifier)`,
    };
  }
  if (input.role === "status") {
    return {
      status: "refused",
      reason:
        "`status` is the kind's lifecycle: declare it with the lifecycle door (its options and their categories), not as a role",
    };
  }
  if (input.role !== null && isTemporalRole(input.role)) {
    return declareTemporalRole(db, {
      profileId: input.profileId,
      propertySlug: input.propertySlug,
      role: input.role,
      ...(input.keepExisting ? { keepExisting: true } : {}),
      ...(input.dryRun ? { dryRun: true } : {}),
    });
  }

  const links = await db
    .select({
      propertyDefId: profileProperties.propertyDefId,
      isLifecycle: profileProperties.isLifecycle,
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

  // Clear: whichever role the link holds, each through its own store.
  if (input.role === null) {
    if (link.temporalRole) {
      return declareTemporalRole(db, {
        profileId: input.profileId,
        propertySlug: input.propertySlug,
        role: null,
      });
    }
    if (!link.semanticRole) {
      return {
        status: "unchanged",
        propertyDefId: link.propertyDefId,
        indexRows: 0,
      };
    }
    await setSemanticRole(db, input.profileId, link.propertyDefId, null);
    return {
      status: "cleared",
      propertyDefId: link.propertyDefId,
      indexRows: 0,
    };
  }

  const role: SemanticRole = input.role;
  if (!isSemanticRole(role)) {
    return { status: "refused", reason: `"${role}" is not a property role` };
  }
  const holder = links.find(
    (l) => l.semanticRole === role && l.propertyDefId !== link.propertyDefId
  );

  if (input.keepExisting) {
    const own = link.isLifecycle
      ? "status"
      : (link.temporalRole ?? link.semanticRole);
    if (own && own !== role) {
      return { status: "kept", existing: `${link.slug}:${own}` };
    }
    if (holder) {
      return { status: "kept", existing: `${holder.slug}:${role}` };
    }
  }

  if (link.isLifecycle) {
    return {
      status: "refused",
      reason: `"${input.propertySlug}" is this kind's lifecycle (its status); one role per property`,
    };
  }
  if (link.temporalRole) {
    return {
      status: "refused",
      reason: `"${input.propertySlug}" is already this kind's ${link.temporalRole} date; clear that role first`,
    };
  }
  const allowed = SEMANTIC_ROLE_VALUE_TYPES[role];
  if (!allowed.includes(link.valueType)) {
    return {
      status: "refused",
      reason: `"${input.propertySlug}" is a ${link.valueType} property; the ${role} role needs ${allowed.join(" or ")}`,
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
          eq(profileProperties.semanticRole, role)
        )
      );
    const other = declared.find((d) => d.slug !== input.propertySlug);
    if (other) {
      return {
        status: "refused",
        reason: `ancestor "${ancestor.slug}" already says "${other.slug}" is its ${role}`,
      };
    }
  }

  if (link.semanticRole === role && !holder) {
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
  return db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    // Move the role: the partial unique index allows one per (profile, role).
    if (holder)
      await setSemanticRole(t, input.profileId, holder.propertyDefId, null);
    await setSemanticRole(t, input.profileId, link.propertyDefId, role);
    return {
      status: "declared" as const,
      propertyDefId: link.propertyDefId,
      indexRows: 0,
    };
  });
}

async function setSemanticRole(
  db: Db,
  profileId: string,
  propertyDefId: string,
  role: SemanticRole | null
): Promise<void> {
  await db
    .update(profileProperties)
    .set({ semanticRole: role })
    .where(
      and(
        eq(profileProperties.profileId, profileId),
        eq(profileProperties.propertyDefId, propertyDefId)
      )
    );
}
