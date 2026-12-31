/**
 * Package Dependency Resolver
 * ===========================
 *
 * The install-time resolver for template-composition dependencies (the
 * Enterprise-OS "template dependencies" feature). Given a `PackageDefinition`
 * about to be applied via `POST /api/hub/packages/apply`, it walks the package's
 * declared `dependencies[]` and builds the pod's template graph:
 *
 *   - `require` (default): the dependency must be PRESENT on the pod as its own
 *     artifact. For a built-in `workspace` template we install it if absent;
 *     otherwise we record it as required-but-absent (surfaced, never fatal).
 *   - `compose`: this package is an OVERLAY on the dependency's workspace. The
 *     base workspace is ensured present (installed from its built-in template if
 *     absent), and its id is returned as `composeTargetWorkspaceId`. The caller
 *     then layers THIS package additively onto it via
 *     `reconcileWorkspaceFromDefinition` — no second workspace is created.
 *
 * COMPOSE IS TRANSITIVE. A dependency template that ITSELF declares `compose`
 * is an overlay, and it stays one no matter how it was reached. When we
 * `require` such a template (e.g. `the-arch` requires `grants`, and `grants`
 * declares `compose: operations`), we resolve ITS base first and layer it onto
 * that base — we do NOT materialize it as a standalone workspace. Doing so used
 * to create a rogue "Grants Pipeline" workspace whose `subtype: operations`
 * then COLLIDED with the real Operations workspace in `findWorkspaceBySubtype`,
 * making every later compose target a coin-flip between the two.
 *
 * Semantics enforced here:
 *   - Only `kind:'workspace'` dependencies can be `compose`d.
 *   - At most ONE `compose` dependency per package — at EVERY level, not just
 *     the top (else a clear error).
 *   - Dependencies are processed deps-first (a base template's own dependencies
 *     are ensured before the base installs/composes), with a slug-keyed cycle guard.
 *
 * A nested `compose` still never sets `composeTargetWorkspaceId`: that field is
 * the TOP-LEVEL package's own overlay target (what the CALLER layers itself
 * onto). A nested overlay is composed HERE, by this module, onto its own base.
 *
 * This is a pure composition layer: workspace materialization is delegated to
 * `applyLayerOne` (the one template apply's lookup + plan + layer 1) and overlay layering to `composeOntoBaseWorkspace` (the ONE compose
 * door, shared with `materializeWorkspaceCore`) — neither is reimplemented here.
 * Presence resolution is access-gated by relation: a `compose` base only counts
 * if the acting user has an editor+ role on it (composing writes onto it, so it
 * can never widen access), while a `require` base only needs to be visible
 * (nothing is written), so an existing base is reused instead of a duplicate
 * being installed.
 *
 * RECURSION SAFETY (why this does NOT route through `materializeWorkspaceCore`):
 * that service's Step 0 IS `resolvePackageDependencies`. Calling it from here
 * would re-enter the resolver with a FRESH `path` (ancestor chain) and a fresh
 * `resolved` cache — defeating both the cycle guard and the diamond dedup that
 * make this walk terminate, and double-recording `installed[]`. Instead the
 * transitive compose reuses the base that step 3's EXISTING recursion already
 * ensured under the SHARED guard, and calls only the compose primitive. No new
 * recursion is introduced: the graph walk is still exactly step 3's.
 */

