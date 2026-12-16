/**
 * What `planVaultStructure` (`import/vault-structure.ts`) needs from the pod,
 * read once per import: the projects the importer sees (a same-name one is
 * reused, never twinned), the import view keys the space already holds (a
 * re-import proposes none of them again), and whether the calling key may
 * propose a project or a view at all (a key that may not still imports its
 * notes; the review says what was held back and why).
 */
import {
  db,
  and,
  eq,
  inArray,
  isNull,
  drizzleSql,
  projects,
  views,
  getRequestGrant,
} from "@synap/database";
import { VAULT_VIEW_KEY_PREFIX } from "@synap-core/types/imports";
import { grantDeniedKey } from "../../utils/grant-write-check.js";
import { ownerPrivateVisibleWhere } from "../../utils/user-visible-where.js";

export interface VaultStructureContext {
  existingProjects: Array<{ id: string; name: string }>;
  heldViewKeys: Set<string>;
  withheld: { projects: string | null; views: string | null };
}

/** At most this many projects are read to match names against. */
const PROJECTS_READ_MAX = 500;

export async function readVaultStructureContext(args: {
  userId: string;
  workspaceId: string | null;
}): Promise<VaultStructureContext> {
  const grant = getRequestGrant();
  const [projectDenied, viewDenied, projectRows, viewRows] = await Promise.all(
    [
      grant
        ? grantDeniedKey(
            { subjectType: "project", action: "create", workspaceId: null },
            grant
          )
        : Promise.resolve(null),
      grant
        ? grantDeniedKey(
            {
              subjectType: "view",
              action: "create",
              workspaceId: args.workspaceId,
            },
            grant
          )
        : Promise.resolve(null),
      db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(
          and(
            ownerPrivateVisibleWhere(
              projects.workspaceId,
              projects.userId,
              args.userId
            ),
            eq(projects.status, "active")
          )
        )
        .limit(PROJECTS_READ_MAX),
      db
        .select({
          key: drizzleSql<string>`${views.metadata} ->> 'importKey'`,
        })
        .from(views)
        .where(
          and(
            args.workspaceId
              ? inArray(views.workspaceId, [args.workspaceId])
              : isNull(views.workspaceId),
            drizzleSql`${views.metadata} ->> 'importKey' LIKE ${`${VAULT_VIEW_KEY_PREFIX}%`}`
          )
        ),
    ]
  );
  return {
    existingProjects: projectRows,
    heldViewKeys: new Set(
      viewRows.flatMap((r) => (typeof r.key === "string" ? [r.key] : []))
    ),
    withheld: {
      projects: projectDenied
        ? "This key may not make a project, so no folder is proposed as one."
        : null,
      views: viewDenied
        ? "This key may not make a view in this space, so no list is proposed."
        : null,
    },
  };
}

/** Projects sent to the structuring model (the prompt stays small). */
const PROJECTS_FOR_MODEL_MAX = 20;

/**
 * The pod's projects the structuring model may file a note into (its
 * `availableProjects` hint): the importer's active projects, newest first.
 */
export async function readProjectsForModel(
  userId: string
): Promise<Array<{ id: string; name: string; description?: string }>> {
  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
    })
    .from(projects)
    .where(
      and(
        ownerPrivateVisibleWhere(projects.workspaceId, projects.userId, userId),
        eq(projects.status, "active")
      )
    )
    .orderBy(drizzleSql`${projects.createdAt} DESC`)
    .limit(PROJECTS_FOR_MODEL_MAX);
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    ...(p.description ? { description: p.description } : {}),
  }));
}
