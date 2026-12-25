/**
 * Profile Repository
 *
 * Handles CRUD operations for profiles (entity types).
 */

import {
  SYSTEM_STATES_GIVEN_KEY,
  SYSTEM_STATES_LOGGED_KEY,
} from "../utils/system-needs.js";
import {
  KIND_NAME_STAMP_KEY,
  KIND_PACKAGE_STAMP_KEY,
} from "../utils/template-item-name.js";
import {
  eq,
  and,
  or,
  isNull,
  sql,
  sql as drizzleSql,
  inArray,
  type SQL,
} from "drizzle-orm";
import type { ProfileRetirement } from "../utils/resolve-profile-for-apply.js";
import {
  grantSpaceAccess,
  revokeSpaceAccess,
} from "../utils/usable-in-space.js";
import { unionAll } from "drizzle-orm/pg-core";
import {
  memberWorkspaceIds as memberWorkspaceIdsQuery,
  ownedWorkspaceIds as ownedWorkspaceIdsQuery,
  podVisibleWorkspaceIds as podVisibleWorkspaceIdsQuery,
} from "../utils/user-visible-where.js";
import {
  assertProfileSlugNotReserved,
  excludeReservedProfiles,
} from "../utils/reserved-profile-slugs.js";
import {
  compareForSlug,
  createCanMintKindTwin,
  ProfileKindTwinError,
} from "../utils/profile-slug-precedence.js";
import {
  excludeProbeProfiles,
  isProbeWriteContext,
  getActingAgentUserId,
  AgentKindRequiresProposalError,
} from "../utils/request-write-context.js";
import {
  profiles,
  spaceAccess,
  type Profile,
  type NewProfile,
  type AiPosture,
  type ProfileOrigin,
  type ProfileLifecycle,
  type ProfileOwnerKind,
  PROFILE_ORIGIN_PROBE,
  ProfileScope,
} from "../schema/profiles.js";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../schema/index.js";

export interface CreateProfileInput {
  id?: string;
  slug: string;
  /**
   * PROVENANCE (0263) — REQUIRED, deliberately: a writer that forgets it is a
   * COMPILE ERROR, not a row silently stamped `unknown`. Never taken from a
   * client payload. Inside a probe-key request the floor overrides it to
   * `probe` (D8).
   */
  origin: Exclude<ProfileOrigin, "probe" | "unknown">;
  /** Omit → `active`. A probe write is forced to `experimental`. */
  lifecycle?: ProfileLifecycle;
  /** What owns this row (package, proposal, …). Both or neither. */
  ownerKind?: ProfileOwnerKind;
  ownerId?: string;
  displayName: string;
  parentProfileId?: string;
  uiHints?: Record<string, unknown>;
  /** Default property values applied when creating a new entity of this type. */
  defaultValues?: Record<string, unknown>;
  scope?: ProfileScope;
  /**
   * Whether entities of this profile are pod-wide or workspace-scoped.
   *
   * OMIT to get the doctrine default resolved from `profileKind`:
   *   - `profileKind: 'kind'` (or omitted) ⇒ `"pod"`
   *   - `profileKind: 'role'`              ⇒ `"workspace"`
   *
   * Pass a value only to deviate — a workspace-scoped KIND (Deal, Pipeline,
   * devplane types) is legitimate but must now be explicit. `'pod'` on a role
   * is a contradiction and throws.
   */
  entityScope?: "pod" | "workspace";
  userId?: string;
  workspaceId?: string;
  /**
   * Semantic identity for cross-workspace queries. Defaults to `slug`.
   * Pass `null` to explicitly mark this profile as private (no cross-workspace semantics).
   */
  semanticSlug?: string | null;
  /**
   * System-default renderer for the LIST slot (Profile Renderer North Star).
   * Stored as JSONB. Shape: RendererTarget from @synap-core/renderer-runtime.
   * NULL means "use the hardcoded system fallback".
   */
  defaultListRenderer?: Record<string, unknown> | null;
  /**
   * System-default renderer for the DETAIL slot.
   */
  defaultDetailRenderer?: Record<string, unknown> | null;
  /**
   * System-default renderer for the DASHBOARD slot (per-profile bento).
   */
  defaultDashboardRenderer?: Record<string, unknown> | null;
  /**
   * The profile's renderers keyed by ContentKind (entity-detail /
   * entity-profile / collection) — the canonical map that replaces the old
   * list/detail/dashboard "slots". Source of truth for `getEffectiveRenderer`.
   */
  defaultRenderers?: Record<string, unknown>;
  /** Kind vs role profile. Omit for default ('kind'). */
  profileKind?: "kind" | "role";
  /** For profileKind='role': which base-kind profile slugs this role can attach to. */
  applicableKinds?: string[];
  /**
   * Role-category grouping key (migration 0222). Clusters role-profiles so an
   * automation can select entities wearing ANY role in the category via
   * `entity.query { roleCategory }` — e.g. every supply role tagged
   * `roleCategory: "provider"`. NULL/omitted = no category.
   */
  roleCategory?: string | null;
  /**
   * Per-kind AI behavioral posture (base layer). Workspace overlay lives at
   * workspaces.settings.profileAiPosture[slug]; resolved by getEffectiveAiPosture().
   * Pass `null` to clear (falls back to code defaults).
   */
  aiPosture?: AiPosture | null;
}