import {
  db,
  and,
  eq,
  isNull,
  getWorkspaceMembership,
  skills,
  drizzleSql,
  workspaces,
  workspaceMembers,
  type TemplateDependency,
  type PackageDependencyKind,
  type PackageDependencyRelation,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import { AsyncLocalStorage } from "node:async_hooks";
import { qualifiedPackageId } from "@synap-core/types/marketplace-source";
import { cpCatalogCache } from "@synap/database/schema";
import { resolveWorkspaceTemplate } from "./capabilities/resolve-workspace-template.js";
import { officialCatalogCondition } from "./capabilities/catalog-cache-query.js";
import type { PackageDefinitionOutput } from "@synap-core/workspace-templates";
import { applyLayerOne } from "./template-apply/layer-one.js";
import {
  composeOntoBaseWorkspace,
  type ComposeReport,
} from "./compose-overlay.js";
import { extensionOffInCause } from "./extension-off.js";
import { olderCatalogInCause } from "./template-apply/given-version.js";
import { layerTwoFailedSentence } from "./template-health.js";
import { isPackDefinition, primaryPackDomain } from "./pack-definition.js";
import {
  createCapabilityFromDefinition,
  loadCapabilityTemplate,
} from "./capabilities/create-from-definition.js";
import {
  SYNAP_CATALOG,
  findInstalledFor,
} from "./capabilities/container-address.js";
import { createHubProtocolCallerContext } from "../routers/hub-protocol/utils.js";
import { createLogger } from "@synap-core/core";

const logger = createLogger({ module: "package-dependency-resolver" });

/**
 * Outcome of seeding ONE dependency's post-workspace layers (capabilities +
 * playbooks) — surfaced up through `ResolvedPackageDependency.seedOutcome` so
 * a caller (CLI/browser) can see "3/4 capabilities seeded; X FAILED: <reason>"
 * instead of the failure being swallowed into a log line only an operator
 * with server access could see. Seeding itself stays NON-FATAL — the install
 * still succeeds — but the outcome is now VISIBLE, never silent.
 */
export interface DependencySeedOutcome {
  slug: string;
  /** No layer-2 kind declared for this template (`declaresLayerTwo`) — nothing to seed. */
  status: "no-layers" | "seeded" | "failed";
  /** Layer keys `applyPackagePostWorkspace` reported (e.g. ["capabilities","playbooks"]). */
  layers?: string[];
  /** Failure reason, set only when `status === "failed"`. */
  error?: string;
}

/**
 * Seed a materialized DEPENDENCY's post-workspace layers, and finish it.
 *
 * A dependency is materialized from a workspace-shaped definition (§4a/§4b),
 * which — by design — carries only the workspace shape (profiles/views/bento):
 * it DROPS the layer-2 kinds (capabilities, automations, playbooks, loops,
 * cells, action placements, rules, skills) that the PACKAGE-shaped definition
 * emits. So a `require: grants` dependency stood up its workspace but silently
 * never got its grant capabilities, on BOTH install doors.
 *
 * So a dependency gets exactly what a directly-installed package gets: its
 * OWN catalog package through `applyCatalogLayerTwo` (template-apply) — the
 * same normalization (statuses → active, never DRAFT), the same "does it
 * declare layer 2" rule, and the ONE finisher told the truth (a failure is
 * recorded on the space, never stamped). Non-fatal: the workspace already
 * exists, and the outcome is surfaced, never silent.
 */
async function seedDependencyLayers(
  workspaceId: string,
  slug: string,
  userId: string,
  agentUserId: string | undefined,
  pkg: PackageDefinitionOutput,
  finish: {
    built: boolean;
    pendingVersionStamp?: string;
    pendingPack?: { slug: string; version: string };
  }
): Promise<DependencySeedOutcome> {
  const { applyCatalogLayerTwo } = await import("./template-apply/index.js");
  const layer2 = await applyCatalogLayerTwo({
    workspaceId,
    userId,
    agentUserId,
    source: "dependency-resolver",
    catalogPackage: pkg as unknown as Record<string, unknown>,
    packageSlug: slug,
    version: finish.pendingVersionStamp ?? finish.pendingPack?.version,
    finish,
  });
  if (layer2.status === "applied") {
    logger.info(
      { slug, workspaceId, layers: Object.keys(layer2.post) },
      "dependency post-workspace layers seeded"
    );
    return { slug, status: "seeded", layers: Object.keys(layer2.post) };
  }
  if (layer2.status === "failed") {
    logger.warn(
      { err: layer2.error, slug, workspaceId },
      "dependency post-workspace layers failed (non-fatal — workspace already exists; recorded on it)"
    );
    // The raw cause is in the operator log above, never in the reply.
    return { slug, status: "failed", error: layerTwoFailedSentence(slug) };
  }
  return { slug, status: "no-layers" };
}

/**
 * A dependency on an extension that is switched OFF counts as present: it is
 * installed, a person switched it off, and installing something else never
 * switches it back on. So does one the catalog may be behind: it is left as it
 * is, and says why. Any other error is rethrown.
 */
function presentAsItIs(err: unknown): ResolveResult {
  const older = olderCatalogInCause(err);
  if (older)
    return {
      workspaceId: older.workspaceId,
      action: "found",
      message: `"${older.slug}" is already on this space and was left as it is. ${older.message}`,
    };
  const off = extensionOffInCause(err);
  if (!off) throw err;
  return {
    workspaceId: off.workspaceId,
    action: "found",
    message: `"${off.slug}" is already on this space but switched off: it was left off, not applied again.`,
  };
}

/** Editor+ roles that may host a compose overlay (write-gate floor). */
const WRITE_ROLES = new Set(["owner", "admin", "editor"]);

/**
 * What happened to a single dependency during resolution.
 *   - `found`          — a matching artifact already existed on the pod
 *                        (`message` says so when it is a switched-off extension).
 *   - `installed`      — a built-in `workspace` template was materialized now.
 *   - `composed`       — the dependency is itself an OVERLAY (its template
 *                        declares `compose`), so it was layered ADDITIVELY onto
 *                        its base instead of being materialized as its own
 *                        workspace. `workspaceId` is the BASE's id.
 *   - `required-absent`— required but not present, and not auto-installable (surfaced).
 *
 * (A `compose` base surfaces as `found`/`installed` — it's the base that is
 * found/installed; the OVERLAY is what composes onto it. The workspace-level
 * `status:"composed"` in the apply response captures the TOP-LEVEL package's
 * own overlay outcome; this `composed` action captures a DEPENDENCY's.)
 */
export type PackageDependencyAction =
  "found" | "installed" | "composed" | "required-absent";

export interface ResolvedPackageDependency {
  slug: string;
  kind: PackageDependencyKind;
  relation: PackageDependencyRelation;
  /** Resolved workspace id (present for `workspace`-kind deps that resolved). */
  workspaceId?: string;
  action: PackageDependencyAction;
  /** Human context — set for `required-absent` (why it couldn't be satisfied). */
  message?: string;
  /**
   * Post-workspace layer (capabilities/playbooks) seed result for this
   * dependency — set for `installed`/`composed` actions where seeding was
   * attempted. Surfaces a failure that used to be swallowed into a log line.
   */
  seedOutcome?: DependencySeedOutcome;
}

/** The minimal slice of a `PackageDefinition` this resolver reads. */
export interface PackageDependencyResolverDefinition {
  dependencies?: TemplateDependency[];
  workspaceSubtype?: string;
  _meta?: { slug?: string } | undefined;
}

export interface ResolvePackageDependenciesInput {
  definition: PackageDependencyResolverDefinition;
  userId: string;
  agentUserId?: string;
  /**
   * This package's OWN identity slug, used to seed the cycle guard so a direct
   * self-dependency throws. MUST be the package/template identity — NOT
   * `workspaceSubtype`: overlays deliberately set their subtype to their base's
   * slug, so seeding from subtype would self-collide with the (legitimate)
   * dependency on that base. Callers pass the package slug (Hub: `_meta.slug`;
   * tRPC: `input.packageSlug`).
   */
  selfSlug?: string;
  /**
   * The space the package installs into (null or omitted: the whole pod). A
   * `capability` dependency counts as present when it is installed for the
   * whole pod or in this space — the scope an add-on's base must cover
   * (`resolveAddOnBase`). Only capability presence reads it.
   */
  workspaceId?: string | null;
  /**
   * The added catalog source (its id) the package is installed from; omitted
   * for the official catalog. A bare dependency slug resolves from the
   * official catalog FIRST, then from this source — a source never shadows
   * an official slug. What comes from the source installs through
   * `applyMarketInstall` with this source, so it is stamped
   * `<sourceId>/<slug>` and keeps every trust check. A `require` found in
   * neither is FATAL for such a package (official packages keep the
   * non-fatal `required-absent`).
   */
  source?: string;
}

/** Outcome of resolving a single dependency (cached for diamond dedup). */
type ResolveResult = {
  workspaceId?: string;
  action: PackageDependencyAction;
  message?: string;
};

export interface ResolvePackageDependenciesResult {
  /**
   * If a `compose` dependency resolved to a base workspace, its id — the caller
   * layers the package additively onto it (instead of creating a new workspace).
   */
  composeTargetWorkspaceId?: string;
  /**
   * True iff a `compose` dependency was DECLARED. When true but
   * `composeTargetWorkspaceId` is unset, the base could not be resolved and the
   * caller must NOT fall back to creating a rogue overlay workspace — it should
   * surface the `required-absent` entry instead.
   */
  composeRequested: boolean;
  /** The resolved dependency graph, in declaration order — for the UX. */
  installed: ResolvedPackageDependency[];
}

/**
 * Find a workspace whose `settings.workspaceSubtype` matches `slug` that the
 * user may use as a dependency target. `requireWrite` picks the access floor:
 *   - `true` (compose): editor+ ONLY — the overlay WILL write onto this base,
 *     so a viewer-only membership must never be hijacked as a compose target.
 *   - `false` (require): ANY visible membership — presence is all that's needed
 *     (nothing is written), so an existing base is REUSED rather than a
 *     duplicate being installed for a user who can only view it.
 * An ARCHIVED space never matches: it holds no identity (0308), so a dependency
 * on it installs a live space beside it, as every other install lookup does.
 * Deterministic when several match: prefer a workspace the user owns, then the
 * most recently created. Ambiguity is logged.
 */
export async function findWorkspaceBySubtype(
  slug: string,
  userId: string,
  requireWrite: boolean
): Promise<{ id: string } | null> {
  const rows = await db
    .select({
      id: workspaces.id,
      ownerId: workspaces.ownerId,
      createdAt: workspaces.createdAt,
      role: workspaceMembers.role,
    })
    .from(workspaces)
    .innerJoin(
      workspaceMembers,
      eq(workspaceMembers.workspaceId, workspaces.id)
    )
    .where(
      and(
        eq(workspaceMembers.userId, userId),
        drizzleSql`${workspaces.settings}->>'workspaceSubtype' = ${slug}`,
        isNull(workspaces.archivedAt)
      )
    );

  // compose writes onto the base → editor+ floor; require only needs presence.
  const matches = requireWrite
    ? rows.filter((r) => WRITE_ROLES.has(r.role))
    : rows;
  if (matches.length === 0) return null;

  matches.sort((a, b) => {
    const aOwner = a.ownerId === userId ? 1 : 0;
    const bOwner = b.ownerId === userId ? 1 : 0;
    if (aOwner !== bOwner) return bOwner - aOwner;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });

  if (matches.length > 1) {
    logger.warn(
      {
        slug,
        userId,
        requireWrite,
        count: matches.length,
        chosen: matches[0].id,
        candidates: matches.map((w) => w.id),
      },
      "Multiple workspaces match dependency subtype — chose deterministically (owner, then most-recent)"
    );
  }

  return { id: matches[0].id };
}

/**
 * The space that already holds this workspace dependency, or null when it is
 * still to be installed. A `compose` dep needs editor+ on it (it is written to).
 */
export async function findDependencySpace(
  dep: { slug: string; relation?: string },
  userId: string
): Promise<{ id: string } | null> {
  const compose = dep.relation === "compose";
  const existing = await findWorkspaceBySubtype(dep.slug, userId, compose);
  // A `require`d OVERLAY (its template declares `compose`) is ensured by its
  // own package slug, never by subtype: the workspace carrying that subtype is
  // its BASE, which says nothing about whether the overlay is on it.
  const isOverlay =
    !!existing &&
    !compose &&
    ((await resolveWorkspaceTemplate(dep.slug))?.dependencies ?? []).some(
      (d) => (d.relation ?? "require") === "compose"
    );
  return isOverlay ? null : existing;
}

/**
 * The space where this template is there and FINISHED, by its identity (its own
 * template, or an extension), or null. What an install only needs it does not
 * touch: updating it is a person's act. `findDependencySpace` alone missed a
 * template whose space carries another domain name, and the install then
 * re-synced it from the catalog. The access floors are that lookup's.
 */
async function finishedDependencySpace(
  slug: string,
  relation: PackageDependencyRelation,
  userId: string
): Promise<{ id: string } | null> {
  const { spaceHoldingTemplate } =
    await import("./installed-template-space.js");
  const holder = await spaceHoldingTemplate(slug);
  if (!holder || holder.off || !holder.finished) return null;
  const member = await getWorkspaceMembership(db, holder.id, userId);
  if (!member || (relation === "compose" && !WRITE_ROLES.has(member.role)))
    return null;
  return { id: holder.id };
}

/**
 * Enforce the compose constraints on ONE template's `dependencies[]` and return
 * its single `compose` dep (or undefined). Applied at EVERY level of the graph —
 * the top-level package AND each dependency template — so an overlay's own
 * declaration is validated identically no matter how it is reached.
 *
 * `label` names the declaring template in the error (the package itself at the
 * top level, the dependency's slug when nested).
 */
function assertSingleComposeDep(
  deps: TemplateDependency[],
  label?: string
): TemplateDependency | undefined {
  const composeDeps = deps.filter(
    (d) => (d.relation ?? "require") === "compose"
  );
  const where = label ? ` (declared by "${label}")` : "";
  if (composeDeps.length > 1) {
    throw new Error(
      `A package may declare at most one 'compose' dependency${where}; found ${composeDeps.length}: ${composeDeps
        .map((d) => d.slug)
        .join(", ")}`
    );
  }
  const composeDep = composeDeps[0];
  if (composeDep && (composeDep.kind ?? "workspace") !== "workspace") {
    throw new Error(
      `compose dependency "${composeDep.slug}" must be kind:'workspace' (got '${composeDep.kind}')${where}`
    );
  }
  return composeDep;
}

// ── Dependencies from an added catalog source ───────────────────────────────

/** `pslug`s of the source packages being installed right now, outermost first
 *  — the ancestor chain across the nested `applyMarketInstall` calls (each
 *  starts a fresh resolver, so its own `path` cannot see them). */
const sourceInstallChain = new AsyncLocalStorage<ReadonlySet<string>>();

/** True inside a source dependency's nested install: the outermost install
 *  already checked the whole plan (`pack-install-plan.ts`). */
export const insideSourceInstall = (): boolean =>
  sourceInstallChain.getStore() !== undefined;

export type DepCatalogKind = "template" | "skill" | "cell" | "capability";

export const catalogKindOf = (
  kind: PackageDependencyKind
): DepCatalogKind | undefined =>
  kind === "workspace"
    ? "template"
    : kind === "skill" || kind === "cell" || kind === "capability"
      ? kind
      : undefined;

export async function catalogRowExists(
  where: ReturnType<typeof officialCatalogCondition>,
  kind: DepCatalogKind,
  slug: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: cpCatalogCache.id })
    .from(cpCatalogCache)
    .where(
      and(
        where,
        eq(cpCatalogCache.kind, kind),
        eq(cpCatalogCache.slug, slug),
        isNull(cpCatalogCache.retiredAt)
      )
    )
    .limit(1);
  return !!row;
}

