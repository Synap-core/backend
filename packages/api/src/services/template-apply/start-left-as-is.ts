/**
 * A pod start never goes back to an older template.
 *
 * The resolver answers the copy built into the image when the catalog gives no
 * body (a template hidden from the list, a fetch that failed). That copy has no
 * version, and catalog versions are content hashes with no order, so "older"
 * cannot be computed. What is known: once the catalog has served this pod, or
 * this space, the built-in copy can only be the same or older. A start then
 * leaves the space as it is. A pod the catalog never served keeps its built-in
 * copy: it is the only one it has.
 *
 * Never asked for `base`: by decision (12 Oct 2026) it is not in the catalog,
 * so the built-in copy is its one source and always the current one.
 */
import type { ResolvedWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";

/** What this process's start left as it is: template slug → space ids. */
const leftAtStart = new Map<string, Set<string>>();

/**
 * Must this start leave `slug` as it is on the space? Records a yes, for
 * template health. `resolved` comes from
 * `resolveWorkspaceTemplate(slug, { atStart: true })`.
 */
export function leaveAsIsAtStart(input: {
  workspaceId: string;
  slug: string;
  resolved: Pick<ResolvedWorkspaceTemplate, "source" | "catalogReached">;
  /** The catalog version recorded on the space (or on its extension). */
  recordedVersion: string | null | undefined;
}): boolean {
  const { workspaceId, slug, resolved, recordedVersion } = input;
  if (resolved.source !== "bundle") return false;
  // Only a KNOWN "never served" may use the built-in copy: absent = not asked.
  if (resolved.catalogReached === false && !recordedVersion) return false;
  const spaces = leftAtStart.get(slug) ?? new Set<string>();
  leftAtStart.set(slug, spaces.add(workspaceId));
  return true;
}

/** Template health's sentences for one space. */
export function leftAsIsWarnings(workspaceId: string): string[] {
  return [...leftAtStart]
    .filter(([, spaces]) => spaces.has(workspaceId))
    .map(
      ([slug]) =>
        `The last start left "${slug}" as it is on this space: the catalog did not give the template, and the copy built into the pod may be older.`
    );
}

/** Test-only. */
export function __resetLeftAtStartForTest(): void {
  leftAtStart.clear();
}
