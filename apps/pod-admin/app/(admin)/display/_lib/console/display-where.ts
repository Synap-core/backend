/**
 * WHERE Display's items live, PURE: the ONE rule every Display page, read and
 * count goes through (founder, 15 Dec 2026: Display opened inside a space or
 * a project filters to it, as Data and Engine do, decision 573c6a88).
 *
 * Two things in the address decide it:
 *
 *   - the SCOPE a space's or a project's sidebar opened Display in
 *     (`?scope=workspace:<id>` / `project:<id>`), parsed by the console's one
 *     reader (`scopeOf`, `scope-nav/scope.ts`);
 *   - the Space chip (`?space=`: a space, or `pod` for what lives in no one
 *     space).
 *
 * The scope bounds; the chip narrows inside it:
 *
 *   - in a space, the items of that space (the chip is not offered: the
 *     scope IS the space);
 *   - in a project, the items of its spaces, the spaces a project lens reads
 *     (the rule Data and Engine read a project with; the views census of
 *     the project names them, `projectSpaceIds`); the chip narrows to ONE of
 *     those spaces, and a chip naming another space (a stale link) is no
 *     filter;
 *   - on the whole pod, the chip as it always was (nothing = everything).
 *
 * A door is asked with `whereInput` (the pod narrows before the page); a list
 * the page filters itself (Looks, Cells) asks `whereMatches`. A project whose
 * spaces are not read yet is `pending`, one whose read failed `failed`: never
 * an empty list, never the whole pod.
 */
import type { SpaceNavScope } from "@synap-core/types/space-nav";
import { scopeOf } from "../../../components/scope-nav/scope";
import { POD_WIDE_SPACE, spaceMatches } from "./console-filters";

/** A project's spaces as the page reads them. */
export type ProjectSpaces = readonly string[] | "loading" | "failed";

export type DisplayWhere =
  /** The whole pod, no chip. */
  | { kind: "all" }
  /** What lives in no one space (the chip's `pod`). */
  | { kind: "pod-wide" }
  /** One space: the scope's, or the chip's. */
  | { kind: "space"; id: string }
  /** A project: what lives in its spaces. */
  | { kind: "project"; id: string; spaces: ProjectSpaces };

/** The scope Display was opened in, from its query; null = the whole pod. */
export function displayScopeOf(
  query: Record<string, string>
): SpaceNavScope | null {
  // Views and Building blocks are never a scope's own page: the scope is the query's.
  return scopeOf("/views", new URLSearchParams(query));
}

/**
 * Where the items live, from the scope, the chip (`space`, null = none) and
 * the project's spaces (read only for a project scope).
 */
export function displayWhere(
  scope: SpaceNavScope | null,
  space: string | null,
  projectSpaces: ProjectSpaces = "loading"
): DisplayWhere {
  if (scope?.kind === "workspace") return { kind: "space", id: scope.id };
  if (scope?.kind === "project") {
    if (
      space &&
      Array.isArray(projectSpaces) &&
      (projectSpaces as readonly string[]).includes(space)
    )
      return { kind: "space", id: space };
    return { kind: "project", id: scope.id, spaces: projectSpaces };
  }
  if (!space) return { kind: "all" };
  if (space === POD_WIDE_SPACE) return { kind: "pod-wide" };
  return { kind: "space", id: space };
}

/** Where the scope ALONE puts the items (the sidebar's counts). */
export function scopeWhere(
  scope: SpaceNavScope | null,
  projectSpaces?: ProjectSpaces
): DisplayWhere {
  return displayWhere(scope, null, projectSpaces);
}

/**
 * What a pod door is asked (`views.adminList`, `documents.adminListPages`,
 * `surfaces.listAttached`): one space, the pod-wide items (`null`), a
 * project (the pod reads its spaces itself), or nothing for the whole pod.
 */
export function whereInput(where: DisplayWhere): {
  workspaceId?: string | null;
  projectId?: string;
} {
  switch (where.kind) {
    case "all":
      return {};
    case "pod-wide":
      return { workspaceId: null };
    case "space":
      return { workspaceId: where.id };
    case "project":
      return { projectId: where.id };
  }
}

/**
 * The views census of a place (`views.adminList`, `limit: 1`: its total, its
 * counts and, for a project, the spaces it read). ONE input, so the Views
 * place, its "not drawn here" line, the sidebar's count and a project's
 * spaces share one answer.
 */
export function viewsCensusInput(where: DisplayWhere) {
  return { limit: 1, ...whereInput(where) };
}

/** Whether the project's spaces are still being read, or failed: no answer yet. */
export function whereState(
  where: DisplayWhere
): "ready" | "loading" | "failed" {
  if (where.kind !== "project" || Array.isArray(where.spaces)) return "ready";
  return where.spaces as "loading" | "failed";
}

/**
 * Whether an item living in `itemSpace` (null = pod-wide, or a built-in)
 * is listed. A project whose spaces are not read lists nothing (the page
 * says it is loading or failed, `whereState`).
 */
export function whereMatches(
  where: DisplayWhere,
  itemSpace: string | null
): boolean {
  switch (where.kind) {
    case "all":
      return true;
    case "pod-wide":
      return spaceMatches(itemSpace, POD_WIDE_SPACE);
    case "space":
      return spaceMatches(itemSpace, where.id);
    case "project":
      return (
        Array.isArray(where.spaces) &&
        itemSpace !== null &&
        (where.spaces as readonly string[]).includes(itemSpace)
      );
  }
}

/** Whether the Space chip is offered: not in a space (the scope is the space). */
export function spaceChipShown(scope: SpaceNavScope | null): boolean {
  return scope?.kind !== "workspace";
}

/**
 * The spaces the chip offers, from every space of the pod: a project's own
 * spaces in a project scope (with no pod-wide choice: nothing pod-wide is in
 * a project), every space otherwise, with the pod-wide choice when the place
 * can list it.
 */
export function spaceChipOptions(
  scope: SpaceNavScope | null,
  spaces: readonly { id: string; name: string }[],
  projectSpaces: ProjectSpaces,
  podWide: { offered: boolean; label: string }
): { id: string; label: string }[] {
  if (scope?.kind === "project") {
    const ids = Array.isArray(projectSpaces)
      ? (projectSpaces as readonly string[])
      : [];
    return spaces
      .filter((s) => ids.includes(s.id))
      .map((s) => ({ id: s.id, label: s.name }));
  }
  return [
    ...(podWide.offered ? [{ id: POD_WIDE_SPACE, label: podWide.label }] : []),
    ...spaces.map((s) => ({ id: s.id, label: s.name })),
  ];
}
