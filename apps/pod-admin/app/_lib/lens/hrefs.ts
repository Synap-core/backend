/**
 * The ONE place a project's lens paths are written (founder, 21 Dec 2026,
 * design note 94361622 §5-6): a space seen through a project and a goal
 * inside it. The sidebar rows, the goals map's opens and the pages' own
 * breadcrumbs all build them here; the plain `/workspaces/<id>` (the whole
 * space) and `/open/track/<id>` (a link from outside) stay as they were.
 * Pure.
 */

const enc = encodeURIComponent;

/** A space as the project sees it: the project's part of that space. */
export function projectSpaceHref(projectId: string, spaceId: string): string {
  return `/projects/${enc(projectId)}/spaces/${enc(spaceId)}`;
}

/** A goal inside its project: a promise and its progress. */
export function projectGoalHref(projectId: string, goalId: string): string {
  return `/projects/${enc(projectId)}/goals/${enc(goalId)}`;
}
