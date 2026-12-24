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
 *      resolver's OWN lookup) → that workspace. A pack → the space of the first
 *      it requires, there already or not, with the types what it requires will
 *      have brought to it (`dependenciesFirst`: installed before it lands).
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
 *   A space of its own → `undefined`: the create door resolves declared + system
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

interface Looking {
  userId: string;
  /** The added catalog source the declaring package comes from. */
  source?: string | null;
  /** The packages it is reached through. */
  above: readonly string[];
}

/** A dependency as the dependency step would find it: its space, its template. */
async function lookUp(dep: DeclaredDependency, at: Looking) {
  const { slug } = dep;
  const official = await resolveWorkspaceTemplate(slug);
  const source =
    at.source &&
    !official &&
    (await sourceListsDependency("template", slug, at.source))
      ? at.source
      : undefined;
  return {
    // Synap's templates require from Synap's catalog only.
    source,
    tpl: source ? await resolveWorkspaceTemplate(slug, { source }) : official,
    // One of an added source is found by its stamp, never by subtype.
    space: source
      ? await findSpaceMadeFrom(qualifiedPackageId(source, slug), at.userId)
      : ((await findDependencySpace(dep, at.userId))?.id ?? null),
  };
}

/** Where a dependency is, or will be: an extension or a pack is on another's. */
async function homeOf(
  dep: DeclaredDependency,
  at: Looking
): Promise<DependencySpace> {
  const { slug } = dep;
  const { space, tpl, source } = await lookUp(dep, at);
  if (space) return space;
  if (!tpl) return source ? { toCome: slug } : null;
  if (at.above.includes(slug)) return { toCome: slug };
  const landing = await resolveLanding({
    definition: {
      ...(tpl.packageDefinition as object),
      dependencies: tpl.dependencies as DeclaredDependency[],
    },
    packageSlug: source ? qualifiedPackageId(source, slug) : slug,
    userId: at.userId,
    spaceOf: (d) =>
      homeOf(d, { userId: at.userId, source, above: [...at.above, slug] }),
  });
  return landing.on === "own" ? { toCome: slug } : landing.space;
}

const sameSpace = (a: DependencySpace, b: DependencySpace) =>
  a !== null &&
  b !== null &&
  (typeof a === "string" || typeof b === "string"
    ? a === b
    : a.toCome === b.toCome);

/**
 * The types that will be on `space` when a pack lands there, because what it
 * requires brings them first. One that is there already is not installed again:
 * its types are read from the space itself.
 */
async function typesToCome(
  definition: { dependencies?: DeclaredDependency[] },
  space: DependencySpace,
  at: Looking
): Promise<string[]> {
  const types = new Set<string>();
  const seen = new Set<string>(at.above);
  const walk = async (
    deps: readonly DeclaredDependency[],
    source: string | null | undefined
  ) => {
    for (const dep of deps) {
      if ((dep.kind ?? "workspace") !== "workspace" || seen.has(dep.slug))
        continue;
      seen.add(dep.slug);
      const found = await lookUp(dep, { ...at, source });
      if (found.space || !found.tpl) continue;
      await walk(found.tpl.dependencies as DeclaredDependency[], found.source);
      if (sameSpace(await homeOf(dep, { ...at, source }), space))
        for (const p of found.tpl.workspaceDefinition.profiles ?? [])
          types.add(p.slug);
    }
  };
  await walk(definition.dependencies ?? [], at.source);
  return [...types];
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
  const at: Looking = {
    userId,
    source,
    above: packageSlug ? [packageSlug] : [],
  };
  const landing = await resolveLanding({
    definition,
    packageSlug,
    userId,
    targetWorkspaceId: input.targetWorkspaceId,
    spaceOf: async (dep) =>
      isWorkspaceCompose(dep)
        ? ((await lookUp(dep, at)).space ?? { toCome: dep.slug })
        : homeOf(dep, at),
  });
  if (landing.on === "own" || landing.space === null) return undefined;
  const there =
    typeof landing.space === "string"
      ? { workspaceId: landing.space }
      : undefined;
  if (landing.on === "pack")
    return {
      ...there,
      baseProfileSlugs: await typesToCome(definition, landing.space, at),
      dependenciesFirst: true,
    };
  const composeDep = (definition.dependencies ?? []).find(isWorkspaceCompose);
  if (there || !composeDep) return there;

  // Base not installed: load its compose chain (read-only, cycle-guarded).
  const bases = new Map<string, WorkspaceYaml>();
  let next: string | undefined = composeDep.slug;
  /** The base the chain ends on — the one the dependency step creates. */
  let created: { slug: string; tpl: ResolvedWorkspaceTemplate } | undefined;
  while (next && !bases.has(next)) {
    const tpl = await resolveWorkspaceTemplate(next, { source });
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