/**
 * THE ONE DOOR for "what entity_scope does this profile get?".
 *
 * Doctrine (APP-DOCK-MENTAL-MODEL-PLAN (team pod) §1b, ratified 2026-08-01):
 *
 *   KIND = POD-WIDE.  It is the entity's identity — one `person`, one
 *                     `company`, shared by the whole pod.
 *   ROLE = WORKSPACE-SCOPED. The space that created the role is the space that
 *                     sees it. Role *instances* live in `entity_facets` and
 *                     carry their own per-row `workspaceId`; the role PROFILE's
 *                     `entityScope` must never claim pod-wide reach.
 *
 * Why this lives here and not in a column default or a CHECK constraint:
 *
 *  - A Postgres column DEFAULT cannot read a sibling column, so it cannot
 *    express "role ⇒ workspace". Migration 0220 flips the default to `'pod'`,
 *    which is only a floor for writers that omit the column entirely (raw SQL,
 *    psql, future migrations) — the Drizzle write path never reached it,
 *    because the repository always supplied a value.
 *  - A CHECK constraint cannot be used either: `profileKind='kind' ⇒
 *    entity_scope='pod'` is NOT a true invariant. Workspace-scoped kinds are
 *    legitimate and deliberate (Deal, Pipeline, the devplane types seeded by
 *    `ensureSystemProfiles`). A CHECK would refuse rows the product wants.
 *  - Only this layer can distinguish "the caller OMITTED entityScope" from
 *    "the caller explicitly asked for workspace" — which is the entire
 *    difference between a silent-wrong default and a deliberate choice.
 *
 * Throws on `role` + `pod`, which is a contradiction with no legitimate use:
 * a role that claims pod-wide entity reach would make one space's role
 * definition govern visibility in every other space.
 */
export function resolveEntityScope(
  slug: string,
  profileKind: "kind" | "role" | undefined,
  entityScope: "pod" | "workspace" | undefined
): "pod" | "workspace" {
  const kind = profileKind ?? "kind";

  if (kind === "role" && entityScope === "pod") {
    throw new Error(
      `Profile '${slug}': profileKind='role' cannot declare entityScope='pod'. ` +
        `A role is workspace-scoped by definition — the space that creates the ` +
        `role is the space that sees it, and role instances carry their own ` +
        `workspaceId on entity_facets. Drop entityScope (it resolves to ` +
        `'workspace') or declare the profile as profileKind='kind'.`
    );
  }

  if (entityScope !== undefined) return entityScope;

  if (kind === "role") return "workspace";

  // A kind with no declared entityScope now lands POD-WIDE — the doctrine
  // default, and the inverse of the pre-0220 behaviour. Surfaced so an operator
  // can see which writer is relying on the default; it is NOT an error, and it
  // must NOT throw: the template-install path
  // (`reconcile-workspace-from-definition.ts`) and the entity auto-create paths
  // legitimately omit it, and throwing would block every template package
  // published before this doctrine existed.
  console.warn(
    `[profiles] '${slug}': profileKind='kind' declared no entityScope — ` +
      `defaulting to 'pod' (kinds are pod-wide). Declare ` +
      `entityScope: 'workspace' explicitly if this kind is app-specific.`
  );
  return "pod";
}

/** Optional narrowing for callers that already resolved profile identity. */
export interface AccessibleProfileFilters {
  ids?: string[];
  slugs?: string[];
}

/**
 * THE kind floor: which profiles resolve under a lens, shared by the slug
 * resolvers and the listing (`getBySlug`, `getBySlugForWorkspace`,
 * `getAccessibleProfiles`).
 *
 *  - system rows, and the person's own user rows;
 *  - in a workspace lens: rows homed there, and shared rows granted to it
 *    (`space_access`);
 *  - with no lens: the same for every workspace the person can see, plus
 *    shared rows with no home; with no person either (a system caller), every
 *    shared row;
 *  - a POD-WIDE kind (`entityScope = 'pod'`, profileKind kind): its entities
 *    have no space, so the kind resolves in every lens, but only for a person
 *    who can see its home space (a private space's kind stays private); a
 *    system caller with no lens and no person reads every one. Its `scope` is
 *    not changed to `system`: system rows are the catalog's, owned by
 *    reconcilers.
 */
export function kindVisibleWhere(lens: {
  workspaceId?: string | null;
  userId?: string;
}): SQL {
  const { workspaceId, userId } = lens;
  const seen = userId
    ? unionAll(
        memberWorkspaceIdsQuery(userId),
        ownedWorkspaceIdsQuery(userId),
        podVisibleWorkspaceIdsQuery(userId)
      )
    : undefined;
  // Plain names: a relational query re-aliases every column of the outer table.
  const grantedIn = (spaces: string | NonNullable<typeof seen>) =>
    sql`exists (select 1 from space_access sa where sa.object_type = 'profile' and sa.object_id = ${profiles.id} and ${
      typeof spaces === "string"
        ? sql`sa.workspace_id = ${spaces}`
        : sql`sa.workspace_id in (${spaces})`
    })`;
  const homed = inArray(profiles.scope, [
    ProfileScope.WORKSPACE,
    ProfileScope.SHARED,
  ]);

  const branches: Array<SQL | undefined> = [
    eq(profiles.scope, ProfileScope.SYSTEM),
    seen || !workspaceId
      ? and(
          eq(profiles.profileKind, "kind"),
          eq(profiles.entityScope, "pod"),
          homed,
          seen ? inArray(profiles.workspaceId, seen) : undefined
        )
      : undefined,
  ];
  if (userId) {
    branches.push(
      and(eq(profiles.scope, ProfileScope.USER), eq(profiles.userId, userId))
    );
  }
  if (workspaceId) {
    branches.push(
      and(homed, eq(profiles.workspaceId, workspaceId)),
      and(eq(profiles.scope, ProfileScope.SHARED), grantedIn(workspaceId))
    );
  } else if (seen) {
    branches.push(
      and(homed, inArray(profiles.workspaceId, seen)),
      and(
        eq(profiles.scope, ProfileScope.SHARED),
        or(isNull(profiles.workspaceId), grantedIn(seen))
      )
    );
  } else {
    branches.push(eq(profiles.scope, ProfileScope.SHARED));
  }
  return or(...branches)!;
}

