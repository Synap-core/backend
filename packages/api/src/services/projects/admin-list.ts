/**
 * `projects.adminList` — every project on the pod, as a CARD reads it
 * (founder, 6 Dec 2026, decision 8ec6b558: pod admin's "app store" grid of
 * Projects; each card shows what the project is and what it is linked to).
 *
 * `projects.list` returns only the caller's own projects; this is the pod-wide
 * twin for a pod admin (checked by `podAdminProcedure`), with no membership
 * floor. tRPC only: the Hub has no admin twin for projects (its admin reads
 * are pod-admin pages, which speak tRPC).
 *
 * Four independent queries, run together, whatever the number of projects
 * (read-performance: no N+1, no whole JSONB in a list):
 *   1. the projects with their main goal's name (a left join on the
 *      `main_goal_id` pointer, uuid to uuid);
 *   2. goal counts per project, grouped: total, and open = LIVE
 *      (`LIVE_PROJECT_TRACK_STATUSES`, the one live set);
 *   3. the spaces each project USES (`project --uses--> workspace` links,
 *      the one project↔space usage edge), oldest link first, as `get` does;
 *   4. the goals that advance a space, for every listed project at once
 *      (`readRootHealthGoals`): each card's `rootHealth` (how many of its
 *      pillars are moving) is derived from them and from (3), never read
 *      once per project. When (4) fails, the cards are still answered and
 *      each `rootHealth` says `unavailable`, never "0 of N".
 */

import {
  and,
  asc,
  db,
  desc,
  drizzleSql,
  eq,
  inArray,
  links,
  LIVE_PROJECT_TRACK_STATUSES,
  or,
  projects,
  projectTracks,
  workspaces,
  type SQL,
} from "@synap/database";
import {
  ownerPrivateVisibleWhere,
  userVisibleWhere,
} from "../../utils/user-visible-where.js";
import { projectMemberBranch } from "../../access/project-visibility.js";
import type { ProjectRootHealth } from "@synap-core/types/units";
import { createLogger } from "@synap-core/core";
import {
  PILLARS_UNAVAILABLE,
  readRootHealthGoals,
  rootHealthOfPillars,
} from "./pillar-health.js";

const logger = createLogger({ module: "projects-admin-list" });

export interface AdminProjectRef {
  id: string;
  name: string;
}

export interface AdminProjectCard {
  id: string;
  name: string;
  description: string | null;
  status: string;
  phase: string | null;
  colorSlot: number | null;
  icon: string | null;
  sample: boolean;
  targetDate: string | null;
  /** The project's home space; null = pod-personal. */
  workspaceId: string | null;
  /** Owner (user id). */
  userId: string;
  createdAt: string;
  /** The named main goal; null = none named. */
  mainGoal: AdminProjectRef | null;
  /** Live goals (proposed, agreed, ready, active, paused). */
  openGoalCount: number;
  goalCount: number;
  /** Spaces this project uses, oldest link first. */
  usedWorkspaces: AdminProjectRef[];
  /**
   * Where the project stands across its pillars (the spaces in
   * `usedWorkspaces`): the worst pillar, and how many are moving. The same
   * rule as `projects.get`'s `rootHealth`, over the spaces and goals this
   * list shows. `{ status: "unavailable" }` = the goals were not read.
   */
  rootHealth: ProjectRootHealth | typeof PILLARS_UNAVAILABLE;
}

const LIVE_STATUSES_SQL = drizzleSql.join(
  LIVE_PROJECT_TRACK_STATUSES.map((status) => drizzleSql`${status}`),
  drizzleSql`, `
);

/**
 * The projects a person may see in a list: `projects.list`'s floor (owner,
 * or a member of its space, for a pod-personal project its owner only), or a
 * project they are a member of (Sites W2 member branch).
 */
export function visibleProjectsWhere(userId: string): SQL {
  return or(
    ownerPrivateVisibleWhere(projects.workspaceId, projects.userId, userId),
    projectMemberBranch(userId, undefined)
  )!;
}

/**
 * The cards. With no viewer: every project (pod admin). With a `viewer`
 * (`projects.cards`, a pod member's grid, decision 8ec6b558): only the
 * projects they may see (`visibleProjectsWhere`), and of the spaces each
 * uses only the ones they may see (`userVisibleWhere`). Goal counts are
 * counts of the visible project's own goals.
 */
