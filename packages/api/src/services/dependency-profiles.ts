/**
 * The profiles a definition's workspace dependencies declare — what the create
 * door (`createWorkspaceFromDefinition` `dependencyProfiles`) needs to resolve
 * a kind the definition borrows from a base it `require`s.
 * ==========================================================================
 *
 * Synap report ad4b96dc: the official `crm` links `outreach-angle → offer`;
 * `offer` is declared pod-wide by `foundation`, which crm `require`s. The
 * publish validator admits it (`collectBaseProfileSlugs`: a required base's
 * pod-wide kinds); the pod's create door did not, so crm could not be
 * installed, alone or as a compose base ("Dependency resolution failed").
 *
 * Reads each dependency's template (`resolveWorkspaceTemplate`, the same
 * cache-first lookup the dependency step installs from), transitively and
 * cycle-guarded, in declared order. Which declarations may cross into another
 * space (pod-wide only) is the database's rule
 * (`withDependencyProfileReferences`), kept next to the check it widens.
 *
 * Only runs when the definition references a slug it neither declares nor
 * finds among the system profiles (`unresolvedProfileReferences`): every other
 * apply makes no template read here.
 */

import {
  unresolvedProfileReferences,
  type DependencyProfileDeclaration,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import { resolveWorkspaceTemplate } from "./capabilities/resolve-workspace-template.js";

interface DeclaredDependency {
  slug: string;
  kind?: string;
  relation?: string;
}

const isWorkspaceDependency = (d: DeclaredDependency): boolean =>
  (d.kind ?? "workspace") === "workspace";

export async function resolveDependencyProfiles(
  /** A definition carrying its `dependencies` (Hub body, catalog template). */
  definition: unknown,
  /**
   * The catalog source the definition was installed from (an added source's
   * id): a dependency the official catalog does not have is read from it.
   */
  opts: { source?: string | null } = {}
): Promise<DependencyProfileDeclaration[]> {
  const def = definition as WorkspaceDefinitionInput & {
    dependencies?: DeclaredDependency[];
  };
  if (unresolvedProfileReferences(def).length === 0) return [];

  const out: DependencyProfileDeclaration[] = [];
  const seen = new Set<string>();
  const walk = async (deps: DeclaredDependency[] | undefined) => {
    for (const dep of (deps ?? []).filter(isWorkspaceDependency)) {
      if (seen.has(dep.slug)) continue;
      seen.add(dep.slug);
      const tpl = await resolveWorkspaceTemplate(dep.slug, {
        source: opts.source,
      });
      if (!tpl) continue; // unresolvable: the dependency step surfaces it
      out.push(
        ...((tpl.workspaceDefinition.profiles ??
          []) as unknown as DependencyProfileDeclaration[])
      );
      await walk(tpl.dependencies as DeclaredDependency[]);
    }
  };
  await walk(def.dependencies);
  return out;
}