/**
 * THE slug-resolution probe predicate (D8 / R2). A probe kind is hidden from
 * listings, so outside a probe context it must not resolve by slug either:
 * otherwise a human `entities.create` lands on a hidden kind, and the template
 * resolver silently reuses it instead of creating the real one. Inside a probe
 * context probes still resolve, so dogfood can use its own probe kinds.
 * `and(...)` drops `undefined`.
 */
function slugResolvableWhere() {
  return isProbeWriteContext()
    ? undefined
    : sql`${profiles.origin} <> ${PROFILE_ORIGIN_PROBE}`;
}

export class ProfileRepository {
  constructor(private db: PostgresJsDatabase<typeof schema>) {}

  /**
   * Create a new profile
   */
  async create(input: CreateProfileInput): Promise<Profile> {
    // A slug whose concept has a first-class home elsewhere (`project` ⇒ the
    // `projects` table) can never become an entity profile. Checked HERE
    // because this method is the floor under every create door — tRPC
    // `profiles.createProfile`, MCP `synap_define_kind`, the proposal
    // materializer, template install, workspace-definition reconcile, and
    // `ensureSystemProfiles` all land on it.
    assertProfileSlugNotReserved(input.slug);

    // D6 floor: an agent never creates a kind or role directly, whichever door
    // it came through. An approved proposal is materialised by a human door,
    // which never enters the acting-agent scope.
    if (getActingAgentUserId()) {
      throw new AgentKindRequiresProposalError(input.slug);
    }

    // Kind-twin floor: a KIND is one row per slug. A workspace/user-scoped
    // kind row for a slug an ACTIVE system/shared kind already holds is a twin
    // (entities stay row-blind on `type`, but schema splits by profile id) —
    // refuse it, naming the holder so the door can reuse it instead. Checked
    // here because this method is the floor under every create door; the one
    // write that bypasses it (peer sync, `sync-materializer.ts`) restates it.
    // A probe create is exempt: probes are dogfood scaffolding, hidden from
    // every slug read outside a probe context.
    if (!isProbeWriteContext() && createCanMintKindTwin(input)) {
      const holder = await this.findActivePodWideKind(input.slug);
      if (holder) throw new ProfileKindTwinError(input.slug, holder);
    }

    // Validate parent profile exists if provided
    if (input.parentProfileId) {
      const parent = await this.getById(input.parentProfileId);
      if (!parent) {
        throw new Error(`Parent profile ${input.parentProfileId} not found`);
      }
    }

    // Default semanticSlug to slug — every profile is cross-workspace queryable by default.
    // Pass null explicitly to mark a profile as private (no cross-workspace semantics).
    const resolvedSemanticSlug =
      input.semanticSlug !== undefined ? input.semanticSlug : input.slug;

    const resolvedEntityScope = resolveEntityScope(
      input.slug,
      input.profileKind,
      input.entityScope
    );

    // D8 — the floor, not the door: a TEST-key request's profile is a probe
    // whatever the caller claimed, and a probe is never vetted.
    const probe = isProbeWriteContext();
    const origin: ProfileOrigin = probe ? PROFILE_ORIGIN_PROBE : input.origin;
    const lifecycle: ProfileLifecycle = probe
      ? "experimental"
      : (input.lifecycle ?? "active");
    if ((input.ownerKind === undefined) !== (input.ownerId === undefined)) {
      throw new Error(
        `Profile '${input.slug}': ownerKind and ownerId must be given together.`
      );
    }

    // R2: a probe row holding this create's unique-index SEAT never blocks a
    // real create — it is reclaimed in place (same id, restamped). The seat
    // predicate mirrors the partial unique indexes exactly (is_active-blind).
    // Inside a probe context there is no reclaim: probe vs probe collides.
    if (!probe) {
      const seatScope = input.scope || ProfileScope.WORKSPACE;
      const seatWhere =
        seatScope === ProfileScope.SYSTEM || seatScope === ProfileScope.SHARED
          ? inArray(profiles.scope, [ProfileScope.SYSTEM, ProfileScope.SHARED])
          : seatScope === ProfileScope.WORKSPACE && input.workspaceId
            ? and(
                eq(profiles.scope, ProfileScope.WORKSPACE),
                eq(profiles.workspaceId, input.workspaceId)
              )
            : seatScope === ProfileScope.USER && input.userId
              ? and(
                  eq(profiles.scope, ProfileScope.USER),
                  eq(profiles.userId, input.userId)
                )
              : undefined;
      const probeSeat = seatWhere
        ? await this.db.query.profiles.findFirst({
            where: and(
              eq(profiles.slug, input.slug),
              eq(profiles.origin, PROFILE_ORIGIN_PROBE),
              seatWhere
            ),
          })
        : undefined;
      if (probeSeat) {
        const [reclaimed] = await this.db
          .update(profiles)
          .set({
            origin,
            lifecycle,
            ownerKind: (input.ownerKind ?? null) as ProfileOwnerKind | null,
            ownerId: input.ownerId ?? null,
            displayName: input.displayName,
            uiHints: input.uiHints || {},
            isActive: true,
            updatedAt: new Date(),
          })
          .where(eq(profiles.id, probeSeat.id))
          .returning();
        return reclaimed;
      }
    }

    const [profile] = await this.db
      .insert(profiles)
      .values({
        ...(input.id ? { id: input.id } : {}),
        slug: input.slug,
        origin,
        lifecycle,
        ownerKind: (input.ownerKind ?? null) as ProfileOwnerKind | null,
        ownerId: input.ownerId ?? null,
        displayName: input.displayName,
        parentProfileId: input.parentProfileId || null,
        uiHints: input.uiHints || {},
        defaultValues: input.defaultValues || {},
        scope: input.scope || ProfileScope.WORKSPACE,
        entityScope: resolvedEntityScope,
        userId: input.userId || null,
        workspaceId: input.workspaceId || null,
        semanticSlug: resolvedSemanticSlug,
        isActive: true,
        version: 1,
        ...(input.profileKind ? { profileKind: input.profileKind } : {}),
        ...(input.applicableKinds
          ? { applicableKinds: input.applicableKinds }
          : {}),
        ...(input.roleCategory != null
          ? { roleCategory: input.roleCategory }
          : {}),
      } as NewProfile)
      .returning();

    return profile;
  }