export async function sourceListsDependency(
  kind: DepCatalogKind,
  slug: string,
  sourceId: string
): Promise<boolean> {
  const { resolveMarketSource } =
    await import("./capabilities/market-sources.js");
  const source = await resolveMarketSource(sourceId);
  if (source.official) return false;
  return catalogRowExists(
    eq(cpCatalogCache.source, source.cacheKey),
    kind,
    slug
  );
}

/**
 * Where a NON-workspace dependency installs from: the added source only when
 * the official catalog does not list the slug and the source does. Undefined
 * = the official door, exactly as before.
 */
export async function sourceForSibling(
  kind: DepCatalogKind,
  slug: string,
  sourceId: string | undefined
): Promise<string | undefined> {
  if (!sourceId) return undefined;
  if (await catalogRowExists(officialCatalogCondition(), kind, slug))
    return undefined;
  return (await sourceListsDependency(kind, slug, sourceId))
    ? sourceId
    : undefined;
}

/**
 * A package from an added source is refused BEFORE any write when a `require`
 * it declares is in neither catalog nor already on the pod: naming the slug,
 * so an operator sees what their source is missing. Top-level dependencies
 * only (a source-installed dependency template runs this same check on its own
 * `dependencies[]` when it installs).
 */
async function assertSourceRequiresResolvable(
  deps: TemplateDependency[],
  userId: string,
  sourceId: string
): Promise<void> {
  for (const dep of deps) {
    if ((dep.relation ?? "require") !== "require") continue;
    const kind: PackageDependencyKind = dep.kind ?? "workspace";
    const catalogKind = catalogKindOf(kind);
    if (!catalogKind) continue; // no applier on the pod: surfaced, never fatal
    let present = false;
    if (kind === "workspace") {
      present =
        !!(await findWorkspaceBySubtype(dep.slug, userId, false)) ||
        !!(await resolveWorkspaceTemplate(dep.slug));
    } else if (kind === "skill") {
      const qualified = qualifiedPackageId(sourceId, dep.slug);
      const [row] = await db
        .select({ id: skills.id })
        .from(skills)
        .where(
          and(
            isNull(skills.workspaceId),
            drizzleSql`${skills.slug} in (${dep.slug}, ${qualified})`
          )
        )
        .limit(1);
      present = !!row;
    } else if (kind === "capability") {
      present =
        !!(await findInstalledFor(db, {
          templateKey: dep.slug,
          workspaceId: null,
          source: sourceId,
        })) ||
        (await loadCapabilityTemplate(dep.slug).then(
          () => true,
          () => false
        ));
    } else {
      const { resolveInstalledFlag } =
        await import("./capabilities/marketplace-install.js");
      present = (await resolveInstalledFlag("cell", dep.slug)) === true;
    }
    if (present) continue;
    if (
      await catalogRowExists(officialCatalogCondition(), catalogKind, dep.slug)
    )
      continue;
    if (await sourceListsDependency(catalogKind, dep.slug, sourceId)) continue;
    throw new Error(
      `This package requires the ${kind} "${dep.slug}", which is in neither Synap's catalog nor the "${sourceId}" catalog, so nothing was installed.`
    );
  }
}

