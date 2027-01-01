/**
 * WHERE A SESSION COUNTS: the leaf `session-counted-spaces.ts` and the grant
 * write check both read (the rule itself is documented there). It imports
 * nothing of the write check, so neither of the two waits on the other while
 * it loads.
 */

import {
  and,
  asc,
  db,
  eq,
  PROJECT_REACH_RUNGS,
  readWorkspacePlacementRung,
} from "@synap/database";
import { links, projects } from "@synap/database/schema";

/** The three columns of a session the rule reads. */
export interface SessionPlace {
  workspaceId: string | null;
  projectId: string | null;
  /** Its `metadata`: the placement stamp says whether the ladder placed it. */
  metadata: unknown;
}

/** Did a rung that stands in for "no space" place this session (D2 a)? */
export function sessionKeepsProjectReach(metadata: unknown): boolean {
  const rung = readWorkspacePlacementRung(metadata);
  return rung !== null && PROJECT_REACH_RUNGS.includes(rung);
}

/**
 * The project whose spaces this session counts in beyond its own (a
 * project-only session, or one that keeps its project's reach), else null.
 */
export function reachProjectId(session: SessionPlace): string | null {
  return session.projectId &&
    (!session.workspaceId || sessionKeepsProjectReach(session.metadata))
    ? session.projectId
    : null;
}

/**
 * The `uses` edges of a project (the typed shape `listWorkspacesUsedByProjects`
 * reads). Built on call, never at module load: a suite that mocks the database
 * barrel still loads every door that imports this module.
 */
export const usesEdge = () =>
  and(
    eq(links.fromType, "project"),
    eq(links.toType, "workspace"),
    eq(links.linkType, "uses")
  );

/**
 * The spaces a project counts in: its home first, then every space it uses,
 * oldest edge first. No visibility floor: this is where a session COUNTS, and
 * a grant only ever narrows what its holder's own floor already reads.
 */
export async function projectCountedSpaceIds(
  projectId: string
): Promise<string[]> {
  const [home] = await db
    .select({ workspaceId: projects.workspaceId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  // A project that is not there counts nowhere, whatever edge outlived it.
  if (!home) return [];
  const used = await db
    .select({ workspaceId: links.toId })
    .from(links)
    .where(and(usesEdge(), eq(links.fromId, projectId)))
    .orderBy(asc(links.createdAt), asc(links.id));
  const out: string[] = [];
  for (const id of [home.workspaceId, ...used.map((u) => u.workspaceId)]) {
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** The spaces a session counts in (see the module doc). */
export async function sessionCountedSpaceIds(
  session: SessionPlace
): Promise<string[]> {
  const own = session.workspaceId ? [session.workspaceId] : [];
  const projectId = reachProjectId(session);
  if (!projectId) return own;
  const spaces = await projectCountedSpaceIds(projectId);
  return [...own, ...spaces.filter((id) => !own.includes(id))];
}