  /**
   * Get a profile by slug, workspace-aware.
   *
   * - With workspaceId: returns the best-matching profile accessible to that
   *   workspace (workspace-owned > shared > system). Same as getBySlugForWorkspace.
   * - Without workspaceId: returns only system or shared profiles (pod-wide concepts).
   *   Use this for contexts that have no workspace (scripts, system jobs, etc.).
   */
  async getBySlug(
    slug: string,
    workspaceId?: string,
    userId?: string
  ): Promise<Profile | null> {
    if (workspaceId) {
      return this.getBySlugForWorkspace(slug, workspaceId, userId);
    }
    // Deterministic twin resolution: one slug can be carried by several rows,
    // and this resolver feeds entities.create's entityScope decision and
    // FacetRepository.attach's profile pick. Ranked by the shared precedence
    // rule (the pod-wide row wins with no lens); created_at ASC as tie-break.
    const rows = await this.db.query.profiles.findMany({
      where: and(
        eq(profiles.slug, slug),
        eq(profiles.isActive, true),
        slugResolvableWhere(),
        kindVisibleWhere({ userId })
      ),
    });
    if (rows.length === 0) return null;
    rows.sort(compareForSlug("pod"));
    return rows[0];
  }

  /**
   * The best-matching profile for a slug inside one workspace, by the shared
   * precedence rule: the workspace's own row, then a shared row, then system,
   * then a pod-wide kind homed in another space. Null when none is visible
   * there ({@link kindVisibleWhere}).
   */
  async getBySlugForWorkspace(
    slug: string,
    workspaceId: string,
    userId?: string
  ): Promise<Profile | null> {
    const rows = await this.db
      .select({ p: profiles })
      .from(profiles)
      .where(
        and(
          eq(profiles.slug, slug),
          eq(profiles.isActive, true),
          slugResolvableWhere(),
          kindVisibleWhere({ workspaceId, userId })
        )
      );
    if (rows.length === 0) return null;
    const byPrecedence = compareForSlug("workspace", workspaceId);
    rows.sort((a, b) => byPrecedence(a.p, b.p));
    return rows[0].p;
  }

  /**
   * {@link getBySlugForWorkspace} for many slugs in ONE read: the same
   * visibility floor and the same precedence rule, per slug. A slug nothing
   * visible carries is absent from the map.
   */
  async getBySlugsForWorkspace(
    slugs: readonly string[],
    workspaceId: string,
    userId?: string
  ): Promise<Map<string, Profile>> {
    const out = new Map<string, Profile>();
    if (slugs.length === 0) return out;
    const rows = await this.db
      .select({ p: profiles })
      .from(profiles)
      .where(
        and(
          inArray(profiles.slug, [...new Set(slugs)]),
          eq(profiles.isActive, true),
          slugResolvableWhere(),
          kindVisibleWhere({ workspaceId, userId })
        )
      );
    const byPrecedence = compareForSlug("workspace", workspaceId);
    rows.sort((a, b) => byPrecedence(a.p, b.p));
    for (const { p } of rows) if (!out.has(p.slug)) out.set(p.slug, p);
    return out;
  }

  /**
   * All active profiles carrying a slug, across EVERY scope (system/shared/
   * workspace/user) and workspace. Unlike `getBySlug`/`getBySlugForWorkspace`
   * this applies NO visibility floor — it is the pod-wide DEDUP probe used by
   * the template-apply resolver to detect an existing profile (even one owned by
   * another workspace) so it can resolve-and-share instead of minting a
   * duplicate. NEVER use this for a user-facing read; it is a provisioning-time
   * existence check only.
   */
  async findActiveBySlugAnyScope(slug: string): Promise<Profile[]> {
    return this.db.query.profiles.findMany({
      where: and(
        eq(profiles.slug, slug),
        eq(profiles.isActive, true),
        slugResolvableWhere()
      ),
    });
  }

  /**
   * The ACTIVE system/shared KIND row holding this slug, if any — the holder
   * the kind-twin floor in `create()` refuses to shadow. At most one exists
   * (`profiles_slug_system_shared_uniq`). Probe rows are not holders: they are
   * hidden from slug reads, and a real create reclaims rather than twins them.
   */
  async findActivePodWideKind(
    slug: string
  ): Promise<{ id: string; scope: string } | null> {
    const row = await this.db.query.profiles.findFirst({
      where: and(
        eq(profiles.slug, slug),
        eq(profiles.isActive, true),
        eq(profiles.profileKind, "kind"),
        inArray(profiles.scope, [ProfileScope.SYSTEM, ProfileScope.SHARED]),
        sql`${profiles.origin} <> ${PROFILE_ORIGIN_PROBE}`
      ),
      columns: { id: true, scope: true },
    });
    return row ?? null;
  }

