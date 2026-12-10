/**
 * The project filter of a space's Home, PURE (founder, 9 Dec 2026): which
 * projects the menu lists, which one the URL names, and when the filter
 * applies at all. The page and its tests read it.
 *
 *   list     the projects HOMED in this space or USED by it (`projects.list`
 *            rows: `workspaceId`, `usedWorkspaceIds`), archived ones left out,
 *            by name. A project the pod would refuse for this space is never
 *            offered (the door answers 403 `FRAME_PROJECT_NOT_IN_SPACE`).
 *   url      `?project=<id>`, like `?tab=`; an id that is not in the list (a
 *            stale link, a project of another space) is no filter.
 *   applies  only when the Home is a cell on the Home tab: a view or a page
 *            has no frame reads to narrow.
 */

/** The `?project=` query parameter. */
export const PROJECT_PARAM = "project";

/** The fields of a `projects.list` row this reads. */
export interface ProjectRow {
  id: string;
  name: string | null;
  status?: string | null;
  workspaceId?: string | null;
  usedWorkspaceIds?: readonly string[] | null;
}

export interface SpaceProject {
  id: string;
  name: string;
}

/** The projects homed in or used by `spaceId`, by name, archived left out. */
export function spaceProjects(
  rows: readonly ProjectRow[],
  spaceId: string
): SpaceProject[] {
  return rows
    .filter(
      (p) =>
        p.status !== "archived" &&
        (p.workspaceId === spaceId ||
          (p.usedWorkspaceIds ?? []).includes(spaceId))
    )
    .map((p) => ({ id: p.id, name: p.name?.trim() || p.id }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The project `?project=` names, when it is one of the list; else none. */
export function selectedProject(
  raw: string | null | undefined,
  projects: readonly SpaceProject[]
): SpaceProject | null {
  if (!raw) return null;
  return projects.find((p) => p.id === raw) ?? null;
}

/** Set (or clear, with null) the filter in a copy of the page's params. */
export function withProjectParam(
  params: URLSearchParams,
  id: string | null
): void {
  if (id) params.set(PROJECT_PARAM, id);
  else params.delete(PROJECT_PARAM);
}

/**
 * Whether the filter applies to what the page shows: the Home tab, with a
 * cell drawing it. `homeState` is `HomeState["state"]`.
 */
export function filterApplies(tab: string, homeStateName: string): boolean {
  return tab === "home" && homeStateName === "cell";
}

/** What the menu is, from the `projects.list` read. */
export type ProjectsRead =
  | { state: "loading" }
  | { state: "failed"; retry: () => void }
  | { state: "ready"; projects: SpaceProject[] };

/**
 * The read's answer: a FAILED read is `failed` (an error with Retry), never
 * an empty list; only an answered read is `ready`.
 */
export function projectsRead(
  query: {
    isLoading: boolean;
    isError: boolean;
    data?: { items?: readonly ProjectRow[] } | null;
    refetch: () => unknown;
  },
  spaceId: string
): ProjectsRead {
  if (query.isError) {
    return { state: "failed", retry: () => void query.refetch() };
  }
  if (query.isLoading || !query.data) return { state: "loading" };
  return {
    state: "ready",
    projects: spaceProjects(query.data.items ?? [], spaceId),
  };
}
