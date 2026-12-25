/**
 * Workspace Materialization Service
 * =================================
 *
 * The ONE shared core behind the two workspace-provisioning doors:
 *   1. Hub REST  `POST /api/hub/packages/apply`   (`hub-protocol/rest/packages.ts`)
 *   2. tRPC      `workspaces.createFromDefinition` (`routers/workspaces.ts`)
 *
 * Both doors used to carry a byte-for-byte copy of the SAME two steps:
 *   - "Step 0": resolve the package's template-composition `dependencies[]`
 *     (`resolvePackageDependencies`), and
 *   - the COMPOSE branch: when a `compose` dependency resolved to a base
 *     workspace, layer this package ADDITIVELY onto it via
 *     `reconcileWorkspaceFromDefinition({ mergeCapabilities: true })` (never a
 *     second workspace, never a destructive overwrite).
 *
 * This service is that single source. It is purely the resolve + compose (+
 * idempotent-create) mechanics — it does NOT own the doors' divergent tails:
 *   - error → HTTP/tRPC-code mapping (each door maps the typed errors below to
 *     ITS own status code + body),
 *   - the `auditLog` calls (they differ: Hub stamps `subjectType:"workspace"`,
 *     tRPC stamps `subjectType:"workspaces"`), and
 *   - phase-2 (capabilities/automations/playbooks/loops, seed-docs, progress
 *     events, agent-enroll, project-link) which stays verbatim in each door.
 *
 * `deferCreate`: the one template apply (`applyTemplate`, its only caller)
 * passes it and runs layer one itself (`applyLayerOne`). The non-deferred
 * create below has no caller left (W4); it is kept for the tests that drive
 * this service directly until W6 removes it.
 */

import type { WorkspaceDefinitionInput } from "@synap/database";
import {
  applyLayerOne,
  type LayerOneResult,
} from "./template-apply/layer-one.js";
import {
  resolvePackageDependencies,
  type PackageDependencyResolverDefinition,
  type ResolvedPackageDependency,
} from "./package-dependency-resolver.js";
import {
  composeOntoBaseWorkspace,
  type ComposeReport,
} from "./compose-overlay.js";
import type { FromCatalog } from "./template-apply/chosen-version.js";
import type { SentBody } from "./template-apply/given-version.js";
import {
  isWorkspaceCompose,
  resolveLanding,
  type Landing,
} from "./landing-space.js";
import type { DeclaredDependency } from "./pack-definition.js";

/**
 * The compose mechanics now live in `compose-overlay.ts` — the ONE door shared
 * with the resolver's TRANSITIVE compose (a `require`d dependency that itself
 * declares `compose`). Re-exported here so existing importers
 * (`hub-protocol/rest/packages.ts`, `proposals/approve-executors.ts`,
 * `routers/workspaces.ts`) keep their `instanceof` checks working against the
 * SAME class objects.
 */
export {
  ComposeBaseNotFoundError,
  ComposeOverlayError,
} from "./compose-overlay.js";

/**
 * A `compose` dependency was DECLARED but its base workspace could not be
 * resolved (e.g. a private CP-only base with no built-in template). The caller
 * must NOT fall back to creating a rogue overlay workspace — it maps this to a
 * 422 (Hub) / BAD_REQUEST (tRPC) carrying `dependencies`.
 */
export class ComposeBaseUnavailableError extends Error {
  readonly dependencies: ResolvedPackageDependency[];
  constructor(dependencies: ResolvedPackageDependency[]) {
    super("compose base not available");
    this.name = "ComposeBaseUnavailableError";
    this.dependencies = dependencies;
  }
}

/**
 * The resolver rejected the declared graph (cycle / >1 `compose` dep /
 * wrong-kind `compose`). Callers map it to 422 (Hub) / BAD_REQUEST (tRPC) — the
 * same clean validation error both doors surfaced before.
 */
export class DependencyResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DependencyResolutionError";
  }
}

export type MaterializeCoreResult =
  | {
      status: "created";
      workspaceId: string;
      dependencies: ResolvedPackageDependency[];
      created: LayerOneResult;
    }
  | {
      status: "composed";
      workspaceId: string;
      composeTargetWorkspaceId: string;
      dependencies: ResolvedPackageDependency[];
      /** Schema reconcile + the overlay's adopted/created seeds (W4b). */
      reconcile: ComposeReport;
      /**
       * Install-onto-existing (`targetWorkspaceId`) only: the version this
       * package binds the target to — NOT stamped here. The caller hands it to
       * `finishTemplateApply` with its layer-2 result.
       */
      pendingVersionStamp?: string;
      /**
       * The overlay pack recorded in the target's `installedPacks` and the
       * version it is applied at — NOT recorded yet. The caller hands it to
       * `finishTemplateApply`, which records it once layer 2 converged.
       */
      pendingPack?: { slug: string; version: string };
    }
  | {
      /**
       * No `compose` base resolved AND the caller asked to `deferCreate` — i.e.
       * the tRPC door, which runs its own richer create afterwards. Carries the
       * resolved dependency graph so the caller can still surface it.
       */
      status: "resolved";
      dependencies: ResolvedPackageDependency[];
    };