  /**
   * Every row holding this slug at POD-WIDE scope — INCLUDING soft-deleted ones.
   *
   * This mirrors the `profiles_slug_system_shared_uniq` partial unique index
   * EXACTLY (`ON (slug) WHERE scope IN ('system','shared')` — note it has NO
   * `is_active` predicate, see `migrations/0000_baseline_schema.sql:269-271`).
   * Because `delete()` is a SOFT delete (`isActive = false`), a deleted shared
   * row is invisible to `findActiveBySlugAnyScope` but STILL HOLDS the index —
   * so flipping another row's scope to `shared` would raise a unique violation.
   * The template-apply resolver uses this to know, BEFORE writing, whether a
   * promotion to `shared` is even possible. Provisioning-time probe only — no
   * visibility floor; never use for a user-facing read.
   */
  async findPodWideBySlugIncludingInactive(slug: string): Promise<Profile[]> {
    return this.db.query.profiles.findMany({
      where: and(
        eq(profiles.slug, slug),
        inArray(profiles.scope, [ProfileScope.SYSTEM, ProfileScope.SHARED])
      ),
    });
  }

  /**
   * Every row holding this slug at WORKSPACE scope in a given workspace —
   * INCLUDING soft-deleted ones.
   *
   * The is_active-blind SIBLING of `findPodWideBySlugIncludingInactive`. This
   * mirrors the `profiles_slug_workspace_uniq` partial unique index EXACTLY
   * (`ON (slug, workspace_id) WHERE scope = 'workspace'` — note it has NO
   * `is_active` predicate, see `migrations/0000_baseline_schema.sql:273-275`).
   * Because `delete()` is a SOFT delete (`isActive = false`), a deleted
   * workspace-scoped row is invisible to `findActiveBySlugAnyScope` but STILL
   * HOLDS the seat — so a workspace-scoped `create()` for that slug would raise
   * a unique violation and abort the whole apply. The template-apply resolver
   * uses this to know, BEFORE writing, whether the seat is free (and to revive
   * the holder instead of crashing). Provisioning-time probe only — no
   * visibility floor; never use for a user-facing read.
   */
  async findWorkspaceScopedBySlugIncludingInactive(
    slug: string,
    workspaceId: string
  ): Promise<Profile[]> {
    return this.db.query.profiles.findMany({
      where: and(
        eq(profiles.slug, slug),
        eq(profiles.workspaceId, workspaceId),
        eq(profiles.scope, ProfileScope.WORKSPACE)
      ),
    });
  }

  /**
   * Get profile by ID
   */
  async getById(id: string): Promise<Profile | null> {
    const result = await this.db.query.profiles.findFirst({
      where: eq(profiles.id, id),
    });

    return result || null;
  }

  /**
   * Grant a workspace access to a shared profile.
   * Safe to call multiple times (no-op if access already exists).
   */
  async grantAccess(
    profileId: string,
    workspaceId: string,
    grantedBy?: string
  ): Promise<void> {
    await grantSpaceAccess(this.db, {
      objectType: "profile",
      objectId: profileId,
      workspaceId,
      grantedBy,
    });
  }

  /**
   * Revoke a workspace's access to a shared profile.
   */
  async revokeAccess(profileId: string, workspaceId: string): Promise<void> {
    await revokeSpaceAccess(this.db, {
      objectType: "profile",
      objectId: profileId,
      workspaceId,
    });
  }

  /**
   * Get all workspaces that have access to a shared profile.
   */
  async getGrantedWorkspaces(profileId: string): Promise<string[]> {
    const rows = await this.db
      .select({ workspaceId: spaceAccess.workspaceId })
      .from(spaceAccess)
      .where(
        and(
          eq(spaceAccess.objectType, "profile"),
          eq(spaceAccess.objectId, profileId)
        )
      );
    return rows.map((r) => r.workspaceId);
  }

  /**
   * Get accessible profiles for a user/workspace.
   *
   * Returns: system profiles + workspace-owned profiles + user profiles
   *          + shared profiles explicitly granted to this workspace.
   *
   * Uses a single LEFT JOIN query (1 round-trip) instead of 3 sequential queries.
   */
  async getAccessibleProfiles(
    userId: string,
    workspaceId: string,
    filters?: AccessibleProfileFilters
  ): Promise<Profile[]> {
    // An explicit empty selection means no profile rows. This is useful for
    // progressive schema reads and avoids emitting an invalid `IN ()` clause.
    if (
      (filters?.ids !== undefined && filters.ids.length === 0) ||
      (filters?.slugs !== undefined && filters.slugs.length === 0)
    ) {
      return [];
    }
    // A workspace-less context passes "" here: no lens, the person's floor.
    const selectionConditions = [
      eq(profiles.isActive, true),
      kindVisibleWhere({ userId, workspaceId: workspaceId || null }),
    ];
    if (filters?.ids)
      selectionConditions.push(inArray(profiles.id, filters.ids));
    if (filters?.slugs)
      selectionConditions.push(inArray(profiles.slug, filters.slugs));

    const rows = await this.db
      .selectDistinctOn([profiles.id], { p: profiles })
      .from(profiles)
      .where(and(...selectionConditions))
      .orderBy(profiles.id, profiles.displayName);

    // A reserved slug (e.g. `project`) can have an active row that predates
    // the reservation — the write floors refuse creating a NEW one, but this
    // is the ONE read floor every listing door shares, so it is where an
    // already-existing reserved row stops being advertised as a choosable
    // kind. See `excludeReservedProfiles`.
    //
    // Probe rows (D8) are not advertised; getById still reads them. Reserved
    // stays outermost (tripwire pin).
    return excludeReservedProfiles(excludeProbeProfiles(rows.map((r) => r.p)));
  }

  /**
   * Get profile hierarchy (root → leaf)
   */
  async getHierarchy(profileId: string): Promise<Profile[]> {
    const hierarchy: Profile[] = [];
    let current: Profile | null = await this.getById(profileId);

    while (current) {
      hierarchy.push(current);
      if (current.parentProfileId) {
        current = await this.getById(current.parentProfileId);
      } else {
        break;
      }
    }

    return hierarchy.reverse(); // Root → Leaf
  }

