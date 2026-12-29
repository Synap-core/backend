/**
 * resolvePropertyTargetProfiles
 *
 * ONE door, shared by BOTH provisioning doors (`createWorkspaceFromDefinition`
 * and `reconcileWorkspaceFromDefinition`), that turns a template's authored
 * `properties[].targetProfileSlug` into the `property_defs.target_profile_id`
 * FK the UI actually reads.
 *
 * Why this exists: both doors merged `targetProfileSlug` into the def's
 * `constraints` JSONB and stopped there. But the entity picker constrains its
 * search on `uiHints.linkedProfileSlug`, and that key is derived ONLY from
 * `target_profile_id` (`ProfileResolutionService.resolveLinkTargets()`), which
 * was written by exactly one hardcoded 4-entry seeder
 * (`seed-property-relation-mappings.ts`). Net effect: every `entity_id` property
 * provisioned from a template rendered an UNCONSTRAINED picker listing every
 * entity in the workspace. The slug in `constraints` is NOT removed — the Hub
 * discover route reads both keys — this is purely additive.
 *
 * Runs as a SECOND PASS, after the whole profile loop, on purpose:
 *
 *   • Ordering. A property may target a profile declared LATER in the same
 *     `definition.profiles` array; resolving inline would silently leave those
 *     NULL depending on authoring order.
 *   • Backfill. The reconcile door `continue`s past a property that already
 *     exists, so an inline resolve could never reach a def created before this
 *     code landed. A second pass looks defs up by slug, so it fills pre-existing
 *     rows too — which is what makes a live pod converge at boot.
 *
 * NON-FATAL by design, matching the discipline of the surrounding provisioning
 * code (an unresolvable `require` dependency never throws; an unresolvable
 * entityLink is a soft `report.entityLinks.unresolved` entry). A target that
 * cannot be resolved — because the profile is owned by a template that is not
 * installed, or is `shared` without a `space_access` grant for this
 * workspace — leaves `target_profile_id` NULL (exactly today's behaviour) and is
 * recorded in `unresolved` with a reason. Nothing throws.
 *
 * IDEMPOTENT. Reconcile runs at EVERY POD BOOT. This pass only ever writes a def
 * whose `target_profile_id` is currently NULL, so a re-run is a pure read; and it
 * never overwrites a value an operator (or the legacy seeder) already set.
 *
 * SEVERAL KINDS. A field may point at several kinds (`targetProfileSlugs`, an
 * invoice billed to a company or a person): `target_profile_id` gets the first,
 * `target_profile_ids` the whole list. A field that already points somewhere is
 * never MOVED; when its first target is still one the template names, the
 * template's other kinds may be ADDED to its list (`widened`: the picker only
 * grows), as `widen` allows: the reconcile asks the template record, so kinds
 * a person took off stay off. A kind is never removed from the list.
 */

import { targetsOf } from "@synap-core/types/property-render";
import type { PropertyDef } from "../schema/property-defs.js";
import type { ProfileRepository } from "../repositories/profile-repository.js";
import type { PropertyDefRepository } from "../repositories/property-def-repository.js";
import type { WorkspaceDefinitionInput } from "./create-workspace-from-definition.js";

/** Why a declared `targetProfileSlug` did not become a `target_profile_id`. */
export type PropertyTargetUnresolvedReason =
  /** The owning profile never entered `profileMap` (kind conflict → skipped). */
  | "owner-profile-unresolved"
  /** The target slug resolves to no profile visible in this workspace's lens. */
  | "target-profile-unresolved"
  /** No property-def with this slug exists on the owning profile. */
  | "property-def-not-found"
  /** The live def is not an `entity_id` — a target would be meaningless. */
  | "property-not-entity-id"
  /** Reading the live def failed (transient) — retried on the next reconcile. */
  | "read-failed"
  /** The def resolved but the UPDATE failed — retried on the next reconcile. */
  | "write-failed";

export interface PropertyTargetEntry {
  profile: string;
  slug: string;
  /** The first (or only) kind the field points to. */
  targetProfileSlug: string;
  /** A field that points at several kinds: all of them, first included. */
  targetProfileSlugs?: string[];
}

/** What a template field may name as its targets. */
export interface DeclaredTargets {
  targetProfileSlug?: string;
  targetProfileSlugs?: readonly string[];
}

/**
 * The kinds a template field points to, first one first:
 * `targetProfileSlug`, then `targetProfileSlugs`, repeats left out.
 */
export function declaredTargetSlugs(prop: DeclaredTargets): string[] {
  const list = [
    ...(prop.targetProfileSlug ? [prop.targetProfileSlug] : []),
    ...(Array.isArray(prop.targetProfileSlugs) ? prop.targetProfileSlugs : []),
  ].filter((s): s is string => typeof s === "string" && s.length > 0);
  return [...new Set(list)];
}

