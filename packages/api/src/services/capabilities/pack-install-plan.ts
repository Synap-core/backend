/**
 * The whole install plan of a package, checked BEFORE anything is written.
 *
 * A pack's dependencies install one after another, and a template install is
 * not atomic: a later part that failed (a takeover refused, a definition that
 * does not verify, a kind that conflicts) left the earlier ones written, and a
 * failed one could leave an empty space. There is no uninstall, so the answer
 * is check-then-apply, not rollback: `planPackInstall` walks the dependency
 * graph in the order the resolver installs it, runs for every member the checks
 * its real install would run, and `assertPackInstallPlan` refuses with one
 * error naming EVERY failing member when any would fail.
 *
 * Writes nothing. Mirrors `package-dependency-resolver.ts` decision for
 * decision (official first, then the package's own source; a `require` left
 * absent is fatal only for a package from an added source), and reads the same
 * lookups. Not checked here: a check that depends on what an EARLIER member
 * writes (two members declaring the same new kind), which only the apply sees.
 *
 * Checked per member installed from an added source (it goes through
 * `applyMarketInstall`): the listing, its definition fetch and digest, the
 * trust decision, `assertNoTakeover` (names, capability keys, the pod-wide
 * kind guard), the kind resolution (`resolveDependencyProfiles`) and the
 * workspace pre-check `/packages/preflight` runs. A member from Synap's own
 * catalog is checked for presence and resolution only: its definition is
 * Synap's, and the create door still validates it.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  and,
  eq,
  isNull,
  skills,
  drizzleSql,
  preflightWorkspaceFromDefinition,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import {
  decideMarketInstall,
  qualifiedPackageId,
} from "@synap-core/types/marketplace-source";
import { layerTemplateGraph } from "@synap-core/workspace-templates";
import {
  catalogKindOf,
  catalogRowExists,
  findWorkspaceBySubtype,
  insideSourceInstall,
  sourceForSibling,
  sourceListsDependency,
  type DepCatalogKind,
} from "../package-dependency-resolver.js";
import { resolveWorkspaceTemplate } from "./resolve-workspace-template.js";
import { officialCatalogCondition } from "./catalog-cache-query.js";
import { findInstalledFor } from "./container-address.js";
import { openPackage, type OpenedPackage } from "./package-element.js";
import { loadCapabilityTemplate } from "./create-from-definition.js";
import {
  marketSourceGate,
  provenanceSlug,
  resolveListedDefinition,
  resolveMarketSource,
} from "./market-sources.js";
import { resolveDependencyProfiles } from "../dependency-profiles.js";
import { resolvePreflightComposeTarget } from "../preflight-compose-target.js";
import { kindConflictSays } from "../template-apply/kind-conflict-says.js";

export type PlanAction = "found" | "install" | "compose" | "absent";

/** One member of an install plan, in install order (dependencies first). */
export interface PlanMember {
  slug: string;
  kind: string;
  action: PlanAction;
  /** `synap` for the official catalog, else the added source's id. */
  source: string;
}

export interface PlanFailure {
  slug: string;
  kind: string;
  reason: string;
}

export interface PackInstallPlan {
  plan: PlanMember[];
  failures: PlanFailure[];
}

interface Dep {
  slug: string;
  kind?: string;
  relation?: string;
}

export interface PlanPackInstallInput {
  /** The package being installed (only its `dependencies` are read). */
  definition: { dependencies?: Dep[] };
  userId: string;
  /** The added catalog source it installs from; omitted for Synap's own. */
  source?: string | null;
  /** The space it installs into (null: the whole pod). */
  workspaceId: string | null;
  /** Its own identity slug (the root of the graph). */
  selfSlug?: string;
}

const messageOf = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