  /**
   * Get all profiles that share a semantic slug, optionally filtered to specific workspaces.
   *
   * Use this for cross-workspace queries: "give me all profiles that represent 'task'
   * across workspaces A, B and C" — each workspace may have its own schema but they
   * all refer to the same concept.
   */
  async getBySemanticSlug(
    semanticSlug: string,
    workspaceIds?: string[]
  ): Promise<Profile[]> {
    const conditions = [
      eq(profiles.semanticSlug, semanticSlug),
      eq(profiles.isActive, true),
    ];
    if (workspaceIds && workspaceIds.length > 0) {
      conditions.push(inArray(profiles.workspaceId, workspaceIds));
    }
    return this.db.query.profiles.findMany({
      where: and(...conditions),
    });
  }

  /**
   * Update profile
   */
  async update(
    id: string,
    input: Partial<CreateProfileInput>
  ): Promise<Profile> {
    const updateData: Partial<NewProfile> = {};

    if (input.displayName !== undefined)
      updateData.displayName = input.displayName;
    if (input.parentProfileId !== undefined)
      updateData.parentProfileId = input.parentProfileId || null;
    if (input.uiHints !== undefined) updateData.uiHints = input.uiHints;
    if (input.defaultValues !== undefined)
      updateData.defaultValues = input.defaultValues;
    if (input.scope !== undefined) updateData.scope = input.scope;
    if (input.entityScope !== undefined)
      updateData.entityScope = input.entityScope;
    if (input.userId !== undefined) updateData.userId = input.userId || null;
    if (input.workspaceId !== undefined)
      updateData.workspaceId = input.workspaceId || null;
    if (input.defaultListRenderer !== undefined)
      updateData.defaultListRenderer = input.defaultListRenderer;
    if (input.defaultDetailRenderer !== undefined)
      updateData.defaultDetailRenderer = input.defaultDetailRenderer;
    if (input.defaultDashboardRenderer !== undefined)
      updateData.defaultDashboardRenderer = input.defaultDashboardRenderer;
    if (input.defaultRenderers !== undefined)
      updateData.defaultRenderers = input.defaultRenderers;
    if (input.aiPosture !== undefined) updateData.aiPosture = input.aiPosture;
    if (input.applicableKinds !== undefined)
      updateData.applicableKinds = input.applicableKinds;
    if (input.roleCategory !== undefined)
      updateData.roleCategory = input.roleCategory;

    // Increment version on update
    const current = await this.getById(id);
    if (current) {
      updateData.version = current.version + 1;
    }

    // Same doctrine floor as create(): an UPDATE must not be the back door that
    // makes a role pod-wide. `update()` never writes profile_kind, so the live
    // row is the authority on which kind this is.
    if (input.entityScope !== undefined && current) {
      resolveEntityScope(
        current.slug,
        current.profileKind as "kind" | "role",
        input.entityScope
      );
    }

    updateData.updatedAt = new Date();

    const [profile] = await this.db
      .update(profiles)
      .set({
        ...updateData,
        // A `uiHints` patch replaces the jsonb — but never the retirement
        // tombstone, or a patch to a retired row would make it revivable.
        ...(input.uiHints !== undefined
          ? { uiHints: uiHintsKeepingRetirement(input.uiHints) }
          : {}),
      })
      .where(eq(profiles.id, id))
      .returning();

    if (!profile) {
      throw new Error(`Profile ${id} not found`);
    }

    return profile;
  }

  /**
   * Turn a kind nothing uses into a role on `applicableKinds`; its name, look
   * and fields stay. False when it was left, because something uses it:
   *   - a record (a deleted one counts, it can come back), a child type, a
   *     field of its own;
   *   - a view, automation or playbook that names it (its id, or its slug as a
   *     quoted value anywhere in the row), or a rule about it. A new record of
   *     the role is stored as the kind under it, so an automation that waits
   *     for this type would never run again, without a word.
   * One statement, so the check and the write are one. What it cannot see is a
   * record another transaction has inserted and not committed yet.
   */
  async turnUnusedKindIntoRole(
    id: string,
    applicableKinds: string[]
  ): Promise<boolean> {
    const named = (row: SQL) =>
      sql`(strpos(to_jsonb(${row})::text, ${id}) > 0 or to_jsonb(${row})::text ~ ('["'']' || ${profiles.slug} || '\\\\?["'']'))`;
    const turned = await this.db
      .update(profiles)
      .set({
        profileKind: "role",
        applicableKinds,
        entityScope: "workspace",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(profiles.id, id),
          eq(profiles.profileKind, "kind"),
          sql`not exists (select 1 from entities e where e.profile_id = ${id}::uuid or e.type = ${profiles.slug})`,
          sql`not exists (select 1 from profiles child where child.parent_profile_id = ${id}::uuid)`,
          sql`not exists (select 1 from property_defs d where d.profile_id = ${id}::uuid)`,
          sql`not exists (select 1 from views v where ${named(sql`v`)})`,
          sql`not exists (select 1 from automations a where ${named(sql`a`)})`,
          sql`not exists (select 1 from playbooks b where ${named(sql`b`)})`,
          sql`not exists (select 1 from governance_rules r where r.target_profile = ${profiles.slug} and r.revoked_at is null)`
        )
      )
      .returning({ id: profiles.id });
    return turned.length > 0;
  }