/**
 * The target keys a field's stored `constraints` carry (the Hub discover route
 * and the export read them): the first kind, and the list when it names more.
 */
export function declaredTargetConstraints(
  prop: DeclaredTargets
): Record<string, unknown> | undefined {
  const slugs = declaredTargetSlugs(prop);
  if (slugs.length === 0) return undefined;
  return {
    targetProfileSlug: slugs[0],
    ...(slugs.length > 1 ? { targetProfileSlugs: slugs } : {}),
  };
}

export interface PropertyTargetResolutionReport {
  /** Defs whose NULL `target_profile_id` was filled in by this pass. */
  set: PropertyTargetEntry[];
  /** Declared targets left NULL — non-fatal, surfaced rather than swallowed. */
  unresolved: Array<
    PropertyTargetEntry & { reason: PropertyTargetUnresolvedReason }
  >;
  /**
   * Fields that already pointed somewhere and got the template's other kinds
   * added to their list (`added`); never a move, never a removal.
   */
  widened?: Array<PropertyTargetEntry & { added: string[] }>;
  /**
   * Fields of several kinds some of which resolve to no kind in this space:
   * the field points to the rest; `missing` names the ones left out.
   */
  partial?: Array<PropertyTargetEntry & { missing: string[] }>;
}

export interface ResolvePropertyTargetsOptions {
  definition: Pick<WorkspaceDefinitionInput, "profiles">;
  workspaceId: string;
  /** slug → profileId for everything the profile loop resolved or created. */
  profileMap: Record<string, string>;
  profileRepo: ProfileRepository;
  propDefRepo: PropertyDefRepository;
  /**
   * May this pass write the target? Asked for each field that is here, with the
   * type it points to now: none, the template's (`"same"`) or `"other"`, and
   * whether the field is on the type itself (not this space's own).
   */
  decide?: (
    entry: PropertyTargetEntry,
    now: "none" | "same" | "other",
    onType: boolean
  ) => boolean;
  /**
   * May this pass add the field's other kinds (beside its first)? `here`: the
   * template's other kinds the field points to now; `says`: the template's
   * other kinds; both in the template's order. Asked whenever the field's
   * first target is one the template names. Omitted: yes.
   */
  widen?: (
    entry: PropertyTargetEntry,
    here: string[],
    says: string[],
    onType: boolean
  ) => boolean;
  /** Compute the diff without writing (reconcile's `dryRun`). */
  dryRun?: boolean;
}

/**
 * A type's own field: this space's overlay first, then the base, the order both
 * doors use when they decide whether a field already exists.
 *
 * `getBySlug` falls back to a GLOBAL def (`profile_id IS NULL`) when its
 * profile-scoped lookup misses. Writing onto a global def would change that slug
 * for EVERY type on the pod, and a spurious global hit on the overlay lookup
 * would mask the type's real base def: refused on BOTH lookups.
 */
export async function ownPropertyDef(
  propDefRepo: Pick<PropertyDefRepository, "getBySlug">,
  slug: string,
  profileId: string,
  workspaceId: string
): Promise<PropertyDef | null> {
  const own = (def: PropertyDef | null) =>
    def && def.profileId === profileId ? def : null;
  return (
    own(await propDefRepo.getBySlug(slug, profileId, workspaceId)) ??
    own(await propDefRepo.getBySlug(slug, profileId, null))
  );
}