export async function planPackInstall(
  input: PlanPackInstallInput
): Promise<PackInstallPlan> {
  const plan: PlanMember[] = [];
  const failures: PlanFailure[] = [];
  const seen = new Set<string>();
  /** slug -> the workspace slugs it depends on, for the cycle check. */
  const edges = new Map<string, Dep[]>();
  const root = input.selfSlug ?? "(this package)";
  const fail = (slug: string, kind: string, reason: string) =>
    failures.push({ slug, kind, reason });

  /** The checks a member from an added source runs on install. */
  const checkSourceMember = async (
    kind: DepCatalogKind,
    slug: string,
    sourceId: string,
    workspaceId: string | null
  ): Promise<Record<string, unknown> | null> => {
    const source = await resolveMarketSource(sourceId);
    const { lookupCatalogEntry, assertNoTakeover } =
      await import("./marketplace-install.js");
    let entry;
    try {
      entry = await lookupCatalogEntry(kind, slug, source.cacheKey);
    } catch (err) {
      fail(slug, kind, messageOf(err));
      return null;
    }
    if (!entry) {
      fail(slug, kind, `is not in the ${source.name} catalog on this pod.`);
      return null;
    }
    const decision = decideMarketInstall(
      await marketSourceGate(source),
      "person"
    );
    if (decision.allow !== "install") {
      fail(
        slug,
        kind,
        decision.allow === "refuse"
          ? decision.reason
          : `${source.name} is a showcase source, so it cannot install from this pod.`
      );
      return null;
    }
    let listed: OpenedPackage;
    try {
      listed = openPackage(kind, await resolveListedDefinition(entry));
    } catch (err) {
      fail(
        slug,
        kind,
        `its definition could not be fetched and verified: ${messageOf(err)}`
      );
      return null;
    }
    try {
      await assertNoTakeover(source, kind, listed, {
        params: {},
        workspaceId,
        userId: input.userId,
        packageSlug: provenanceSlug(source, slug),
      });
    } catch (err) {
      fail(slug, kind, messageOf(err));
      return null;
    }
    if (kind === "template") {
      try {
        const report = await preflightWorkspaceFromDefinition({
          definition: listed as unknown as WorkspaceDefinitionInput,
          userId: input.userId,
          composeTarget: await resolvePreflightComposeTarget({
            definition: listed as { dependencies?: Dep[] },
            userId: input.userId,
            packageSlug: provenanceSlug(source, slug),
            source: sourceId,
          }),
          dependencyProfiles: await resolveDependencyProfiles(listed, {
            source: sourceId,
          }),
        });
        if (!report.ok) {
          const why = [
            ...report.validationErrors,
            ...report.profiles.conflicts.map(kindConflictSays),
          ];
          fail(
            slug,
            kind,
            `would not apply cleanly to this pod${why.length > 0 ? ` (${why.join("; ")})` : ""}.`
          );
          return null;
        }
      } catch (err) {
        fail(slug, kind, `could not be checked: ${messageOf(err)}`);
        return null;
      }
    }
    return listed;
  };

  const walk = async (
    deps: Dep[] | undefined,
    sourceId: string | undefined,
    parent: string
  ): Promise<void> => {
    for (const dep of deps ?? []) {
      const kind = dep.kind ?? "workspace";
      const relation = dep.relation ?? "require";
      const key = `${kind}:${dep.slug}`;
      if (kind === "workspace") {
        const list = edges.get(parent) ?? [];
        list.push({ slug: dep.slug, relation, kind });
        edges.set(parent, list);
      }
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (kind === "workspace") {
          await planWorkspace(dep.slug, relation, sourceId);
        } else {
          await planSibling(kind, dep.slug, relation, sourceId);
        }
      } catch (err) {
        fail(dep.slug, kind, `could not be checked: ${messageOf(err)}`);
      }
    }
  };

  const absent = (
    slug: string,
    kind: string,
    relation: string,
    sourceId: string | undefined,
    reason: string
  ) => {
    plan.push({ slug, kind, action: "absent", source: sourceId ?? "synap" });
    // A `require` left absent is fatal for a package from an added source.
    if (sourceId && relation === "require") fail(slug, kind, reason);
  };

  const planWorkspace = async (
    slug: string,
    relation: string,
    sourceId: string | undefined
  ): Promise<void> => {
    // A template of the added source (the official catalog has no such slug).
    if (
      sourceId &&
      !(await resolveWorkspaceTemplate(slug)) &&
      (await sourceListsDependency("template", slug, sourceId))
    ) {
      const listed = await checkSourceMember("template", slug, sourceId, null);
      const ownDeps = (listed?.dependencies ?? []) as Dep[];
      // Dependencies first: its own come before it.
      await walk(ownDeps, sourceId, slug);
      plan.push({
        slug,
        kind: "workspace",
        action: ownDeps.some((d) => (d.relation ?? "require") === "compose")
          ? "compose"
          : "install",
        source: sourceId,
      });
      return;
    }
    const existing = await findWorkspaceBySubtype(
      slug,
      input.userId,
      relation === "compose"
    );
    const tpl = await resolveWorkspaceTemplate(slug);
    const ownDeps = (tpl?.dependencies ?? []) as Dep[];
    const composes = ownDeps.some(
      (d) => (d.relation ?? "require") === "compose"
    );
    const isOverlay = !!existing && relation === "require" && composes;
    if (existing && !isOverlay) {
      plan.push({
        slug,
        kind: "workspace",
        action: "found",
        source: sourceId ?? "synap",
      });
      return;
    }
    if (!tpl) {
      absent(
        slug,
        "workspace",
        relation,
        sourceId,
        `This package requires the template "${slug}", which is not in any catalog it can use.`
      );
      return;
    }
    // The resolver installs a Synap template's own dependencies from Synap's
    // catalog only, never from the source.
    await walk(ownDeps, undefined, slug);
    plan.push({
      slug,
      kind: "workspace",
      action: composes ? "compose" : "install",
      source: "synap",
    });
  };

  const planSibling = async (
    kind: string,
    slug: string,
    relation: string,
    sourceId: string | undefined
  ): Promise<void> => {
    const catalogKind = catalogKindOf(kind as never);
    if (!catalogKind) {
      // No applier on the pod: surfaced, never fatal.
      plan.push({ slug, kind, action: "absent", source: sourceId ?? "synap" });
      return;
    }
    const fromSource = sourceId
      ? await sourceForSibling(catalogKind, slug, sourceId)
      : undefined;
    let present = false;
    if (kind === "skill") {
      const [row] = await db
        .select({ id: skills.id })
        .from(skills)
        .where(
          and(
            isNull(skills.workspaceId),
            sourceId
              ? drizzleSql`${skills.slug} in (${slug}, ${qualifiedPackageId(sourceId, slug)})`
              : eq(skills.slug, slug)
          )
        )
        .limit(1);
      present = !!row;
    } else if (kind === "capability") {
      present =
        !!(await findInstalledFor(db, {
          templateKey: slug,
          workspaceId: null,
          source: sourceId,
        })) ||
        (input.workspaceId
          ? !!(await findInstalledFor(db, {
              templateKey: slug,
              workspaceId: input.workspaceId,
              source: sourceId,
            }))
          : false);
    } else {
      const { resolveInstalledFlag } = await import("./marketplace-install.js");
      present = (await resolveInstalledFlag("cell", slug)) === true;
    }
    if (present) {
      plan.push({
        slug,
        kind,
        action: "found",
        source: fromSource ?? "synap",
      });
      return;
    }
    if (fromSource) {
      await checkSourceMember(
        catalogKind,
        slug,
        fromSource,
        kind === "capability" ? input.workspaceId : null
      );
      plan.push({ slug, kind, action: "install", source: fromSource });
      return;
    }
    const official =
      (await catalogRowExists(officialCatalogCondition(), catalogKind, slug)) ||
      (kind === "capability" &&
        (await loadCapabilityTemplate(slug).then(
          () => true,
          () => false
        )));
    if (official) {
      plan.push({ slug, kind, action: "install", source: "synap" });
      return;
    }
    absent(
      slug,
      kind,
      relation,
      sourceId,
      sourceId
        ? `This package requires the ${kind} "${slug}", which is in neither Synap's catalog nor the "${sourceId}" catalog.`
        : `The ${kind} "${slug}" is not in the catalog.`
    );
  };

  await walk(input.definition.dependencies, input.source ?? undefined, root);

  // A cycle in the workspace graph: the shared composition engine breaks and
  // reports it (the walk above visits every member once, so it cannot loop).
  const graph = layerTemplateGraph({
    roots: [root],
    edgesOf: (slug) => (edges.get(slug) ?? []) as never,
  });
  for (const [from, to] of graph.cycles) {
    fail(to ?? from, "workspace", `depends on itself through "${from}".`);
  }
  return { plan, failures };
}

/**
 * Refuse BEFORE any write when a member of the plan would fail: one error, one
 * line per failing member. Does nothing for a package with no dependencies, and
 * inside a source dependency's own nested install (the outermost install
 * already checked the whole plan).
 */
export async function assertPackInstallPlan(
  input: PlanPackInstallInput
): Promise<PackInstallPlan | null> {
  if ((input.definition.dependencies ?? []).length === 0) return null;
  if (insideSourceInstall()) return null;
  const result = await planPackInstall(input);
  if (result.failures.length > 0) {
    const lines = result.failures.map(
      (f) => `- ${f.kind} "${f.slug}": ${f.reason}`
    );
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Nothing was installed: ${result.failures.length} part${result.failures.length === 1 ? "" : "s"} of this package would fail.\n${lines.join("\n")}`,
      cause: {
        code: "MARKET_PACK_PREFLIGHT_FAILED",
        failures: result.failures,
      },
    });
  }
  return result;
}
