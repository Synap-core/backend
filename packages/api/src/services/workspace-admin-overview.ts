/**
 * `workspaces.adminOverview` — every space on the pod, as a CARD reads it
 * (founder, 6 Dec 2026, decision 8ec6b558: pod admin's "app store" grid of
 * Spaces; each card shows what the space is and what it is linked to).
 *
 * A pod-admin read: no membership floor (the caller is checked by
 * `podAdminProcedure`), the same reach `adminListAll` has. It is a SEPARATE
 * read from `adminListAll` on purpose: that one feeds five pickers and the
 * search modal, which must not pay the grouped entity count.
 *
 * Four independent queries, run together, whatever the number of spaces
 * (read-performance: no N+1, no whole JSONB in a list):
 *   1. the spaces, with ONLY the settings keys a card reads projected
 *      (`intent.label`, `identity`, `sourceRoles`, `defaultSources`);
 *   2. member counts, grouped;
 *   3. entity count, distinct kind count and last change, grouped, under THE
 *      listing rule (`listableEntityWhere`: probe and demo rows left out) and
 *      without soft-deleted rows, the same derivation `workspaces.stats` uses;
 *   4. the projects that USE each space (`project --uses--> workspace` links,
 *      the one project↔space usage edge).
 *
 * Source edges come from `settings.defaultSources`, the source of truth (the
 * `feeds` links are a placement optimisation that may lag it):
 * `readsFrom` = the spaces this one takes defaults from; `feeds` = the spaces
 * whose defaults point here.
 */

import {
  and,
  asc,
  db,
  desc,
  drizzleSql,
  entities,
  eq,
  isNull,
  links,
  listableEntityWhere,
  max,
  projects,
  workspaceMembers,
  workspaces,
  type WorkspaceSourceRole,
} from "@synap/database";
import { userVisibleWhere } from "../utils/user-visible-where.js";
import { entityReadVisibleWhere } from "../access/entity-read-floor.js";
import { visibleProjectsWhere } from "./projects/admin-list.js";
import {
  readVisualIdentity,
  type VisualIdentity,
} from "@synap-core/types/projects";

const SOURCE_ROLES: ReadonlySet<string> = new Set<WorkspaceSourceRole>([
  "provider",
  "consumer",
  "provider-consumer",
]);

export interface AdminSpaceLinkedProject {
  id: string;
  name: string;
  colorSlot: number | null;
}

export interface AdminSpaceOverview {
  id: string;
  name: string;
  description: string | null;
  /** `settings.intent.label` — the purpose word; null = none declared. */
  intentLabel: string | null;
  /** `settings.identity`, read (`readVisualIdentity`); `{}` = none chosen. */
  identity: VisualIdentity;
  workspaceType: string;
  systemSlug: string | null;
  archivedAt: string | null;
  createdAt: string;
  memberCount: number;
  /** Listable, live entities whose space this is. */
  entityCount: number;
  /** Distinct kinds (`entities.type`) among those entities. */
  kindCount: number;
  /** Latest `updated_at` among those entities; null = none. */
  lastActivityAt: string | null;
  /** Projects that use this space, oldest link first. */
  linkedProjects: AdminSpaceLinkedProject[];
  /** `settings.sourceRoles`: domain → role (no space ids in it). */
  sourceRoles: Record<string, WorkspaceSourceRole>;
  /** Space ids this space takes defaults from (`settings.defaultSources`). */
  readsFrom: string[];
  /** Space ids whose `settings.defaultSources` point at this space. */
  feeds: string[];
}

/**
 * The cards. With no viewer: every space (pod admin, `adminOverview`). With a
 * `viewer` (`workspaces.overview`, a pod member's grid, decision 8ec6b558):
 * only the spaces they may see (`userVisibleWhere`, the floor of
 * `workspaces.list`), entity counts of the entities they may read there
 * (`entityReadVisibleWhere`), the linked projects they may see
 * (`visibleProjectsWhere`) and source edges between visible spaces only.
 */