export async function resolvePropertyTargetProfiles(
  opts: ResolvePropertyTargetsOptions
): Promise<PropertyTargetResolutionReport> {
  const { definition, workspaceId, profileMap, profileRepo, propDefRepo } =
    opts;
  const report: PropertyTargetResolutionReport = { set: [], unresolved: [] };

  const declared: PropertyTargetEntry[] = [];
  for (const profile of definition.profiles ?? []) {
    for (const prop of profile.properties ?? []) {
      const slugs = declaredTargetSlugs(prop);
      if (slugs.length === 0) continue;
      declared.push({
        profile: profile.slug,
        slug: prop.slug,
        targetProfileSlug: slugs[0]!,
        ...(slugs.length > 1 ? { targetProfileSlugs: slugs } : {}),
      });
    }
  }
  if (declared.length === 0) return report;

  // Targets not declared in THIS definition (a sibling template's kind, e.g.
  // `audience` owned by `foundation`) fall back to the live workspace lens via
  // the canonical resolver — which honours profile scoping: a `shared` profile
  // resolves only through a `space_access` grant, a `workspace` one
  // only when it belongs to this workspace. Never a raw slug query.
  const targetCache = new Map<string, string | null>();
  const resolveTargetId = async (slug: string): Promise<string | null> => {
    if (profileMap[slug]) return profileMap[slug];
    const cached = targetCache.get(slug);
    if (cached !== undefined) return cached;
    let id: string | null = null;
    try {
      id =
        (await profileRepo.getBySlugForWorkspace(slug, workspaceId))?.id ??
        null;
    } catch {
      id = null; // non-fatal: an unresolvable target is a report entry, never a throw
    }
    targetCache.set(slug, id);
    return id;
  };

  for (const entry of declared) {
    const ownerProfileId = profileMap[entry.profile];
    if (!ownerProfileId) {
      report.unresolved.push({ ...entry, reason: "owner-profile-unresolved" });
      continue;
    }

    const targetProfileId = await resolveTargetId(entry.targetProfileSlug);
    if (!targetProfileId) {
      report.unresolved.push({ ...entry, reason: "target-profile-unresolved" });
      continue;
    }

    // Guarded like the write below, and for the same reason: this pass ENRICHES
    // defs that already exist and already work. An unguarded read let a
    // transient pool timeout reject out of the caller — and in the create door
    // that call sits OUTSIDE any `try`, so it would fail the install without
    // routing through `handleStepError`, i.e. LESS resumably than every other
    // step, at the one step documented as unable to fail a provision.
    let live: PropertyDef | null;
    try {
      live = await ownPropertyDef(
        propDefRepo,
        entry.slug,
        ownerProfileId,
        workspaceId
      );
    } catch {
      report.unresolved.push({ ...entry, reason: "read-failed" });
      continue;
    }
    if (!live) {
      report.unresolved.push({ ...entry, reason: "property-def-not-found" });
      continue;
    }
    if (live.valueType !== "entity_id") {
      report.unresolved.push({ ...entry, reason: "property-not-entity-id" });
      continue;
    }
    // The field's other kinds, in the template's order; one that resolves to
    // no kind here is left out of the list and named in `partial`.
    const pairs = [{ slug: entry.targetProfileSlug, id: targetProfileId }];
    const missing: string[] = [];
    for (const slug of (entry.targetProfileSlugs ?? []).slice(1)) {
      const id = await resolveTargetId(slug);
      if (!id) missing.push(slug);
      else if (!pairs.some((p) => p.id === id)) pairs.push({ slug, id });
    }
    const ids = pairs.map((p) => p.id);
    if (missing.length > 0) (report.partial ??= []).push({ ...entry, missing });

    const liveIds = targetsOf(live);
    const may =
      opts.decide?.(
        entry,
        liveIds.length === 0
          ? "none"
          : live.targetProfileId === targetProfileId
            ? "same"
            : "other",
        live.workspaceId == null
      ) ?? true;
    // Already pointed somewhere (this pass on an earlier boot, the legacy
    // seeder, or an operator edit) — never moved, never thrashed. While its
    // first target is still one this field names, the field's other kinds
    // may be ADDED (the picker only widens); a kind is never removed.
    const extras = pairs.slice(1);
    const onType = live.workspaceId == null;
    if (liveIds.length > 0) {
      if (extras.length === 0 || !ids.includes(liveIds[0]!)) continue;
      const here = extras.filter((p) => liveIds.includes(p.id));
      const added = extras.filter((p) => !liveIds.includes(p.id));
      const mayWiden =
        opts.widen?.(
          entry,
          here.map((p) => p.slug),
          extras.map((p) => p.slug),
          onType
        ) ?? true;
      if (added.length === 0 || !mayWiden) continue;
      if (!opts.dryRun) {
        try {
          await propDefRepo.update(live.id, {
            targetProfileIds: [...liveIds, ...added.map((p) => p.id)],
          });
        } catch {
          report.unresolved.push({ ...entry, reason: "write-failed" });
          continue;
        }
      }
      (report.widened ??= []).push({
        ...entry,
        added: added.map((p) => p.slug),
      });
      continue;
    }
    if (!may) continue;
    const withList =
      extras.length > 0 &&
      (opts.widen?.(
        entry,
        [],
        extras.map((p) => p.slug),
        onType
      ) ??
        true);

    if (opts.dryRun) {
      report.set.push(entry);
      continue;
    }
    try {
      await propDefRepo.update(live.id, {
        targetProfileId,
        ...(withList ? { targetProfileIds: ids } : {}),
      });
      report.set.push(entry);
    } catch {
      // This pass ENRICHES a def that already exists and already works; it must
      // never be the thing that fails a provision. Record and carry on — the
      // next reconcile (every pod boot) retries it.
      report.unresolved.push({ ...entry, reason: "write-failed" });
    }
  }

  return report;
}