export async function readAdminProjectList(viewer?: {
  userId: string;
}): Promise<AdminProjectCard[]> {
  const visibleProjectIds = viewer
    ? db
        .select({ id: projects.id })
        .from(projects)
        .where(visibleProjectsWhere(viewer.userId))
    : undefined;
  const [rows, goalRows, useRows, healthGoals] = await Promise.all([
    db
      .select({
        id: projects.id,
        name: projects.name,
        description: projects.description,
        status: projects.status,
        phase: projects.phase,
        colorSlot: projects.colorSlot,
        icon: projects.icon,
        sample: projects.sample,
        targetDate: projects.targetDate,
        workspaceId: projects.workspaceId,
        userId: projects.userId,
        createdAt: projects.createdAt,
        mainGoalId: projectTracks.id,
        mainGoalName: projectTracks.name,
      })
      .from(projects)
      .leftJoin(projectTracks, eq(projectTracks.id, projects.mainGoalId))
      .where(viewer ? visibleProjectsWhere(viewer.userId) : undefined)
      .orderBy(desc(projects.createdAt)),
    db
      .select({
        projectId: projectTracks.projectId,
        total: drizzleSql<number>`count(*)::int`,
        open: drizzleSql<number>`(count(*) filter (where ${projectTracks.status} in (${LIVE_STATUSES_SQL})))::int`,
      })
      .from(projectTracks)
      .where(
        viewer
          ? inArray(
              projectTracks.projectId,
              db
                .select({ id: projects.id })
                .from(projects)
                .where(visibleProjectsWhere(viewer.userId))
            )
          : undefined
      )
      .groupBy(projectTracks.projectId),
    db
      .select({
        projectId: links.fromId,
        workspaceId: workspaces.id,
        name: workspaces.name,
      })
      .from(links)
      // `links.to_id` is text (polymorphic), `workspaces.id` uuid: the join
      // casts the uuid side, the pattern `listWorkspacesUsedByProjects` uses.
      .innerJoin(workspaces, eq(drizzleSql`${workspaces.id}::text`, links.toId))
      .where(
        and(
          eq(links.fromType, "project"),
          eq(links.toType, "workspace"),
          eq(links.linkType, "uses"),
          viewer ? userVisibleWhere(workspaces.id, viewer.userId) : undefined
        )
      )
      .orderBy(asc(links.createdAt), asc(links.id)),
    readRootHealthGoals({
      viewer,
      projectsWhere: visibleProjectIds
        ? inArray(projectTracks.projectId, visibleProjectIds)
        : undefined,
    }).catch((err: unknown) => {
      logger.warn({ err }, "card root health NOT read — unavailable");
      return PILLARS_UNAVAILABLE;
    }),
  ]);

  const goals = new Map(goalRows.map((r) => [r.projectId, r]));
  const used = new Map<string, AdminProjectRef[]>();
  for (const row of useRows) {
    const list = used.get(row.projectId) ?? [];
    if (!list.some((w) => w.id === row.workspaceId)) {
      list.push({ id: row.workspaceId, name: row.name });
    }
    used.set(row.projectId, list);
  }

  return rows.map((p) => {
    const g = goals.get(p.id);
    return {
      id: p.id,
      name: p.name,
      description: p.description ?? null,
      status: p.status,
      phase: p.phase ?? null,
      colorSlot: p.colorSlot ?? null,
      icon: p.icon ?? null,
      sample: p.sample,
      targetDate: toIso(p.targetDate),
      workspaceId: p.workspaceId ?? null,
      userId: p.userId,
      createdAt: toIso(p.createdAt) ?? "",
      mainGoal:
        p.mainGoalId && p.mainGoalName
          ? { id: p.mainGoalId, name: p.mainGoalName }
          : null,
      openGoalCount: g?.open ?? 0,
      goalCount: g?.total ?? 0,
      usedWorkspaces: used.get(p.id) ?? [],
      rootHealth:
        healthGoals instanceof Map
          ? rootHealthOfPillars(
              (used.get(p.id) ?? []).map((w) => w.id),
              healthGoals.get(p.id) ?? []
            )
          : healthGoals,
    };
  });
}

function toIso(value: unknown): string | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