  /**
   * Revive a soft-deleted profile — the exact inverse of `delete()`.
   *
   * `update()` cannot do this: `isActive` is deliberately absent from
   * `CreateProfileInput`, so un-deleting is not reachable through the general
   * patch door. It needs to be reachable because the `profiles_slug_*_uniq`
   * indexes are is_active-BLIND while `delete()` is a SOFT delete: a deleted row
   * still occupies the slug's unique seat, so a create for that slug raises
   * 23505. Reviving the holder is the only outcome that is neither a crash nor a
   * duplicate — it is the same slug in the same place, merely soft-deleted.
   * Returns the revived row so the caller can reuse it directly.
   */
  async reactivate(id: string): Promise<Profile> {
    // The reservation is a floor on the LIVE state of the table, not only on
    // inserts: migration 0151 retired the `project` profile by flipping
    // `is_active = false`, and this method is the exact inverse of that flip.
    // Without the check here the reservation would be one `reactivate()` call
    // deep. Takes an id, so the slug has to be loaded to be judged.
    const current = await this.getById(id);
    if (current) assertProfileSlugNotReserved(current.slug);

    // An explicit restore also lifts the retirement tombstone
    // (`ui_hints.retired`), or the next template apply would still refuse the
    // row. Other ui_hints keys are kept.
    const [profile] = await this.db
      .update(profiles)
      .set({
        isActive: true,
        uiHints: drizzleSql`coalesce(${profiles.uiHints}, '{}'::jsonb) - 'retired'`,
        updatedAt: new Date(),
      })
      .where(eq(profiles.id, id))
      .returning();

    if (!profile) {
      throw new Error(`Profile ${id} not found`);
    }

    return profile;
  }

  /**
   * Delete profile (soft delete). Goes through `markProfileRetired`, so the row
   * carries a `ui_hints.retired` tombstone and a template apply will not revive
   * it. `reactivate()` is the inverse.
   */
  async delete(id: string): Promise<void> {
    await markProfileRetired(this.db, id, { reason: "deleted" });
  }
}

/**
 * `update()`'s `ui_hints` value: the caller's patch MINUS any `retired` key,
 * plus the row's EXISTING `retired` tombstone when it has one. The tombstone is
 * written only by `markProfileRetired` (and the conversion engine's raw twin)
 * and cleared only by `reactivate()` — never forged or wiped by a general patch.
 * "Has one" matches readProfileRetirement: any object (arrays included).
 */
function uiHintsKeepingRetirement(
  patch: Record<string, unknown> | null | undefined
) {
  const { retired: _ignored, ...rest } = patch ?? {};
  return drizzleSql`${JSON.stringify(rest)}::jsonb || CASE WHEN coalesce(jsonb_typeof(${profiles.uiHints} -> 'retired'), 'null') IN ('object', 'array') THEN jsonb_build_object('retired', ${profiles.uiHints} -> 'retired') ELSE '{}'::jsonb END`;
}

/**
 * THE ONE retirement write: `is_active = false` AND the `ui_hints.retired`
 * tombstone (`ProfileRetirement`, read by `readProfileRetirement`), in ONE
 * UPDATE. The tombstone is jsonb-MERGED into the existing `ui_hints`, so
 * icon/color/description survive. `ProfileRepository.delete()` delegates here;
 * a governed retire or a conversion tail should too — a bare
 * `is_active = false` flip is revived by the next template apply.
 *
 * `db` is the `update` capability of the handle `ProfileRepository` takes, so
 * the module db and a transaction handle are both accepted.
 * `ProfileRepository.reactivate()` is the inverse and clears the tombstone.
 */