/**
 * A `require` that stayed absent is fatal for a package from an added source
 * (its operator declared it, and the source is the one place it could come
 * from). An official package keeps the non-fatal `required-absent`.
 */
function assertRequiredPresent(
  res: ResolveResult | undefined,
  dep: TemplateDependency,
  kind: PackageDependencyKind,
  sourceId: string | undefined
): void {
  if (!sourceId || res?.action !== "required-absent") return;
  if ((dep.relation ?? "require") !== "require") return;
  throw new Error(
    `This package requires the ${kind} "${dep.slug}", which could not be installed (${res.message ?? "absent"}).`
  );
}

/** Install a source-listed dependency template through the ONE install door,
 *  stamped `<sourceId>/<slug>`, under every trust check. */
async function installWorkspaceFromSource(
  slug: string,
  userId: string,
  sourceId: string,
  path: Set<string>
): Promise<ResolveResult> {
  const qualified = qualifiedPackageId(sourceId, slug);
  const ancestors = new Set<string>([
    ...(sourceInstallChain.getStore() ?? []),
    ...path,
  ]);
  if (ancestors.has(qualified)) {
    throw new Error(
      `Cyclic template dependency detected: "${qualified}" is its own ancestor (path: ${[
        ...ancestors,
        qualified,
      ].join(" → ")})`
    );
  }
  const { applyMarketInstall } =
    await import("./capabilities/marketplace-install.js");
  const r = (await sourceInstallChain.run(
    new Set([...ancestors, qualified]),
    () =>
      applyMarketInstall({
        kind: "template",
        slug,
        source: sourceId,
        userId,
        workspaceId: null,
      })
  )) as { workspaceId?: string; created?: boolean };
  return {
    workspaceId: r.workspaceId,
    action: r.created ? "installed" : "found",
    message: `"${slug}" installed from the "${sourceId}" catalog as ${qualified}.`,
  };
}

/**
 * `require` means PRESENT: a container already installed at this template's
 * address for the whole pod, or in the space being installed into, is `found`
 * and left alone. Re-applying it pod-wide would mint a second container beside
 * a space's own (an add-on in that space would then bind to the new,
 * unconnected one).
 */
const capabilityPresent = async (
  slug: string,
  workspaceId: string | null,
  sourceId: string | undefined
) =>
  (await findInstalledFor(db, {
    templateKey: slug,
    workspaceId: null,
    source: sourceId,
  })) ??
  (workspaceId
    ? await findInstalledFor(db, {
        templateKey: slug,
        workspaceId,
        source: sourceId,
      })
    : undefined);

/**
 * Ensure a `kind:'capability'` dependency is present on the pod for `userId`.
 *
 * A capability dependency is a SIBLING artifact (not a workspace overlay): a
 * suite/package that `require`s a capability wants that capability provisioned,
 * not merely flagged absent. We resolve the capability's template from the pod's
 * CP-synced catalog cache (`loadCapabilityTemplate`, the SAME loader the working
 * embedded-`integrations[]` path uses in `applyPackagePostWorkspace`) and install
 * it through the canonical GOVERNED applier `createCapabilityFromDefinition` — no
 * capability installer is reinvented here.
 *
 * Scope: pod-wide by construction. `createCapabilityFromDefinition` self-scopes
 * (a pod-scoped capability's vault/tools/skills get `workspace_id = null`), and a
 * bare dependency has no host workspace to attach to, so the caller context is
 * built with `workspaceId = null`. The applier is idempotent by key, so a
 * capability two suite members both require installs exactly once (diamond-dedup
 * via the shared `resolved` map records it once; even without dedup the applier
 * is a safe add-only no-op on re-apply).
 *
 * NON-FATAL: a template missing from cache, or any applier failure, degrades to
 * `required-absent` for THIS dep with a clear message — it never throws, so one
 * unsynced/broken capability can't abort the whole suite install. A governed
 * defer (`proposed`) is normal and still counts as installed.
 */
