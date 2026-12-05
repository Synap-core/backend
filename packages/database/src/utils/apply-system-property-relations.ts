/**
 * applySystemPropertyRelations
 *
 * The boot pass that applies `SYSTEM_PROPERTY_RELATIONS` (a system kind's
 * properties that declare the relation they create) through the SAME door a
 * template uses, `resolvePropertyRelationDefs`; no kind is named in the
 * resolver. The lens is pod-wide (`workspaceId: null`): only pod-wide relation
 * defs and the kind's base property defs are read, so a space's own rows are
 * never touched, and `keepExisting` stops a def that already holds another
 * relation from being re-pointed.
 *
 * Idempotent: a re-apply is a pure read. A declaration that does not resolve
 * is REPORTED with a reason, never thrown (it must not block boot). It writes
 * no `relations` row: rows that already hold a value are linked only on
 * request, through `relations.backfill`. A write by a person or an agent key
 * still creates its link through the existing property sync, inside the
 * existing permission checks.
 */
import { getDb } from "../client-pg.js";
import { PropertyDefRepository } from "../repositories/property-def-repository.js";
import { RelationDefRepository } from "../repositories/relation-def-repository.js";
import { ProfileRepository } from "../repositories/profile-repository.js";
import { SYSTEM_PROPERTY_RELATIONS } from "../definitions/system-property-relations.js";
import {
  resolvePropertyRelationDefs,
  type PropertyRelationResolutionReport,
} from "./resolve-property-relation-defs.js";

export type SystemPropertyRelationsResult = PropertyRelationResolutionReport;

type Declaration = {
  profileSlug: string;
  propertySlug: string;
  relation: string;
};

export async function applySystemPropertyRelations(
  opts: {
    declarations?: ReadonlyArray<Declaration>;
    dryRun?: boolean;
  } = {}
): Promise<SystemPropertyRelationsResult> {
  const declarations = opts.declarations ?? SYSTEM_PROPERTY_RELATIONS;
  const db = await getDb();
  const profileRepo = new ProfileRepository(db);

  // Group by kind, resolving the pod-wide SYSTEM row only.
  const bySlug = new Map<string, Declaration[]>();
  for (const d of declarations) {
    bySlug.set(d.profileSlug, [...(bySlug.get(d.profileSlug) ?? []), d]);
  }
  const profileMap: Record<string, string> = {};
  for (const slug of bySlug.keys()) {
    let profile: Awaited<ReturnType<ProfileRepository["getBySlug"]>> = null;
    try {
      profile = await profileRepo.getBySlug(slug);
    } catch {
      // left out of the map: the resolver reports owner-profile-unresolved
    }
    if (profile && profile.scope === "system" && !profile.workspaceId) {
      profileMap[slug] = profile.id;
    }
  }

  const report = await resolvePropertyRelationDefs({
    definition: {
      profiles: [...bySlug].map(([slug, decls]) => ({
        slug,
        properties: decls.map((d) => ({
          slug: d.propertySlug,
          relation: d.relation,
        })),
      })),
    } as never,
    workspaceId: null,
    profileMap,
    propDefRepo: new PropertyDefRepository(db),
    relDefRepo: new RelationDefRepository(db),
    keepExisting: true,
    dryRun: opts.dryRun,
  });
  return report;
}