export async function markProfileRetired(
  db: Pick<PostgresJsDatabase<typeof schema>, "update">,
  profileId: string,
  opts: {
    reason: string;
    byProposalId?: string;
    mergedInto?: string;
    at?: Date;
  }
): Promise<void> {
  const retired: ProfileRetirement = {
    at: (opts.at ?? new Date()).toISOString(),
    reason: opts.reason,
    ...(opts.byProposalId ? { byProposalId: opts.byProposalId } : {}),
    ...(opts.mergedInto ? { mergedInto: opts.mergedInto } : {}),
  };
  await db
    .update(profiles)
    .set({
      isActive: false,
      uiHints: drizzleSql`coalesce(${profiles.uiHints}, '{}'::jsonb) || jsonb_build_object('retired', ${JSON.stringify(retired)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(eq(profiles.id, profileId));
}

/**
 * Move a kind out of a space that is being deleted, to `workspaceId` (null = no
 * space owns it). A workspace-owned row follows its home. Which kinds move, and
 * where, is decided by `keepKindsUsedElsewhere`.
 */
export async function moveProfileHome(
  db: Pick<PostgresJsDatabase<typeof schema>, "update">,
  profileId: string,
  move: { from: string; workspaceId: string | null; scope: ProfileScope }
): Promise<void> {
  await db
    .update(profiles)
    .set({
      workspaceId: move.workspaceId,
      scope: move.scope,
      ...(move.workspaceId
        ? {
            ownerId: drizzleSql`case when ${profiles.ownerKind} = 'workspace' and ${profiles.ownerId} = ${move.from} then ${move.workspaceId} else ${profiles.ownerId} end`,
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(profiles.id, profileId));
}

/**
 * Merge marks into a type's `ui_hints` that say where it comes from (which
 * template named it). The type itself was not modified: its date does not move
 * and nobody is told.
 */
export async function markProfile(
  db: Pick<PostgresJsDatabase<typeof schema>, "update">,
  profileId: string,
  marks: Record<string, string>
): Promise<void> {
  await db
    .update(profiles)
    .set({
      uiHints: sql`coalesce(${profiles.uiHints}, '{}'::jsonb) || ${JSON.stringify(marks)}::jsonb`,
    })
    .where(eq(profiles.id, profileId));
}

/**
 * THE ONE write of a profile's `ui_hints.presentation` (a kind's presentation
 * family + media source, declared on its catalog profile — config, not
 * renderer code — and stored in `uiHints` so no migration is needed).
 *
 * `ui_hints` is otherwise CREATE-ONLY on the template doors, so an existing
 * pod's profile would never learn a presentation the catalog added later. This
 * jsonb-MERGES the one key into the live row: icon, color, description, the
 * retirement tombstone and every other key survive. Idempotent and race-free —
 * the UPDATE only fires when the stored value IS DISTINCT FROM the declared one
 * (jsonb equality, key-order blind), and returns whether it wrote.
 *
 * A person's edit is never overwritten. Every write also stamps the value it
 * wrote at `ui_hints.presentationFromCatalog`; a later catalog value replaces
 * the stored one only while the stored one still EQUALS that stamp (nobody
 * changed it since). An edit through `profiles.update` diverges from the
 * stamp and is left alone; a presentation with NO stamp was not written here
 * (an edit, or a row older than the stamp) and is left alone too. The stamp
 * asserts exactly what the comparator reads: the value this door wrote.
 *
 * NOT a validator, by design: the ONE parser, `parseProfilePresentation`
 * (`@synap-core/types/presentation`), runs at the doors that accept a
 * declaration — the catalog validator, the tRPC definition schemas, MCP
 * `define_kind` — and again in every reader's normaliser. This writer stores
 * what those doors already accepted.
 */
export async function setProfilePresentation(
  db: Pick<PostgresJsDatabase<typeof schema>, "update" | "select">,
  profileId: string,
  presentation: Record<string, unknown>,
  opts: {
    /**
     * Backfill only: write when the row has NO presentation yet. The system
     * seeder uses it so a template that refines a system kind (life-os
     * `person` adds its avatar) is never flipped back on the next boot.
     */
    onlyIfAbsent?: boolean;
    /** Answer whether it would write, and write nothing. */
    dryRun?: boolean;
  } = {}
): Promise<boolean> {
  const json = JSON.stringify(presentation);
  const stored = drizzleSql`(${profiles.uiHints} -> 'presentation')`;
  const stamp = drizzleSql`(${profiles.uiHints} -> ${PRESENTATION_FROM_CATALOG_KEY}::text)`;
  const writable = and(
    eq(profiles.id, profileId),
    opts.onlyIfAbsent
      ? drizzleSql`${stored} IS NULL`
      : drizzleSql`${stored} IS DISTINCT FROM ${json}::jsonb AND (${stored} IS NULL OR ${stored} = ${stamp})`
  );
  if (opts.dryRun)
    return (
      (await db.select({ id: profiles.id }).from(profiles).where(writable))
        .length > 0
    );
  const rows = await db
    .update(profiles)
    .set({
      uiHints: drizzleSql`coalesce(${profiles.uiHints}, '{}'::jsonb) || jsonb_build_object('presentation', ${json}::jsonb, ${PRESENTATION_FROM_CATALOG_KEY}::text, ${json}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(writable)
    .returning({ id: profiles.id });
  return rows.length > 0;
}

/** What a type says it is for: that key only, every other hint is kept. */
export async function setProfileDescription(
  db: Pick<PostgresJsDatabase<typeof schema>, "update">,
  profileId: string,
  description: string
): Promise<void> {
  await db
    .update(profiles)
    .set({
      uiHints: drizzleSql`coalesce(${profiles.uiHints}, '{}'::jsonb) || jsonb_build_object('description', ${description}::text)`,
      updatedAt: new Date(),
    })
    .where(eq(profiles.id, profileId));
}

/**
 * `ui_hints` key holding the presentation the CATALOG last wrote (see
 * `setProfilePresentation`). Server-owned: `profiles.update` carries it over
 * when a caller's `uiHints` omits it.
 */
export const PRESENTATION_FROM_CATALOG_KEY = "presentationFromCatalog";

/**
 * `ui_hints` key holding the field slugs a start has GIVEN a built-in type
 * (`ensureSystemProfiles`). Server-owned like the stamps above: a settings save
 * that omits it keeps it, or the next start would take a field the person took
 * off for a new one.
 */
export const SYSTEM_FIELDS_GIVEN_KEY = "systemFieldsGiven";

/**
 * A caller's full `uiHints` replacement, with the server-owned catalog stamps
 * (its presentation, its name) carried over from the stored row when the caller did not send it. Without
 * this, a client that round-trips uiHints without the stamp would make the
 * stored presentation read as "never written by the catalog" — and the
 * catalog could no longer update an UNEDITED one.
 */
export function withCatalogPresentationStamp(
  stored: unknown,
  next: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!next || !stored || typeof stored !== "object") return next;
  let out = next;
  for (const key of [
    PRESENTATION_FROM_CATALOG_KEY,
    SYSTEM_FIELDS_GIVEN_KEY,
    SYSTEM_STATES_GIVEN_KEY,
    SYSTEM_STATES_LOGGED_KEY,
    KIND_NAME_STAMP_KEY,
    KIND_PACKAGE_STAMP_KEY,
  ]) {
    const stamp = (stored as Record<string, unknown>)[key];
    if (stamp !== undefined && !(key in out)) out = { ...out, [key]: stamp };
  }
  return out;
}

/**
 * A definition profile's declared presentation: the top-level authoring
 * spelling (`presentation:` on a catalog YAML profile) wins over the CP
 * registry spelling (`uiHints.presentation`). Shape floor only (a plain
 * object) — see `setProfilePresentation` for where it is parsed.
 */
export function declaredProfilePresentation(profile: {
  presentation?: unknown;
  uiHints?: unknown;
}): Record<string, unknown> | null {
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  if (isRecord(profile.presentation)) return profile.presentation;
  const hinted = isRecord(profile.uiHints)
    ? profile.uiHints.presentation
    : undefined;
  return isRecord(hinted) ? hinted : null;
}
