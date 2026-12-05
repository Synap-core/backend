/**
 * resolvePropertyRelationDefs
 *
 * ONE door, shared by BOTH provisioning doors (`createWorkspaceFromDefinition`
 * and `reconcileWorkspaceFromDefinition`), that turns a template's authored
 * `properties[].relation` (a relation_def slug, e.g. `part_of_campaign`) into
 * the `property_defs.relation_def_id` FK the property sync reads
 * (`readSyncedRelationDefs` in `@synap/api` `utils/property-relation-sync.ts`).
 *
 * Why this exists: a property that points at an entity created no graph link
 * unless its def carried `relation_def_id`, and only a 4-entry hardcoded seeder
 * (`seed-property-relation-mappings.ts`) ever set it. So a Content OS post's
 * campaign was a value no campaign view or traversal could follow. Now the
 * property DECLARES the relation it creates; no kind is named here.
 *
 * What it does NOT do: create a relation_def (entityLinks and `relationDefs`
 * create them, earlier in each door), or write any `relations` row. New values
 * link through the existing sync; links for rows that already hold a value are
 * made only on request, through `relations.backfill` (never on deploy).
 *
 * Contract:
 *  • Runs AFTER the door's relation-def steps, so a slug the same template
 *    declares resolves. The create door has only its entityLinks step: a slug
 *    declared ONLY in `relationDefs` resolves on the next reconcile (every boot
 *    and every re-sync), and is reported `refused` until then.
 *  • A relation is declared by ONE property per KIND (profile), not per
 *    template. The sync keys on the source entity's own profile: the forward
 *    sync reads `readSyncedRelationDefs(profileId)` and deletes
 *    `(sourceEntityId, oldTarget, type)`; the reverse sync finds the property
 *    through the source entity's profile (`findMappedProperty`); the backfill
 *    job reads each def with its own profile's entities. Two kinds (a post and
 *    an idea) may therefore both declare `part_of_campaign`: their edges are
 *    different rows (different source entities). Two properties of the SAME
 *    kind may not: clearing one would delete the row the other still holds.
 *  • A slug that resolves in no lens of the space (workspace row, else pod-wide)
 *    is REFUSED: reported with a reason and a message, never set, never
 *    silently skipped. Refusal is a report entry, not a throw: one bad
 *    property must not stop the rest of a space from converging at boot (the
 *    discipline of `lifecycles.refused` and `entityLinks.unresolved`).
 *  • Writes only the profile's OWN def (overlay, then base), never a pod-wide
 *    global (profile_id NULL), which every kind linking it would inherit.
 *  • IDEMPOTENT: writes only when `relation_def_id` differs from the declared
 *    def, so a re-apply is a pure read. A template that changes the slug
 *    re-points the def (`replaced`); relations rows already written under the
 *    old type are left as they are. A def with a relation and NO declaration
 *    is never cleared (the legacy seeder and operator edits keep theirs).
 *  • Under `dryRun` a def this run would create is absent, so it previews as
 *    `refused` (`relation-def-not-found` / `property-def-not-found`).
 */

import type { PropertyDef } from "../schema/property-defs.js";
import type { PropertyDefRepository } from "../repositories/property-def-repository.js";
import type { RelationDefRepository } from "../repositories/relation-def-repository.js";
import type { WorkspaceDefinitionInput } from "./create-workspace-from-definition.js";

/** Why a declared `relation` was not written to `relation_def_id`. */
export type PropertyRelationRefusedReason =
  /** The owning profile never entered `profileMap` (kind conflict → skipped). */
  | "owner-profile-unresolved"
  /** No relation_def with this slug resolves in this workspace's lens. */
  | "relation-def-not-found"
  /** No profile-owned property-def with this slug exists on the owning profile. */
  | "property-def-not-found"
  /** The live def is not an `entity_id`: no value of it can be linked. */
  | "property-not-entity-id"
  /** `visible_to` / `belongs_to_project` are exposure relations: they have their own doors. */
  | "exposure-relation"
  /** The def is a pod-wide base def other spaces share; a space-local relation must not re-point it. */
  | "shared-property-def"
  /** Another property of the SAME kind already declares the same relation. */
  | "duplicate-relation"
  /** `keepExisting`: the def already holds ANOTHER relation; a pod-wide declaration never re-points it. */
  | "relation-already-set"
  /** Reading the live defs failed (transient) — retried on the next reconcile. */
  | "read-failed"
  /** The UPDATE failed — retried on the next reconcile. */
  | "write-failed";

export interface PropertyRelationEntry {
  profile: string;
  slug: string;
  relation: string;
}

export interface PropertyRelationResolutionReport {
  /** Defs whose `relation_def_id` this pass wrote; `replaced` = it held another def. */
  set: Array<PropertyRelationEntry & { replaced?: true }>;
  /** Declarations not applied, each with why. Never silent. */
  refused: Array<
    PropertyRelationEntry & {
      reason: PropertyRelationRefusedReason;
      message: string;
    }
  >;
}

export interface ResolvePropertyRelationsOptions {
  definition: Pick<WorkspaceDefinitionInput, "profiles">;
  /**
   * The lens the relation slug and the defs resolve in. `null` = pod-wide: a
   * SYSTEM kind's declaration (`applySystemPropertyRelations`), which reads only
   * pod-wide relation defs and base property defs, never a space's own rows.
   */
  workspaceId: string | null;
  /** slug → profileId for everything the profile loop resolved or created. */
  profileMap: Record<string, string>;
  propDefRepo: PropertyDefRepository;
  relDefRepo: RelationDefRepository;
  /** Profiles owned by another space or the pod: their base defs are shared. */
  foreignProfileSlugs?: ReadonlySet<string>;
  /** Compute the diff without writing (reconcile's `dryRun`). */
  dryRun?: boolean;
  /**
   * A def that holds a DIFFERENT relation is refused (`relation-already-set`),
   * never re-pointed. Set by the pod-wide (system kind) pass: a base def is
   * shared by every space, so an operator's or a space's choice is not
   * overwritten on boot.
   */
  keepExisting?: boolean;
}

