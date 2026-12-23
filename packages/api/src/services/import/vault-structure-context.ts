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
  getDb,
  getRequestGrant,
  profiles,
} from "@synap/database";
import { VAULT_VIEW_KEY_PREFIX } from "@synap-core/types/imports";
import type { EntityFilter } from "@synap-core/types/views";
import type { ExistingViewShape } from "../../import/vault-structure.js";
import { grantDeniedKey } from "../../utils/grant-write-check.js";
import { ownerPrivateVisibleWhere } from "../../utils/user-visible-where.js";
import { listWorkspacesUsedByProjects } from "../../utils/project-workspace.js";
import {
  projectsForImport,
  type ImportProjectCandidate,
} from "../../import/item-home.js";

export interface VaultStructureContext {
  existingProjects: Array<{ id: string; name: string }>;
  heldViewKeys: Set<string>;
  /** Every view the space holds, by what it shows (the twin check). */
  existingViews: ExistingViewShape[];
  withheld: { projects: string | null; views: string | null };
}

/** At most this many projects are read to match names against. */
const PROJECTS_READ_MAX = 500;
/** At most this many of the space's views are read for the twin check. */
const VIEWS_READ_MAX = 500;

export async function readVaultStructureContext(args: {
  userId: string;
  workspaceId: string | null;
}): Promise<VaultStructureContext> {
  const grant = getRequestGrant();
  const [projectDenied, viewDenied, projectRows, viewRows, shownRows] =
    await Promise.all([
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
      db
        .select({
          id: views.id,
          name: views.name,
          type: views.type,
          scopeProfileIds: views.scopeProfileIds,
          query: views.query,
        })
        .from(views)
        .where(
          and(
            args.workspaceId
              ? eq(views.workspaceId, args.workspaceId)
              : isNull(views.workspaceId),
            isNull(views.projectId)
          )
        )
        .limit(VIEWS_READ_MAX),
    ]);
  const profileIds = [
    ...new Set(shownRows.flatMap((v) => v.scopeProfileIds ?? [])),
  ];
  const slugRows =
    profileIds.length > 0
      ? await db
          .select({ id: profiles.id, slug: profiles.slug })
          .from(profiles)
          .where(inArray(profiles.id, profileIds))
      : [];
  const slugOf = new Map(slugRows.map((p) => [p.id, p.slug] as const));
  const existingViews: ExistingViewShape[] = shownRows.map((v) => {
    const q = v.query as { filters?: EntityFilter[] } | null;
    return {
      id: v.id,
      name: v.name,
      viewType: v.type,
      scopeProfileSlugs: (v.scopeProfileIds ?? []).flatMap((id) => {
        const slug = slugOf.get(id);
        return slug ? [slug] : [];
      }),
      filters: Array.isArray(q?.filters) ? q.filters : [],
    };
  });
  return {
    existingProjects: projectRows,
    existingViews,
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

/**
 * The pod's projects the structuring model may file a note into (its
 * `availableProjects` hint), each with the spaces it spans (its home space
 * and the spaces it uses). A run that names its space is offered only that
 * space's projects (`projectsForImport`); every pick is checked against its
 * note's space after the model (`fitProjectPick`). Newest first.
 */
export async function readProjectsForModel(
  userId: string,
  runWorkspaceId: string | null
): Promise<ImportProjectCandidate[]> {
  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      description: projects.description,
      workspaceId: projects.workspaceId,
    })
    .from(projects)
    .where(
      and(
        ownerPrivateVisibleWhere(projects.workspaceId, projects.userId, userId),
        eq(projects.status, "active")
      )
    )
    .orderBy(drizzleSql`${projects.createdAt} DESC`)
    .limit(PROJECTS_READ_MAX);
  const used = await listWorkspacesUsedByProjects(
    await getDb(),
    rows.map((p) => p.id),
    userId
  );
  return projectsForImport(
    rows.map((p) => ({
      id: p.id,
      name: p.name,
      ...(p.description ? { description: p.description } : {}),
      spaceIds: [
        ...new Set([
          ...(p.workspaceId ? [p.workspaceId] : []),
          ...(used.get(p.id) ?? []),
        ]),
      ],
    })),
    runWorkspaceId
  );
}