/**
 * The HONEST status of a materialization, for a report (proposal payload, MCP
 * reply). `MaterializeCoreResult.status === "created"` names the BRANCH (the
 * idempotent-create path ran), not the outcome: that path returns an EXISTING
 * workspace when the idempotency key already matched. Reporting the branch
 * told users a template install "created" a workspace it had only reused.
 *   - `"created"`  — a new workspace was provisioned just now.
 *   - `"reused"`   — the idempotency key matched an existing workspace.
 *   - `"composed"` — layered onto a base / `--onto` target workspace.
 */
export type MaterializeReportStatus = "created" | "reused" | "composed";

export function materializeReportStatus(
  core: Exclude<MaterializeCoreResult, { status: "resolved" }>
): MaterializeReportStatus {
  if (core.status === "created" && !core.created.created) return "reused";
  return core.status;
}

export interface MaterializeWorkspaceCoreInput {
  /** ALREADY extends-resolved by the caller (see `resolveWorkspaceExtends`). */
  definition: WorkspaceDefinitionInput;
  userId: string;
  agentUserId?: string;
  /** Package/template identity slug for the cycle guard (Hub: `_meta.slug`; tRPC: `packageSlug`). */
  selfSlug?: string;
  /** The added catalog source this package installs from (omitted: official). */
  catalogSource?: string;
  /**
   * When true, the no-compose path returns `{status:"resolved"}` WITHOUT
   * creating — the caller (tRPC) performs its own richer create. When false /
   * omitted, the no-compose path creates via `applyLayerOne` and returns
   * `{status:"created"}`.
   */
  deferCreate?: boolean;
  /**
   * "Install onto existing" (unified pod configuration, Phase 3): when set,
   * this OVERRIDES the resolved `compose` dependency base (if any) — the
   * package is additively reconciled ONTO this workspace instead of creating
   * a new one, regardless of whether it declares its own `compose` dependency.
   * Never destructive: routes through the exact same `composeOntoBaseWorkspace`
   * door a declared `compose` dependency does (write-gate + additive
   * `reconcileWorkspaceFromDefinition`).
   */
  targetWorkspaceId?: string;
  /** The space's owner accepts it: nothing it requires is installed here. */
  withinSpace?: boolean;
  // ── Idempotent-create passthrough (used only when !deferCreate && no compose) ──
  proposalId?: string;
  workspaceName?: string;
  templateId?: string;
  /** Display name of the template (market.install passes the catalog name). */
  templateName?: string;
  packageSlug?: string;
  /**
   * Caller-supplied version for `packageSlug` (Hub: `_meta.version`, fetched
   * by the CLI from the authed CP `/mine` for private/uncached templates —
   * `resolveWorkspaceTemplate`'s cache-first lookup never sees a private
   * slug). Forwarded verbatim into `applyLayerOne`, which treats it as a
   * FALLBACK on a re-hit: the cache-resolved version still wins whenever it is
   * present.
   */
  packageVersion?: string;
  /** `definition` was read from the catalog (`LayerOneInput.fromCatalog`). */
  fromCatalog?: FromCatalog;
  /** `definition` was sent to be applied (`givenFor`). */
  sent?: SentBody;
  workspaceType?: "personal" | "agent" | "project" | "operational";
  createdBy?: "user" | "provisioning" | "plugin";
}

/**
 * Resolve dependencies, then either COMPOSE this package onto a resolved base
 * workspace, or (unless `deferCreate`) idempotently CREATE a new workspace.
 *
 * Throws (callers map to their own status codes):
 *   - `DependencyResolutionError`  — resolver rejected the graph.
 *   - `ComposeBaseUnavailableError`— a `compose` dep declared but base unresolved.
 *   - `ComposeBaseNotFoundError`   — resolved compose base vanished before load.
 *   - anything `reconcileWorkspaceFromDefinition` / `assertWorkspaceWrite` /
 *     `applyLayerOne` throw — propagated verbatim.
 */
