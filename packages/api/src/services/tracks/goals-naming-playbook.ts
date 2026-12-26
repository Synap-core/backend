/**
 * THE OPEN GOALS WHOSE OWN CHECKS NAME A PLAYBOOK, for one person: where a run
 * of it that names no goal could be filed.
 *
 * Nothing is guessed. A goal is listed only when all of this holds:
 *   - it is agreed, ready or active (a goal still only proposed, or paused,
 *     takes no work by itself), in an active project, and the person may WORK in it (a goal
 *     they cannot see, or only read, is never listed nor hinted at);
 *   - its template names this playbook for one of its checks (`movedByOf`), and
 *     at least one of those checks is still open;
 *   - it is not about another record than the run is.
 * Words, folders and past filings never count (decision of 4 August 2026).
 *
 * THROWS on a failed read: "none" is an answer, never a fallback.
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  drizzleSql,
  eq,
  getDb,
  inArray,
  isNotNull,
  or,
  playbooks,
  projects,
  projectTracks,
} from "@synap/database";
import type { Playbook, ProjectTrack } from "@synap/database/schema";
import type { TrackStatus } from "@synap-core/types/units";
import { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import { loadProjectSubjects } from "../../utils/project-subject.js";
import { openGoalCriteria } from "./goal-run-criteria.js";
import {
  movedByOf,
  playbookNamed,
  playbookTemplateNames,
  playbooksNamedWhere,
} from "./goal-moved-by.js";
import { goalStartedFrom } from "./goal-template.js";
import { loadTrackForWrite } from "./tracks-service.js";

/** The statuses in which a goal takes work nobody filed by hand. */
const TAKES_WORK = [
  "agreed",
  "ready",
  "active",
] as const satisfies readonly TrackStatus[];

export interface GoalNamingPlaybook {
  trackId: string;
  name: string;
  projectId: string;
  projectName: string;
  /** The project's own look, for its mark beside the name. */
  projectColorSlot: number | null;
  projectIcon: string | null;
  /** Its open checks that name the playbook. */
  criterionKeys: string[];
}

export async function goalsNamingPlaybook(input: {
  playbook: Pick<Playbook, "id" | "name">;
  userId: string;
  /** Only goals of this project. */
  projectId?: string | null;
  /** The record the run is about. */
  subjectId?: string | null;
}): Promise<GoalNamingPlaybook[]> {
  const { playbook, userId } = input;
  const scoped = scopedDb(AccessContext.from({ userId }));
  const goals = await scoped.findMany<ProjectTrack>(projectTracks, {
    where: and(
      inArray(projectTracks.status, [...TAKES_WORK]),
      or(
        isNotNull(projectTracks.playbookId),
        isNotNull(
          drizzleSql`${projectTracks.definitionSnapshot}->>'playbookId'`
        )
      ),
      input.projectId ? eq(projectTracks.projectId, input.projectId) : undefined
    ),
  });
  if (goals.length === 0) return [];
  // A template knows it by the name it gave, whatever its person calls it now.
  const own = await scoped.findFirst<Playbook>(playbooks, {
    where: eq(playbooks.id, playbook.id),
  });
  const names = own ? playbookTemplateNames(own) : [playbook.name];

  const templateIds = [
    ...new Set(goals.flatMap((g) => goalStartedFrom(g) ?? [])),
  ];
  const templates = new Map(
    (
      await scoped.findMany<Playbook>(playbooks, {
        where: inArray(playbooks.id, templateIds),
      })
    ).map((t) => [t.id, movedByOf(t.metadata)])
  );
  const naming = goals.flatMap((goal) => {
    const movedBy = templates.get(goalStartedFrom(goal) ?? "") ?? {};
    const keys = Object.keys(movedBy).filter((key) =>
      movedBy[key]!.some((name) => names.includes(name))
    );
    return keys.length > 0 ? [{ goal, keys, movedBy }] : [];
  });
  if (naming.length === 0) return [];

  const projectIds = [...new Set(naming.map((n) => n.goal.projectId))];
  const [projectRows, sameName, subjects] = await Promise.all([
    scoped.findMany<{
      id: string;
      name: string;
      workspaceId: string | null;
      colorSlot: number | null;
      icon: string | null;
    }>(projects, {
      where: and(
        inArray(projects.id, projectIds),
        eq(projects.status, "active")
      ),
      columns: {
        id: true,
        name: true,
        workspaceId: true,
        colorSlot: true,
        icon: true,
      },
    }),
    scoped.findMany<Playbook>(playbooks, {
      where: and(playbooksNamedWhere(names), eq(playbooks.status, "active")),
    }),
    loadProjectSubjects(await getDb(), projectIds, userId),
  ]);
  const projectOf = new Map(projectRows.map((p) => [p.id, p]));

  const found: GoalNamingPlaybook[] = [];
  for (const { goal, keys: named, movedBy } of naming) {
    const project = projectOf.get(goal.projectId);
    if (!project) continue;
    // The name must mean THIS playbook there, not a namesake.
    const keys = named.filter((key) =>
      movedBy[key]!.some(
        (name) =>
          names.includes(name) &&
          playbookNamed(sameName, name, project.workspaceId)?.id === playbook.id
      )
    );
    if (keys.length === 0) continue;
    const about = subjects.get(goal.projectId)?.entityId ?? null;
    if (about && input.subjectId && about !== input.subjectId) continue;
    const open = new Set((await openGoalCriteria(goal)).map((c) => c.key));
    const criterionKeys = keys.filter((key) => open.has(key));
    if (criterionKeys.length === 0) continue;
    if (!(await mayWorkIn(goal.id, userId))) continue;
    found.push({
      trackId: goal.id,
      name: goal.name,
      projectId: project.id,
      projectName: project.name,
      projectColorSlot: project.colorSlot,
      projectIcon: project.icon,
      criterionKeys,
    });
  }
  return found;
}

/** The goal write floor as a question: a refusal is `false`, a failed read throws. */
async function mayWorkIn(trackId: string, userId: string): Promise<boolean> {
  try {
    await loadTrackForWrite(trackId, { userId });
    return true;
  } catch (err) {
    if (
      err instanceof TRPCError &&
      (err.code === "FORBIDDEN" || err.code === "NOT_FOUND")
    )
      return false;
    throw err;
  }
}
