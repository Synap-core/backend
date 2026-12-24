/**
 * Projects as an "app store" grid (founder, 6 Dec 2026, decision 8ec6b558):
 * each card says what the project is (its mark, status, main goal, how far
 * its goals are) and what it is linked to (the spaces it uses). PURE: the
 * `projects.adminList` rows in, filtered cards out, tested at the seam.
 *
 * The one filter ("Status") reads its values FROM the data: the statuses the
 * pod's projects actually hold, each with its count. "All" is every project
 * that is not archived; archived ones are a value of their own.
 */

export const ARCHIVED_PROJECT_STATUS = "archived";

/** The fields of a `projects.adminList` row the grid reads. */
export interface ProjectCardLike {
  id: string;
  name: string;
  description: string | null;
  status: string;
  phase: string | null;
  colorSlot: number | null;
  icon: string | null;
  sample: boolean;
  targetDate: string | null;
  mainGoal: { id: string; name: string } | null;
  openGoalCount: number;
  goalCount: number;
  usedWorkspaces: ReadonlyArray<{ id: string; name: string }>;
  /**
   * Where the project stands across its pillars (the spaces it uses), or
   * that the pod could not read it. Absent on a pod that does not send it.
   */
  rootHealth?:
    { pillarsMoving: number; pillarsTotal: number } | { status: "unavailable" };
}

/** What a card says about the project's pillars. */
export type PillarsMark =
  | { state: "omit" }
  | { state: "failed" }
  | { state: "counted"; moving: number; total: number };

/**
 * A project with no pillar says nothing (the card's spaces already show
 * none); a failed read says so, never "0 of N"; a pod that sends no health
 * draws nothing.
 */
export function pillarsMark(
  rootHealth: ProjectCardLike["rootHealth"]
): PillarsMark {
  if (!rootHealth) return { state: "omit" };
  if ("status" in rootHealth) return { state: "failed" };
  if (rootHealth.pillarsTotal <= 0) return { state: "omit" };
  return {
    state: "counted",
    moving: rootHealth.pillarsMoving,
    total: rootHealth.pillarsTotal,
  };
}

export function projectMatches(
  p: Pick<ProjectCardLike, "status">,
  status: string | null
): boolean {
  if (status === null) return p.status !== ARCHIVED_PROJECT_STATUS;
  return p.status === status;
}

export function filterProjects(
  projects: readonly ProjectCardLike[],
  status: string | null
): ProjectCardLike[] {
  return projects.filter((p) => projectMatches(p, status));
}

/**
 * The status filter's values, from the data, in first-seen order (the read is
 * newest first), with their counts; `all` = not archived.
 */
export function projectStatusValues(projects: readonly ProjectCardLike[]): {
  all: number;
  values: Array<{ status: string; count: number }>;
} {
  const counts = new Map<string, number>();
  let all = 0;
  for (const p of projects) {
    counts.set(p.status, (counts.get(p.status) ?? 0) + 1);
    if (projectMatches(p, null)) all += 1;
  }
  return {
    all,
    values: [...counts].map(([status, count]) => ({ status, count })),
  };
}

/** A status from the URL, kept only when some project holds it. */
export function projectStatusOf(
  raw: string | null,
  projects: readonly ProjectCardLike[]
): string | null {
  return raw && projects.some((p) => p.status === raw) ? raw : null;
}

/**
 * How far the project's goals are: the share no longer live (done or
 * dropped) of every goal it holds. `null` when it holds none: no bar is drawn
 * for a project with nothing to measure, never a bar at 0.
 */
export function goalProgress(
  p: Pick<ProjectCardLike, "openGoalCount" | "goalCount">
): { closed: number; total: number; value: number } | null {
  if (p.goalCount <= 0) return null;
  const closed = Math.max(0, p.goalCount - p.openGoalCount);
  return { closed, total: p.goalCount, value: closed / p.goalCount };
}