export async function materializeWorkspaceCore(
  input: MaterializeWorkspaceCoreInput
): Promise<MaterializeCoreResult> {
  const { definition, userId, agentUserId, selfSlug, catalogSource } = input;

  // ── Step 0: resolve template-composition dependencies ───────────────────
  let resolveResult;
  try {
    resolveResult = await resolvePackageDependencies({
      // Bounded boundary cast: the definition is structurally a superset of the
      // slice the resolver reads (`dependencies` / `workspaceSubtype` / `_meta`)
      // — the same cast both doors performed at this call.
      definition: (input.withinSpace
        ? { ...definition, dependencies: [] }
        : definition) as unknown as PackageDependencyResolverDefinition,
      userId,
      agentUserId,
      selfSlug,
      source: catalogSource,
    });
  } catch (e) {
    // Cycle, >1 compose dep, or wrong-kind compose → a typed validation error.
    throw new DependencyResolutionError((e as Error).message);
  }
  const dependencies = resolveResult.installed;

  // Where it lands: the ONE rule the check before the apply reads too. The
  // dependencies are in, so each one's space is the one it was just resolved to.
  const packSlug = input.packageSlug ?? selfSlug;
  // An update kept within one space goes to that space, never to another's.
  const landing: Landing =
    input.withinSpace && !input.targetWorkspaceId
      ? { on: "own" }
      : await resolveLanding({
          definition: definition as { dependencies?: DeclaredDependency[] },
          packageSlug: packSlug,
          userId,
          targetWorkspaceId: input.targetWorkspaceId,
          spaceOf: async (dep) =>
            (isWorkspaceCompose(dep)
              ? resolveResult.composeTargetWorkspaceId
              : dependencies.find((r) => r.slug === dep.slug && r.workspaceId)
                  ?.workspaceId) ?? null,
        });
  // The space it is laid on could not be resolved. Do NOT fall back to creating
  // a rogue workspace — surface the reason.
  if (landing.on !== "own" && typeof landing.space !== "string")
    throw new ComposeBaseUnavailableError(dependencies);

  // ── COMPOSE / INSTALL-ONTO-EXISTING: layer this package ADDITIVELY onto
  // the resolved (or caller-supplied) target workspace ─────────────────────
  if (
    (landing.on === "target" || landing.on === "compose") &&
    typeof landing.space === "string"
  ) {
    const composeTargetWorkspaceId = landing.space;
    // The ONE compose door (shared with the resolver's transitive compose):
    // loads + write-gates the base, then reconciles ADDITIVELY onto it.
    const reconcile: ComposeReport = await composeOntoBaseWorkspace({
      composeTargetWorkspaceId,
      userId,
      definition,
      // Stamp package provenance ONLY for an explicit install-onto-existing
      // (`market attach --onto <ws>`): the user deliberately bound THIS package
      // to THIS workspace, so `market update` must be able to track it (the
      // fix for the "version unknown — reinstall to enable update checks"
      // escape hatch). A NATURAL declared compose (`input.targetWorkspaceId`
      // absent → base resolved from the package's own `compose:` dep) must NOT
      // stamp: it would clobber the shared base's own package identity.
      // The VERSION is not stamped here: it is handed back as
      // `pendingVersionStamp` for the caller's finisher (layer 2 has not run).
      ...(input.targetWorkspaceId ? { packageSlug: input.packageSlug } : {}),
      // Always record the overlay in the target's `installedPacks` so the boot
      // reconcile re-syncs it and drift surfaces see it. `composeOntoBaseWorkspace`
      // stamps the `--onto` slug as IDENTITY only on an unidentified target.
      overlay: {
        slug: input.packageSlug ?? selfSlug,
        version: input.packageVersion,
      },
      fromCatalog: input.fromCatalog,
      sent: input.sent,
      ...(input.withinSpace ? { withinSpace: true } : {}),
    });
    return {
      status: "composed",
      workspaceId: composeTargetWorkspaceId,
      composeTargetWorkspaceId,
      dependencies,
      reconcile,
      ...(reconcile.identityStamped && input.packageVersion
        ? { pendingVersionStamp: input.packageVersion }
        : {}),
      ...(reconcile.pendingPack ? { pendingPack: reconcile.pendingPack } : {}),
    };
  }

  // ── PACK (D8): never a workspace of its own ──────────────────────────────
  // Layer the pack onto its PRIMARY domain (first `require`d workspace, which
  // step 0 just ensured) through the ONE compose door — recorded in that
  // workspace's `installedPacks` — and let the caller's post-workspace layer
  // apply its playbooks/rules there. A legacy suite workspace falls through to
  // the idempotent create below, which reuses it.
  if (landing.on === "pack" && typeof landing.space === "string") {
    const workspaceId = landing.space;
    const reconcile: ComposeReport = await composeOntoBaseWorkspace({
      composeTargetWorkspaceId: workspaceId,
      userId,
      definition,
      overlay: { slug: packSlug, version: input.packageVersion },
      fromCatalog: input.fromCatalog,
      sent: input.sent,
    });
    return {
      status: "composed",
      workspaceId,
      composeTargetWorkspaceId: workspaceId,
      dependencies,
      reconcile,
      ...(reconcile.pendingPack ? { pendingPack: reconcile.pendingPack } : {}),
    };
  }

  // ── No compose base. Either hand back to the caller, or create here. ────
  if (input.deferCreate) {
    return { status: "resolved", dependencies };
  }

  const created = await applyLayerOne({
    definition,
    userId,
    proposalId: input.proposalId,
    workspaceName: input.workspaceName,
    templateId: input.templateId,
    templateName: input.templateName,
    packageSlug: input.packageSlug,
    packageVersion: input.packageVersion,
    fromCatalog: input.fromCatalog,
    workspaceType: input.workspaceType,
    createdBy: input.createdBy,
    catalogSource,
  });
  return {
    status: "created",
    workspaceId: created.workspaceId,
    dependencies,
    created,
  };
}