async function ensureCapabilityDependencyPresent(
  slug: string,
  userId: string,
  resolved: Map<string, ResolveResult>,
  installed: ResolvedPackageDependency[],
  agentUserId: string | undefined,
  workspaceId: string | null,
  /** The catalog of the package that requires it. */
  sourceId: string | undefined
): Promise<ResolveResult> {
  // Namespaced cache key so a capability slug never collides with a workspace
  // subtype slug in the SHARED `resolved` map (diamond dedup across members).
  const cacheKey = `capability:${slug}`;
  const cached = resolved.get(cacheKey);
  if (cached) return cached;

  const record = (res: ResolveResult): ResolveResult => {
    resolved.set(cacheKey, res);
    installed.push({
      slug,
      kind: "capability",
      relation: "require",
      action: res.action,
      message: res.message,
    });
    return res;
  };

  const present = await capabilityPresent(slug, workspaceId, sourceId);
  if (present) {
    return record({
      action: "found",
      message: `Capability "${slug}" is already installed.`,
    });
  }

  // Resolve the capability template from the CP-synced catalog cache. Missing
  // from cache THROWS in `loadCapabilityTemplate` — catch it and degrade so the
  // suite install proceeds.
  let definition;
  try {
    definition = await loadCapabilityTemplate(slug);
  } catch (err) {
    return record({
      action: "required-absent",
      message: `Capability template "${slug}" could not be resolved from the Control Plane catalog cache — install it once the CP is reachable + seeded. ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
  }

  // Install through the canonical GOVERNED applier. `workspaceId = null` → the
  // applier self-scopes; `agentUserId` (when set) routes writes through the
  // governance membrane (propose instead of auto-apply), same as every other
  // dependency door. A failure here is non-fatal — surface, never throw.
  try {
    const ctx = await createHubProtocolCallerContext(
      userId,
      [],
      null,
      undefined,
      undefined,
      agentUserId
    );
    const r = await createCapabilityFromDefinition(
      definition as Parameters<typeof createCapabilityFromDefinition>[0],
      {},
      ctx,
      { catalogSource: SYNAP_CATALOG }
    );
    return record({
      action: "installed",
      message: `Capability "${slug}" installed (key: ${r.capabilityKey}).`,
    });
  } catch (err) {
    return record({
      action: "required-absent",
      message: `Capability "${slug}" could not be installed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
  }
}

/**
 * Ensure a `kind:'cell'` dependency is present on the pod for `userId`.
 *
 * A cell dependency is a SIBLING artifact (a ViewFrame renderer), not a
 * workspace overlay: a compound template that ships a custom cell wants that
 * cell's renderer registered pod-wide so any workspace it stands up can use it.
 * We route through `applyMarketInstall({kind:'cell'})` — the SAME "one door per
 * kind" installer the `market.install` verb and the `capability.install`
 * approve-executor use — which resolves the cell's renderer source from the
 * `cp_catalog_cache` row (cache-first, synced by `cp-catalog-sync`) and upserts
 * it via `defineCell` (the ONE cell-write door, shared with `synap_create_cell`
 * / `POST /cells/define`). No cell installer is reinvented here.
 *
 * Scope: pod-wide by construction (`workspaceId: null` → `defineCell` writes a
 * pod-global widget_definition visible in every workspace), matching the
 * capability-dependency default. A bare cell dependency has no host workspace,
 * and a pod-global renderer is exactly what a reusable dependency wants.
 *
 * GOVERNANCE: unlike a capability/skill, a cell carries NO executable code path
 * on the pod — it is an inert renderer definition (widget_definitions upsert),
 * and `defineCell` is a direct write on EVERY door (MCP, Hub, marketplace), never
 * `checkPermissionOrPropose`-gated. So installing a cell dependency directly is
 * consistent with how cells are installed everywhere; there is no proposal
 * membrane to thread `agentUserId` through (hence `applyMarketInstall` takes
 * none). The compound install itself is the governance unit.
 *
 * NON-FATAL: a cache-miss (cell not yet synced / retired) or any applier failure
 * degrades to `required-absent` for THIS dep with a clear message — it never
 * throws, so one unsynced cell can't abort the whole compound install.
 */
async function ensureCellDependencyPresent(
  slug: string,
  userId: string,
  resolved: Map<string, ResolveResult>,
  installed: ResolvedPackageDependency[],
  sourceId?: string
): Promise<ResolveResult> {
  // Namespaced cache key so a cell slug never collides with a workspace subtype
  // or capability slug in the SHARED `resolved` map (diamond dedup across members).
  const cacheKey = `cell:${slug}`;
  const cached = resolved.get(cacheKey);
  if (cached) return cached;

  const record = (res: ResolveResult): ResolveResult => {
    resolved.set(cacheKey, res);
    installed.push({
      slug,
      kind: "cell",
      relation: "require",
      action: res.action,
      message: res.message,
    });
    return res;
  };

  try {
    const { applyMarketInstall } =
      await import("./capabilities/marketplace-install.js");
    const r = await applyMarketInstall({
      kind: "cell",
      slug,
      // The official catalog first; the package's own source only when the
      // official one does not list the slug.
      source: await sourceForSibling("cell", slug, sourceId),
      userId,
      // Pod-wide renderer — no host workspace for a bare dependency.
      workspaceId: null,
    });
    return record({
      action: "installed",
      message: `Cell "${slug}" installed (typeKey: ${
        (r as { typeKey?: string }).typeKey ?? slug
      }, ${(r as { changeType?: string }).changeType ?? "upserted"}).`,
    });
  } catch (err) {
    return record({
      action: "required-absent",
      message: `Cell "${slug}" could not be installed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
  }
}

/**
 * Ensure a `kind:'skill'` dependency is PRESENT on the pod for `userId`.
 *
 * A skill package installs through the SAME governed door every other skill
 * install uses — `applyMarketInstall({kind:'skill'})` → `skillsRouter.create` —
 * so the proposal membrane (`runMarketInstall`'s agent gate), the born-approved
 * rule and the `slug` rules stay the applier's, never re-implemented here.
 *
 * ALREADY-PRESENT IS CHECKED FIRST, and that is load-bearing: `skills.slug`
 * carries a UNIQUE index and `create` always INSERTS, so a second install of the
 * same package would throw on the index and be reported `required-absent` — a
 * dependency that IS present reading as missing. The check keys on the declared
 * `slug`, pod-wide (`workspaceId IS NULL`), which is exactly the key a space's
 * linker resolves against (`services/skills/template-skills.ts`).
 *
 * NON-FATAL: a cache-miss (skill not yet synced / retired) or any applier
 * failure degrades to `required-absent` for THIS dep with a clear message — one
 * unsynced skill never aborts the whole compound install.
 */
async function ensureSkillDependencyPresent(
  slug: string,
  userId: string,
  resolved: Map<string, ResolveResult>,
  installed: ResolvedPackageDependency[],
  sourceId?: string
): Promise<ResolveResult> {
  // Namespaced cache key — a skill slug never collides with a workspace subtype,
  // a capability slug or a cell slug in the SHARED map (diamond dedup).
  const cacheKey = `skill:${slug}`;
  const cached = resolved.get(cacheKey);
  if (cached) return cached;

  const record = (res: ResolveResult): ResolveResult => {
    resolved.set(cacheKey, res);
    installed.push({
      slug,
      kind: "skill",
      relation: "require",
      action: res.action,
      message: res.message,
    });
    return res;
  };

  try {
    // Official catalog first; the package's own source only when the official
    // one does not list the slug. A source's skill is stamped
    // `<sourceId>/<slug>`, which is the slug to look for then.
    const fromSource = await sourceForSibling("skill", slug, sourceId);
    const [existing] = await db
      .select({ id: skills.id })
      .from(skills)
      .where(
        and(
          isNull(skills.workspaceId),
          eq(
            skills.slug,
            fromSource ? qualifiedPackageId(fromSource, slug) : slug
          )
        )
      )
      .limit(1);
    if (existing) {
      return record({
        action: "found",
        message: `Skill "${slug}" is already on the pod — not reinstalled.`,
      });
    }

    const { applyMarketInstall } =
      await import("./capabilities/marketplace-install.js");
    await applyMarketInstall({
      kind: "skill",
      slug,
      source: fromSource,
      userId,
      // Pod-wide: a bare dependency has no host workspace.
      workspaceId: null,
    });
    return record({
      action: "installed",
      message: `Skill "${slug}" installed pod-wide from the catalog.`,
    });
  } catch (err) {
    return record({
      action: "required-absent",
      message: `Skill "${slug}" could not be installed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
  }
}

/**
 * Kinds that have NO standalone by-slug applier on the pod yet — accepted on
 * the wire (so a compound template carrying them never 400s at the door) but
 * surfaced as `required-absent`, non-fatal, until the pod grows a per-kind
 * catalog sync + applier. Kept in sync with `PackageDependencyKind`: the ONLY
 * installable non-workspace/non-capability kind today is `cell`. */
function recordUnsupportedSiblingDependency(
  kind: PackageDependencyKind,
  slug: string,
  installed: ResolvedPackageDependency[]
): void {
  installed.push({
    slug,
    kind,
    relation: "require",
    action: "required-absent",
    message: `${kind} dependency "${slug}" is not auto-installable on this pod yet — it has no standalone catalog sync + applier. Ensure it is installed on the pod (or install it as part of a workspace template).`,
  });
}

/**
 * Ensure a `kind:'workspace'` dependency is present on the pod for `userId`.
 * Recurses into the template's OWN dependencies first (topological, deps-first)
 * under a slug-keyed ancestor-path cycle guard, then either COMPOSES it onto its
 * base (when the template is itself an overlay) or installs it from its built-in
 * template.
 */
async function ensureWorkspaceDependencyPresent(
  dep: { slug: string; relation: PackageDependencyRelation },
  userId: string,
  path: Set<string>,
  resolved: Map<string, ResolveResult>,
  installed: ResolvedPackageDependency[],
  agentUserId: string | undefined,
  sourceId?: string
): Promise<ResolveResult> {
  const { slug } = dep;

  // Cycle: this slug is already on the current DFS ANCESTOR path (not merely
  // "seen before") — that is a true cycle. A legitimate diamond (two independent
  // edges into the same node) is NOT on the ancestor path, so it doesn't throw.
  if (path.has(slug)) {
    throw new Error(
      `Cyclic template dependency detected: "${slug}" is its own ancestor (path: ${[
        ...path,
        slug,
      ].join(" → ")})`
    );
  }
  // Diamond dedup: already resolved on another branch — reuse, never re-run/re-throw.
  const cached = resolved.get(slug);
  if (cached) return cached;

  // Record a fresh resolution once (both the cache and the UX `installed[]`).
  const record = (
    res: ResolveResult,
    seedOutcome?: DependencySeedOutcome
  ): ResolveResult => {
    resolved.set(slug, res);
    installed.push({
      slug,
      kind: "workspace",
      relation: dep.relation,
      workspaceId: res.workspaceId,
      action: res.action,
      message: res.message,
      seedOutcome,
    });
    return res;
  };

  // 1. Already present → reuse. A `compose` dep needs editor+ on the base (it
  //    writes onto it); a `require` dep only needs the base to exist + be
  //    visible (nothing is written), so it reuses rather than installing a dup.
  //    A template of an ADDED source (the official catalog has no such slug)
  //    installs through the ONE install door, from that source: stamped
  //    `<sourceId>/<slug>`, trust-checked, idempotent by that stamp — never
  //    matched by subtype (an overlay's subtype is its BASE's).
  if (
    sourceId &&
    !(await resolveWorkspaceTemplate(slug)) &&
    (await sourceListsDependency("template", slug, sourceId))
  ) {
    const there = await finishedDependencySpace(
      qualifiedPackageId(sourceId, slug),
      dep.relation,
      userId
    );
    if (there) return record({ workspaceId: there.id, action: "found" });
    return record(
      await installWorkspaceFromSource(slug, userId, sourceId, path).catch(
        presentAsItIs
      )
    );
  }

  const existing =
    (await findDependencySpace(dep, userId)) ??
    (await finishedDependencySpace(slug, dep.relation, userId));
  if (existing) return record({ workspaceId: existing.id, action: "found" });

  // 2. Resolve the template — CACHE-FIRST (the freshest CP catalog entry a
  //    synced pod knows about), frozen-bundle fallback on any cache miss.
  //    Absent from BOTH → surface (V1: built-in/cached bases only).
  const resolvedTemplate = await resolveWorkspaceTemplate(slug);
  if (!resolvedTemplate) {
    return record({
      action: "required-absent",
      message: `No built-in workspace template "${slug}" — it must be installed on the pod first (V1 resolves built-in bases only).`,
    });
  }

  // 3. Ensure this template's OWN dependencies first (deps-first). Add this
  //    slug to the ancestor path while recursing, then remove it on exit so a
  //    SIBLING re-encountering it (a diamond) is dedup'd, not thrown.
  //    A nested `compose` dep is ensured with the SAME editor+ write floor as a
  //    top-level one (`relation` is forwarded), and its resolved base id is
  //    captured below — that is what makes compose TRANSITIVE in step 4.
  const baseDeps = resolvedTemplate.dependencies;
  const ownComposeDep = assertSingleComposeDep(baseDeps, slug);
  let ownComposeBase: ResolveResult | undefined;
  // Every nested workspace dep's resolution, in declared order — a PACK layers
  // onto the first `require`d one that resolved (D8, see pack-definition.ts).
  const nestedResults: Array<{ slug: string; workspaceId?: string }> = [];

  path.add(slug);
  try {
    for (const nested of baseDeps) {
      // `baseDeps` is typed by the frozen `@synap-core/workspace-templates`
      // union (no `cell` yet), but a cache-resolved template body is JSON off
      // the wire and CAN carry any kind the CP emits — cast to the pod's own
      // (widened) `PackageDependencyKind` so the `cell` branch is reachable.
      const nestedKind = (nested.kind ?? "workspace") as PackageDependencyKind;
      // A capability a base template itself requires installs too (recursive):
      // resolve + install it through the same canonical door, idempotent + non-fatal.
      if (nestedKind === "capability") {
        await ensureCapabilityDependencyPresent(
          nested.slug,
          userId,
          resolved,
          installed,
          agentUserId,
          null,
          // A Synap template requires from Synap's catalog only.
          undefined
        );
        continue;
      }
      // A cell a base template requires installs through the marketplace door.
      if (nestedKind === "cell") {
        await ensureCellDependencyPresent(
          nested.slug,
          userId,
          resolved,
          installed
        );
        continue;
      }
      if (nestedKind !== "workspace") {
        // Other sibling kinds (automation + the not-yet-installable ones) are
        // surfaced non-fatally rather than SILENTLY dropped as before — a base
        // template's declared dependency the pod can't yet stand up must be
        // visible in the resolved graph, not invisible.
        recordUnsupportedSiblingDependency(nestedKind, nested.slug, installed);
        continue;
      }
      const nestedRes = await ensureWorkspaceDependencyPresent(
        { slug: nested.slug, relation: nested.relation ?? "require" },
        userId,
        path,
        resolved,
        installed,
        agentUserId
      );
      nestedResults.push({
        slug: nested.slug,
        workspaceId: nestedRes.workspaceId,
      });
      if (ownComposeDep && nested.slug === ownComposeDep.slug) {
        ownComposeBase = nestedRes;
      }
    }
  } finally {
    path.delete(slug);
  }

  // The templates package's WorkspaceDefinitionInput is structurally the
  // create/reconcile input; cast across the two package boundaries as the boot
  // reconcile hook does.
  const definition =
    resolvedTemplate.workspaceDefinition as unknown as WorkspaceDefinitionInput;

  // 4a. TRANSITIVE COMPOSE — this template is an OVERLAY (it declares its own
  //     `compose`), so it must be layered onto its base, NEVER materialized as
  //     a standalone workspace (that is the rogue-workspace bug). The base was
  //     just ensured by step 3 under the shared cycle guard; reuse its id.
  if (ownComposeDep) {
    if (!ownComposeBase?.workspaceId) {
      // Base unresolvable → surface, never fatal, and never fall back to
      // creating the overlay standalone (it would collide on subtype).
      return record({
        action: "required-absent",
        message: `Overlay "${slug}" composes onto "${ownComposeDep.slug}", which could not be resolved — install "${ownComposeDep.slug}" first.`,
      });
    }
    // The ONE compose door — same primitive `materializeWorkspaceCore` drives.
    let composed: ComposeReport;
    try {
      composed = await composeOntoBaseWorkspace({
        composeTargetWorkspaceId: ownComposeBase.workspaceId,
        userId,
        definition,
        // Record the transitive overlay (e.g. grants on Operations) in the base's
        // `installedPacks`, so boot re-syncs its layers + playbooks.
        overlay: { slug, version: resolvedTemplate.version },
        fromCatalog: true,
      });
    } catch (err) {
      return record(presentAsItIs(err));
    }
    // The overlay's own capabilities/automations/playbooks/loops attach to the
    // base workspace it composed onto (e.g. grants' 4 grant capabilities land on
    // Operations). composeOntoBaseWorkspace reconciles only the workspace shape,
    // so seed the post-workspace layers here — the same door a top-level apply runs.
    const seedOutcome = await seedDependencyLayers(
      ownComposeBase.workspaceId,
      slug,
      userId,
      agentUserId,
      resolvedTemplate.packageDefinition,
      { built: false, pendingPack: composed.pendingPack }
    );
    return record(
      {
        workspaceId: ownComposeBase.workspaceId,
        action: "composed",
        message: `Overlay "${slug}" composed onto "${ownComposeDep.slug}".`,
      },
      seedOutcome
    );
  }

  // 4b. PACK (D8) — a pack never becomes a workspace of its own. Its domains
  //     were just ensured by step 3; layer the pack onto its PRIMARY domain
  //     (first `require`d workspace) through the ONE compose door, recorded in
  //     that workspace's `installedPacks`, and seed its playbooks/rules there.
  //     A legacy suite workspace already on the pod was reused by step 1.
  if (isPackDefinition(resolvedTemplate.packageDefinition)) {
    const primary = primaryPackDomain(baseDeps, nestedResults);
    if (!primary) {
      return record({
        action: "required-absent",
        message: `Pack "${slug}" could not resolve any of the workspace templates it requires — install one of them first.`,
      });
    }
    let composed: ComposeReport;
    try {
      composed = await composeOntoBaseWorkspace({
        composeTargetWorkspaceId: primary.workspaceId,
        userId,
        definition,
        overlay: { slug, version: resolvedTemplate.version },
        fromCatalog: true,
      });
    } catch (err) {
      return record(presentAsItIs(err));
    }
    const seedOutcome = await seedDependencyLayers(
      primary.workspaceId,
      slug,
      userId,
      agentUserId,
      resolvedTemplate.packageDefinition,
      { built: false, pendingPack: composed.pendingPack }
    );
    return record(
      {
        workspaceId: primary.workspaceId,
        action: "composed",
        message: `Pack "${slug}" layered onto its primary domain "${primary.slug}".`,
      },
      seedOutcome
    );
  }

  // 4c. Install via the canonical idempotent create path.
  //     `proposalId` is the BARE TEMPLATE SLUG — the same key the Hub door
  //     (`POST /api/hub/packages/apply`, i.e. `synap launch`) writes as
  //     `body._meta.slug`. The two doors MUST agree: this resolver used to
  //     hand-roll `${slug}-v1`, so a template installed by `synap launch`
  //     (key "builder-workspace") was invisible to a later `require` from this
  //     resolver (key "builder-workspace-v1") → a DUPLICATE workspace. The
  //     template registry is keyed by `meta.slug`, so `slug` here IS the same
  //     identity `_meta.slug` carries. NOT the template's YAML
  //     `workspace.proposalId`: that field is inert on the create path
  //     (`createWorkspaceFromDefinition` never reads it) and is NOT unique —
  //     `internal-runbook.yaml` declares `operations-v1`, which `operations`
  //     itself derives, so keying on it would make installing internal-runbook
  //     idempotently return the OPERATIONS workspace.
  let ws: Awaited<ReturnType<typeof applyLayerOne>>;
  try {
    ws = await applyLayerOne({
      definition,
      userId,
      proposalId: slug,
      packageSlug: slug,
      // The catalog body is what layer one builds: its version names it.
      packageVersion: resolvedTemplate.version,
      fromCatalog: true,
      templateId: slug,
      createdBy: "provisioning",
    });
  } catch (err) {
    return record(presentAsItIs(err));
  }
  // Layer 2, whenever layer one DID something: a new space (the workspace-
  // shaped definition drops the capabilities/automations/playbooks/loops
  // layers, so seed them via the shared door), or an existing one it
  // re-synced (stale, unfinished, or failed in layer 2 — defect G: that
  // re-hit used to run layer 1 only, with no record and no stamp). Seeded from
  // the SAME source layer 1 ran against (the catalog's fresh copy on a
  // re-sync). An `unchanged` re-hit is current — nothing to re-write.
  // …and the ONE finisher (inside `seedDependencyLayers`): the version layer
  // one handed back is stamped (and a new space marked "active") only when
  // its seeded layer 2 landed; a layer 2 that threw is recorded on the space.
  // An `unchanged` re-hit (`found`) has nothing to finish.
  const seedOutcome =
    ws.created || ws.outcome === "reconciled"
      ? await seedDependencyLayers(
          ws.workspaceId,
          slug,
          userId,
          agentUserId,
          (ws.packageDefinition as PackageDefinitionOutput | undefined) ??
            resolvedTemplate.packageDefinition,
          {
            built: ws.outcome === "created",
            pendingVersionStamp: ws.pendingVersionStamp,
          }
        )
      : undefined;
  return record(
    {
      workspaceId: ws.workspaceId,
      action: ws.created ? "installed" : "found",
    },
    seedOutcome
  );
}

/**
 * A CAPABILITY package's dependencies (the capability apply step,
 * `applyCapabilityDefinition`): the same capability branch the template graph
 * runs (`ensureCapabilityDependencyPresent`: present pod-wide or in
 * `workspaceId` is `found`, else installed through the governed applier,
 * non-fatal). A capability installs only the capabilities it requires: any
 * other kind is only CHECKED present (a skill or a cell pod-wide, a space the
 * person can see), never installed from here, so a tool install never stands
 * up a space, a cell or a skill (and never reaches what a template apply
 * writes, such as members). One that is not present, or a kind that cannot
 * be checked, is `required-absent`; the caller refuses the install on it.
 */
export async function resolveCapabilityDependencies(input: {
  dependencies: TemplateDependency[];
  userId: string;
  agentUserId?: string;
  workspaceId?: string | null;
  /** The added source the capability comes from; none = Synap's catalog. */
  source?: string;
}): Promise<ResolvedPackageDependency[]> {
  const installed: ResolvedPackageDependency[] = [];
  const resolved = new Map<string, ResolveResult>();
  for (const dep of input.dependencies) {
    const kind: PackageDependencyKind = dep.kind ?? "workspace";
    if (kind === "capability") {
      await ensureCapabilityDependencyPresent(
        dep.slug,
        input.userId,
        resolved,
        installed,
        input.agentUserId,
        input.workspaceId ?? null,
        input.source
      );
      continue;
    }
    const present = await siblingPresent(kind, dep.slug, input.userId);
    installed.push({
      slug: dep.slug,
      kind,
      relation: dep.relation ?? "require",
      action: present ? "found" : "required-absent",
      message: present
        ? `The ${kind} "${dep.slug}" is already installed.`
        : present === false
          ? `The ${kind} "${dep.slug}" is not installed, and a tool install does not install it.`
          : `A tool cannot require a ${kind}: "${dep.slug}" cannot be checked.`,
    });
  }
  return installed;
}

/**
 * Is a non-capability dependency present? A READ only: a skill by its slug
 * pod-wide (the key `ensureSkillDependencyPresent` checks), a cell by its
 * installed type key (`resolveInstalledFlag`), a space by its subtype among
 * the spaces the person can see (`findWorkspaceBySubtype`, the `require`
 * floor). `undefined` for a kind with no presence check.
 */
async function siblingPresent(
  kind: PackageDependencyKind,
  slug: string,
  userId: string
): Promise<boolean | undefined> {
  if (kind === "skill") {
    const [row] = await db
      .select({ id: skills.id })
      .from(skills)
      .where(and(isNull(skills.workspaceId), eq(skills.slug, slug)))
      .limit(1);
    return !!row;
  }
  if (kind === "cell") {
    const { resolveInstalledFlag } =
      await import("./capabilities/marketplace-install.js");
    return (await resolveInstalledFlag("cell", slug)) ?? false;
  }
  if (kind === "workspace") {
    return !!(await findWorkspaceBySubtype(slug, userId, false));
  }
  return undefined;
}

/**
 * A `capability` dependency of a package from an added source, when the
 * official catalog does not list it and the source does: installed through
 * the ONE install door, from that source (stamped, trust-checked). Kept out
 * of `ensureCapabilityDependencyPresent`, which a tool package's own apply
 * shares — a tool install never reaches the template installer. Returns
 * undefined when the dependency is not the source's (the official door runs).
 * NON-FATAL here, like the official door; the caller refuses a `require`
 * left absent.
 */
async function ensureCapabilityFromSource(
  slug: string,
  userId: string,
  resolved: Map<string, ResolveResult>,
  installed: ResolvedPackageDependency[],
  workspaceId: string | null,
  sourceId: string
): Promise<ResolveResult | undefined> {
  const cacheKey = `capability:${slug}`;
  const cached = resolved.get(cacheKey);
  if (cached) return cached;
  const fromSource = await sourceForSibling("capability", slug, sourceId);
  if (!fromSource) return undefined;
  const record = (res: ResolveResult): ResolveResult => {
    resolved.set(cacheKey, res);
    installed.push({
      slug,
      kind: "capability",
      relation: "require",
      action: res.action,
      message: res.message,
    });
    return res;
  };
  if (await capabilityPresent(slug, workspaceId, fromSource)) {
    return record({
      action: "found",
      message: `Capability "${slug}" is already installed.`,
    });
  }
  try {
    const { applyMarketInstall } =
      await import("./capabilities/marketplace-install.js");
    await applyMarketInstall({
      kind: "capability",
      slug,
      source: fromSource,
      userId,
      workspaceId,
    });
    return record({
      action: "installed",
      message: `Capability "${slug}" installed from the "${fromSource}" catalog.`,
    });
  } catch (err) {
    return record({
      action: "required-absent",
      message: `Capability "${slug}" could not be installed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
  }
}

/**
 * Resolve a package's declared `dependencies[]` into the pod's template graph.
 * See the module header for full semantics.
 */
export async function resolvePackageDependencies(
  input: ResolvePackageDependenciesInput
): Promise<ResolvePackageDependenciesResult> {
  const { definition, userId } = input;
  const deps = definition.dependencies ?? [];
  const installed: ResolvedPackageDependency[] = [];

  if (deps.length === 0) {
    return { composeRequested: false, installed };
  }

  // Cycle guard: `path` is the current DFS ancestor chain, seeded with THIS
  // package's OWN identity slug so a direct self-dependency throws. NEVER seed
  // from `workspaceSubtype` — overlays set subtype = their base's slug, which
  // would self-collide with the (legitimate) dependency on that base.
  const selfSlug = input.selfSlug ?? definition._meta?.slug;
  const path = new Set<string>();
  if (selfSlug) path.add(selfSlug);
  const resolved = new Map<string, ResolveResult>();
  const sourceId = input.source;

  // ── Compose-cardinality + kind constraints (same rule at every level) ────
  const composeDep = assertSingleComposeDep(deps);

  // A package from an added source: every `require` must be resolvable BEFORE
  // the first dependency is installed, so a refusal leaves nothing written.
  if (sourceId) await assertSourceRequiresResolvable(deps, userId, sourceId);

  const composeRequested = !!composeDep;
  let composeTargetWorkspaceId: string | undefined;

  for (const dep of deps) {
    const kind: PackageDependencyKind = dep.kind ?? "workspace";
    const relation: PackageDependencyRelation = dep.relation ?? "require";

    if (kind === "capability") {
      // Capability deps are require-only siblings — resolve + install through
      // the canonical governed applier (idempotent by key, non-fatal on miss).
      if (
        !sourceId ||
        !(await ensureCapabilityFromSource(
          dep.slug,
          userId,
          resolved,
          installed,
          input.workspaceId ?? null,
          sourceId
        ))
      ) {
        await ensureCapabilityDependencyPresent(
          dep.slug,
          userId,
          resolved,
          installed,
          input.agentUserId,
          input.workspaceId ?? null,
          sourceId
        );
      }
      assertRequiredPresent(
        resolved.get(`capability:${dep.slug}`),
        dep,
        kind,
        sourceId
      );
      continue;
    }

    if (kind === "cell") {
      // Cell deps are require-only siblings — resolve the renderer source from
      // the CP catalog cache + upsert via `defineCell`, through the shared
      // marketplace door (idempotent, pod-wide, non-fatal on miss).
      await ensureCellDependencyPresent(
        dep.slug,
        userId,
        resolved,
        installed,
        sourceId
      );
      assertRequiredPresent(
        resolved.get(`cell:${dep.slug}`),
        dep,
        kind,
        sourceId
      );
      continue;
    }

    if (kind === "skill") {
      // Skill deps are require-only siblings. Unlike a capability (credentialed
      // tools) or a cell (an inert renderer), a skill is INSTRUCTIONS a space
      // then links by slug — so installing it here is what makes the space's
      // declared `skills:` resolve as `linked` rather than `unresolved`. The
      // install runs BEFORE the linker by construction: this resolver is Step 0
      // of `materializeWorkspaceCore`, and the linker runs later, inside
      // `applyPackagePostWorkspace`.
      await ensureSkillDependencyPresent(
        dep.slug,
        userId,
        resolved,
        installed,
        sourceId
      );
      assertRequiredPresent(
        resolved.get(`skill:${dep.slug}`),
        dep,
        kind,
        sourceId
      );
      continue;
    }

    if (kind !== "workspace") {
      // Every OTHER sibling kind has no standalone by-slug applier on the pod
      // yet — `automation` is a workspace-scoped WHEN→THEN flow with no host for a
      // bare dependency, and `view`/`workflow` are not synced into the pod's
      // catalog with a standalone installer. Surface, never fatal (the same
      // non-fatal degrade a missing capability/cell gets), so a compound install
      // proceeds and the unmet dependency is VISIBLE in the resolved graph.
      recordUnsupportedSiblingDependency(kind, dep.slug, installed);
      continue;
    }

    // ensureWorkspaceDependencyPresent handles cycle detection (ancestor path),
    // diamond dedup, and recording into `installed[]` exactly once.
    const res = await ensureWorkspaceDependencyPresent(
      { slug: dep.slug, relation },
      userId,
      path,
      resolved,
      installed,
      input.agentUserId,
      sourceId
    );
    assertRequiredPresent(res, dep, kind, sourceId);

    if (relation === "compose" && res.workspaceId) {
      composeTargetWorkspaceId = res.workspaceId;
    }
  }

  return { composeTargetWorkspaceId, composeRequested, installed };
}