const EXPOSURE_RELATIONS = new Set(["visible_to", "belongs_to_project"]);

const MESSAGES: Record<
  PropertyRelationRefusedReason,
  (e: PropertyRelationEntry) => string
> = {
  "owner-profile-unresolved": (e) =>
    `profile "${e.profile}" was not applied in this space, so its property "${e.slug}" cannot declare relation "${e.relation}"`,
  "relation-def-not-found": (e) =>
    `property ${e.profile}.${e.slug} declares relation "${e.relation}", but no relation definition "${e.relation}" exists in this space or pod-wide: declare it in the template's entityLinks or relationDefs`,
  "property-def-not-found": (e) =>
    `property ${e.profile}.${e.slug} has no definition of its own on "${e.profile}" in this space, so relation "${e.relation}" was not set`,
  "property-not-entity-id": (e) =>
    `property ${e.profile}.${e.slug} is not an entity reference (entity_id), so it cannot create relation "${e.relation}"`,
  "exposure-relation": (e) =>
    `property ${e.profile}.${e.slug} declares "${e.relation}", an exposure relation set through its own door (sharing or project filing), never from a property`,
  "shared-property-def": (e) =>
    `property ${e.profile}.${e.slug} is a def shared by every space; relation "${e.relation}" belongs to this space only, so it was not set (use a pod-wide relation or a space overlay)`,
  "duplicate-relation": (e) =>
    `property ${e.profile}.${e.slug} declares relation "${e.relation}", which another property of this kind already creates`,
  "relation-already-set": (e) =>
    `property ${e.profile}.${e.slug} already creates another relation; the pod-wide declaration "${e.relation}" does not re-point it`,
  "read-failed": (e) =>
    `reading property ${e.profile}.${e.slug} or relation "${e.relation}" failed; retried on the next apply`,
  "write-failed": (e) =>
    `writing relation "${e.relation}" on property ${e.profile}.${e.slug} failed; retried on the next apply`,
};

export async function resolvePropertyRelationDefs(
  opts: ResolvePropertyRelationsOptions
): Promise<PropertyRelationResolutionReport> {
  const { definition, workspaceId, profileMap, propDefRepo, relDefRepo } = opts;
  const report: PropertyRelationResolutionReport = { set: [], refused: [] };
  const refuse = (
    entry: PropertyRelationEntry,
    reason: PropertyRelationRefusedReason
  ) =>
    report.refused.push({ ...entry, reason, message: MESSAGES[reason](entry) });

  for (const profile of definition.profiles ?? []) {
    // One property per relation per KIND: the sync is keyed on the source
    // entity's profile, so the claim is scoped to this profile.
    const claimed = new Set<string>();
    for (const prop of profile.properties ?? []) {
      if (!prop.relation) continue;
      const entry: PropertyRelationEntry = {
        profile: profile.slug,
        slug: prop.slug,
        relation: prop.relation,
      };

      if (EXPOSURE_RELATIONS.has(prop.relation)) {
        refuse(entry, "exposure-relation");
        continue;
      }
      if (claimed.has(prop.relation)) {
        refuse(entry, "duplicate-relation");
        continue;
      }
      claimed.add(prop.relation);

      const ownerProfileId = profileMap[profile.slug];
      if (!ownerProfileId) {
        refuse(entry, "owner-profile-unresolved");
        continue;
      }

      // `getBySlug` falls back to a GLOBAL def (`profile_id IS NULL`); writing a
      // relation onto it would link that slug for every kind on the pod.
      const ownDef = (def: PropertyDef | null): PropertyDef | null =>
        def && def.profileId === ownerProfileId ? def : null;
      let live: PropertyDef | null;
      let relDef: { id: string; workspaceId: string | null } | undefined;
      try {
        live =
          ownDef(
            await propDefRepo.getBySlug(prop.slug, ownerProfileId, workspaceId)
          ) ??
          ownDef(await propDefRepo.getBySlug(prop.slug, ownerProfileId, null));
        relDef =
          (await relDefRepo.getBySlug(prop.relation, workspaceId)) ?? undefined;
      } catch {
        refuse(entry, "read-failed");
        continue;
      }
      const relDefId = relDef?.id;
      if (!relDef || !relDefId) {
        refuse(entry, "relation-def-not-found");
        continue;
      }
      if (!live) {
        refuse(entry, "property-def-not-found");
        continue;
      }
      if (live.valueType !== "entity_id") {
        refuse(entry, "property-not-entity-id");
        continue;
      }
      if (live.relationDefId === relDefId) continue;
      if (live.relationDefId && opts.keepExisting) {
        refuse(entry, "relation-already-set");
        continue;
      }
      if (
        live.workspaceId == null &&
        relDef.workspaceId != null &&
        opts.foreignProfileSlugs?.has(profile.slug)
      ) {
        refuse(entry, "shared-property-def");
        continue;
      }

      const done = live.relationDefId
        ? { ...entry, replaced: true as const }
        : entry;
      if (opts.dryRun) {
        report.set.push(done);
        continue;
      }
      try {
        await propDefRepo.update(live.id, { relationDefId: relDefId });
        report.set.push(done);
      } catch {
        refuse(entry, "write-failed");
      }
    }
  }

  return report;
}
