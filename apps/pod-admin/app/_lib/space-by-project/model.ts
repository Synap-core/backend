/**
 * A space seen for ONE project, PURE: the projects its page offers. Each opens
 * the space as that project sees it (`projectSpaceHref`; founder, 30 Dec 2026:
 * one page for it, no filter on the space's own).
 *
 *   list     the projects HOMED in this space or USED by it (`projects.list`
 *            rows: `workspaceId`, `usedWorkspaceIds`), archived ones left out,
 *            by name. A project the pod would refuse for this space is never
 *            offered (the door answers 403 `FRAME_PROJECT_NOT_IN_SPACE`).
 */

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
