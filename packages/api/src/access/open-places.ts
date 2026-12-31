/**
 * WHICH PLACES SOMEBODY MAY OPEN, for a page about people that names where they
 * hold a role: a space or a project is named to a reader who may open it, by
 * the usual read rules, and to nobody else, a pod's owner included.
 */
import { and, db, inArray } from "@synap/database";
import { projects, workspaces } from "@synap/database/schema";
import { visibleProjectsWhere } from "../services/projects/admin-list.js";
import { userVisibleWhere } from "../utils/user-visible-where.js";

/** Of these spaces and projects, the ids `readerId` may open. */
export async function placesOpenTo(
  readerId: string,
  asked: { spaceIds?: readonly string[]; projectIds?: readonly string[] }
): Promise<Set<string>> {
  const spaceIds = [...new Set(asked.spaceIds)];
  const projectIds = [...new Set(asked.projectIds)];
  const [spaces, inProjects] = await Promise.all([
    spaceIds.length === 0
      ? []
      : db
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(
            and(
              inArray(workspaces.id, spaceIds),
              userVisibleWhere(workspaces.id, readerId)
            )
          ),
    projectIds.length === 0
      ? []
      : db
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              inArray(projects.id, projectIds),
              visibleProjectsWhere(readerId)
            )
          ),
  ]);
  return new Set([...spaces, ...inProjects].map((r) => r.id));
}
