/**
 * Preflight compose target — WHERE a package apply will layer its definition,
 * computed write-free so the preflight resolves profile slugs the way the apply
 * actually does.
 * ==========================================================================
 *
 * The live bug this exists for: `business-model` composes `foundation` and links
 * `offer → audience` (foundation's kinds, not re-declared). The pod preflight
 * only knew declared + system slugs, so it returned 422 on a package that the
 * publish validator (workspace-templates `validateTemplate`, which folds in the
 * compose base's vocabulary) had accepted — every overlay linking to its base's
 * kinds published green and could not be installed.
 *
 * The space comes from the apply's own rule (`resolveLanding`), reads only:
 *   1. `targetWorkspaceId` (`--onto`) wins over any declared compose dep.
 *   2. A declared `compose` dep whose base the user already has (editor+, the
 *      resolver's OWN lookup) → that workspace; a pack whose primary required
 *      space is already there → that one, with what its other dependencies
 *      declare (`dependenciesFirst`: they are installed before it lands).
 *   Both return `{ workspaceId }`: the database preflight resolves undeclared
 *   slugs through that workspace's live lens, the same lookup reconcile's
 *   entityLink step falls back to.
 *   3. A declared `compose` dep whose base is NOT installed yet → the apply will
 *      install it from its template first. Return that template's vocabulary via
 *      the publish rule's own `collectBaseProfileSlugs`, fed ONLY compose edges:
 *      a compose base (and its own compose bases) all land in ONE workspace.
 *      `require` edges are deliberately excluded — a required base lives in its
 *      own workspace, and reconcile's lens sees its shared profiles only when an
 *      access row exists, so admitting them here would turn a loud 422 into a
 *      link the apply silently skips.
 *      The bottom of that chain is the one base the dependency step CREATES
 *      (through the create door, with the kinds its own `require`d
 *      dependencies declare): it is returned as `baseDefinition`, so the
 *      preflight runs the create door's cross-reference check on it too —
 *      an ok:true followed by the apply's 422 on the base was Synap report
 *      ad4b96dc (an overlay of the official `crm`).
 *   A space of its own, or a pack whose space is not there yet → `undefined`: the create door resolves declared + system
 *   slugs (and its dependencies' pod-wide kinds, `resolveDependencyProfiles`),
 *   and so must the preflight.
 */

import type {
  PreflightComposeTarget,
  WorkspaceDefinitionInput,
} from "@synap/database";
import {
  collectBaseProfileSlugs,
  type WorkspaceYaml,
} from "@synap-core/workspace-templates";
import {
  findDependencySpace,
  sourceListsDependency,
} from "./package-dependency-resolver.js";
import {
  resolveWorkspaceTemplate,
  type ResolvedWorkspaceTemplate,
} from "./capabilities/resolve-workspace-template.js";
import { resolveDependencyProfiles } from "./dependency-profiles.js";
import { qualifiedPackageId } from "@synap-core/types/marketplace-source";
import {
  findSpaceMadeFrom,
  isWorkspaceCompose,
  NOT_THERE_YET,
  resolveLanding,
  type DependencySpace,
} from "./landing-space.js";
import type { DeclaredDependency } from "./pack-definition.js";

/** The space a dependency has NOW, as the dependency step would find it. */
async function spaceNow(
  dep: DeclaredDependency,
  ctx: { userId: string; source?: string | null; above: readonly string[] }
): Promise<DependencySpace> {
  const { slug } = dep;
  const tpl = await resolveWorkspaceTemplate(slug);
  // One of an added source is found by its stamp, never by subtype.
  if (
    ctx.source &&
    !tpl &&
    (await sourceListsDependency("template", slug, ctx.source))
  )
    return (
      (await findSpaceMadeFrom(
        qualifiedPackageId(ctx.source, slug),
        ctx.userId
      )) ?? NOT_THERE_YET
    );
  const found = await findDependencySpace(dep, ctx.userId);
  if (found) return found.id;
  if (!tpl) return null;
  if (isWorkspaceCompose(dep) || ctx.above.includes(slug)) return NOT_THERE_YET;
  // A required overlay or pack has no space of its own: it is on another's.
  const landing = await resolveLanding({
    definition: {
      ...(tpl.packageDefinition as object),
      dependencies: tpl.dependencies as DeclaredDependency[],
    },
    packageSlug: slug,
    userId: ctx.userId,
    spaceOf: (d) =>
      spaceNow(d, { userId: ctx.userId, above: [...ctx.above, slug] }),
  });
  return (landing.on !== "own" && landing.workspaceId) || NOT_THERE_YET;
}

export async function resolvePreflightComposeTarget(input: {
  definition: {
    dependencies?: DeclaredDependency[];
    _meta?: { slug?: string; tags?: unknown };
  };
  userId: string;
  targetWorkspaceId?: string;
  /** The slug it is installed under, when the definition does not carry it. */
  packageSlug?: string;
  /** The added catalog source it installs from (omitted: official). */
  source?: string | null;
}): Promise<PreflightComposeTarget | undefined> {
  const { definition, userId, source } = input;
  const packageSlug =
    input.packageSlug ?? (definition._meta?.slug?.trim() || undefined);
  const landing = await resolveLanding({
    definition,
    packageSlug,
    userId,
    targetWorkspaceId: input.targetWorkspaceId,
    spaceOf: (dep) =>
      spaceNow(dep, {
        userId,
        source,
        above: packageSlug ? [packageSlug] : [],
      }),
  });
  if (landing.on === "own") return undefined;
  if (landing.workspaceId)
    return {
      workspaceId: landing.workspaceId,
      ...(landing.on === "pack" ? { dependenciesFirst: true as const } : {}),
    };
  const composeDep = (definition.dependencies ?? []).find(isWorkspaceCompose);
  if (landing.on === "pack" || !composeDep) return undefined;

  // Base not installed: load its compose chain (read-only, cycle-guarded).
  const bases = new Map<string, WorkspaceYaml>();
  let next: string | undefined = composeDep.slug;
  /** The base the chain ends on — the one the dependency step creates. */
  let created: { slug: string; tpl: ResolvedWorkspaceTemplate } | undefined;
  while (next && !bases.has(next)) {
    const tpl = await resolveWorkspaceTemplate(next);
    if (!tpl) break; // unresolvable base → materialize surfaces it (422)
    const ownCompose = (tpl.dependencies as DeclaredDependency[]).find(
      isWorkspaceCompose
    );
    if (!ownCompose) created = { slug: next, tpl };
    bases.set(next, {
      profiles: tpl.workspaceDefinition.profiles ?? [],
      dependencies: ownCompose
        ? [{ slug: ownCompose.slug, relation: "compose" }]
        : [],
    } as unknown as WorkspaceYaml);
    next = ownCompose?.slug;
  }

  const baseProfileSlugs = collectBaseProfileSlugs(
    {
      dependencies: [{ slug: composeDep.slug, relation: "compose" }],
    } as unknown as WorkspaceYaml,
    (slug) => bases.get(slug)
  );
  const baseDefinition = created && {
    label: created.slug,
    definition: created.tpl
      .workspaceDefinition as unknown as WorkspaceDefinitionInput,
    dependencyProfiles: await resolveDependencyProfiles(
      created.tpl.workspaceDefinition
    ),
  };
  return {
    baseProfileSlugs: [...baseProfileSlugs],
    ...(baseDefinition ? { baseDefinition } : {}),
  };
}