export async function readAdminSpaceOverview(viewer?: {
  userId: string;
}): Promise<AdminSpaceOverview[]> {
  const visibleSpace = viewer
    ? userVisibleWhere(workspaces.id, viewer.userId)
    : undefined;
  const [spaces, memberRows, entityRows, useRows] = await Promise.all([
    db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        description: workspaces.description,
        workspaceType: workspaces.workspaceType,
        systemSlug: workspaces.systemSlug,
        archivedAt: workspaces.archivedAt,
        createdAt: workspaces.createdAt,
        intentLabel: drizzleSql<
          string | null
        >`${workspaces.settings} -> 'intent' ->> 'label'`,
        identity: drizzleSql<unknown>`${workspaces.settings} -> 'identity'`,
        sourceRoles: drizzleSql<unknown>`${workspaces.settings} -> 'sourceRoles'`,
        defaultSources: drizzleSql<unknown>`${workspaces.settings} -> 'defaultSources'`,
      })
      .from(workspaces)
      .where(visibleSpace)
      .orderBy(desc(workspaces.createdAt)),
    db
      .select({
        workspaceId: workspaceMembers.workspaceId,
        count: drizzleSql<number>`count(*)::int`,
      })
      .from(workspaceMembers)
      .where(
        viewer
          ? userVisibleWhere(workspaceMembers.workspaceId, viewer.userId)
          : undefined
      )
      .groupBy(workspaceMembers.workspaceId),
    db
      .select({
        workspaceId: entities.workspaceId,
        count: drizzleSql<number>`count(*)::int`,
        kinds: drizzleSql<number>`count(distinct ${entities.type})::int`,
        lastActivityAt: max(entities.updatedAt),
      })
      .from(entities)
      .where(
        and(
          isNull(entities.deletedAt),
          listableEntityWhere(),
          viewer ? entityReadVisibleWhere(viewer.userId) : undefined
        )
      )
      .groupBy(entities.workspaceId),
    db
      .select({
        workspaceId: links.toId,
        projectId: projects.id,
        name: projects.name,
        colorSlot: projects.colorSlot,
      })
      .from(links)
      // `links.from_id` is text (polymorphic), `projects.id` uuid: the join
      // casts the uuid side, the pattern `listProjectsUsingWorkspaces` uses.
      .innerJoin(projects, eq(drizzleSql`${projects.id}::text`, links.fromId))
      .where(
        and(
          eq(links.fromType, "project"),
          eq(links.toType, "workspace"),
          eq(links.linkType, "uses"),
          viewer ? visibleProjectsWhere(viewer.userId) : undefined
        )
      )
      .orderBy(asc(links.createdAt), asc(links.id)),
  ]);

  const members = new Map(memberRows.map((r) => [r.workspaceId, r.count]));
  const stats = new Map(
    entityRows
      .filter((r) => r.workspaceId != null)
      .map((r) => [r.workspaceId as string, r])
  );
  const linked = new Map<string, AdminSpaceLinkedProject[]>();
  for (const row of useRows) {
    const list = linked.get(row.workspaceId) ?? [];
    if (!list.some((p) => p.id === row.projectId)) {
      list.push({
        id: row.projectId,
        name: row.name,
        colorSlot: row.colorSlot ?? null,
      });
    }
    linked.set(row.workspaceId, list);
  }

  const readsFrom = new Map<string, string[]>();
  const feeds = new Map<string, string[]>();
  // A viewer's edges stay between spaces they may see: a provider id they
  // may not see is never named on their card.
  const shown = new Set(spaces.map((s) => s.id));
  for (const space of spaces) {
    const providers = readDefaultSourceIds(space.defaultSources).filter(
      (id) => id !== space.id && (!viewer || shown.has(id))
    );
    readsFrom.set(space.id, providers);
    for (const provider of providers) {
      const list = feeds.get(provider) ?? [];
      if (!list.includes(space.id)) list.push(space.id);
      feeds.set(provider, list);
    }
  }

  return spaces.map((space) => {
    const s = stats.get(space.id);
    return {
      id: space.id,
      name: space.name,
      description: space.description ?? null,
      intentLabel:
        typeof space.intentLabel === "string" && space.intentLabel.trim()
          ? space.intentLabel
          : null,
      identity: readVisualIdentity(space.identity),
      workspaceType: space.workspaceType,
      systemSlug: space.systemSlug ?? null,
      archivedAt: toIso(space.archivedAt),
      createdAt: toIso(space.createdAt) ?? "",
      memberCount: members.get(space.id) ?? 0,
      entityCount: s?.count ?? 0,
      kindCount: s?.kinds ?? 0,
      lastActivityAt: toIso(s?.lastActivityAt),
      linkedProjects: linked.get(space.id) ?? [],
      sourceRoles: readSourceRoles(space.sourceRoles),
      readsFrom: readsFrom.get(space.id) ?? [],
      feeds: feeds.get(space.id) ?? [],
    };
  });
}

/** The distinct provider ids of a stored `defaultSources` map, in order. */
function readDefaultSourceIds(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const out: string[] = [];
  for (const source of Object.values(value as Record<string, unknown>)) {
    const id =
      source && typeof source === "object"
        ? (source as Record<string, unknown>).workspaceId
        : undefined;
    if (typeof id === "string" && id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** A stored `sourceRoles` map, keeping only the declared roles. */
function readSourceRoles(value: unknown): Record<string, WorkspaceSourceRole> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, WorkspaceSourceRole> = {};
  for (const [domain, role] of Object.entries(
    value as Record<string, unknown>
  )) {
    if (typeof role === "string" && SOURCE_ROLES.has(role)) {
      out[domain] = role as WorkspaceSourceRole;
    }
  }
  return out;
}

function toIso(value: unknown): string | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
