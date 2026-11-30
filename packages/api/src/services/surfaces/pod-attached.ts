/**
 * Every surface attached to an object, across the pod: the pod admin's
 * "Attached surfaces" list (`surfaces.listAttached`, pod admins only).
 *
 * `surfaces.forObject` answers for ONE object; this answers "which objects
 * open on their own surface, pod-wide?" over the same store, the `links`
 * edges `<anchor> --attaches--> view | document | cell_instance`
 * (`attach.ts`, the one writer). Lean and paged:
 *
 *   1. one keyset page of edges (newest first, `limit + 1` to know a next
 *      page), narrowed by slot and by space;
 *   2. the names it shows, ONE grouped `IN (...)` read per table the page
 *      names (anchors by kind, surfaces by type, the people who attached),
 *      all at once: never one read per row.
 *
 * Pod-admin altitude, like `entities.adminList`: the reads are pod-wide. A
 * name that is not there any more (a deleted object or surface) is `null`,
 * never a dropped row: the edge is still on the graph and the admin can see
 * it. A table read that fails fails the whole page (a failed read is never an
 * empty list).
 */

import { db, and, eq, inArray, desc } from "@synap/database";
import {
  cellInstances,
  documents,
  entities,
  focusSessions,
  links,
  playbooks,
  profiles,
  projectTracks,
  projects,
  users,
  views,
  workspaces,
} from "@synap/database/schema";
import { sql as drizzleSql } from "drizzle-orm";
import {
  ANCHOR_KINDS,
  ATTACHABLE_SURFACE_TYPES,
  type AnchorKind,
  type AttachableSurfaceType,
  type AttachmentMeta,
  type SurfaceBody,
} from "@synap-core/types/surfaces";
import { isLikelyUUID } from "@synap-core/types/proposals";

/** The largest page one call answers. */
export const POD_ATTACHED_PAGE_MAX = 100;

export interface PodAttachedSurfaceRow {
  /** The `links` row: one attachment. */
  linkId: string;
  anchor: {
    kind: AnchorKind;
    id: string;
    /** null = the object is gone (or was never readable by id). */
    title: string | null;
    /** An entity's kind slug; null for any other anchor kind. */
    entityKind: string | null;
  };
  surface: {
    type: AttachableSurfaceType;
    id: string;
    /** The body it draws as; null when the surface is gone. */
    body: SurfaceBody | null;
    /** The attachment's own label, else the surface's title; null = gone. */
    title: string | null;
  };
  /** The renderer slot it fills (`detail`, `card`, …); null = an extra screen. */
  slot: string | null;
  workspaceId: string | null;
  attachedBy: { id: string; name: string | null } | null;
  attachedAt: string;
}

export interface PodAttachedSurfacesPage {
  rows: PodAttachedSurfaceRow[];
  /** Pass back as `cursor` for the next page; null = this was the last. */
  nextCursor: string | null;
}

export interface PodAttachedSurfacesInput {
  limit: number;
  cursor?: string | null;
  slot?: string | null;
  workspaceId?: string | null;
}

/** `<createdAt ISO>|<link id>`, base64url: opaque to the caller. */
export function encodeAttachedCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`).toString("base64url");
}

export function decodeAttachedCursor(
  cursor: string
): { createdAt: Date; id: string } | null {
  const raw = Buffer.from(cursor, "base64url").toString("utf8");
  const bar = raw.indexOf("|");
  if (bar < 0) return null;
  const createdAt = new Date(raw.slice(0, bar));
  const id = raw.slice(bar + 1);
  if (Number.isNaN(createdAt.getTime()) || !isLikelyUUID(id)) return null;
  return { createdAt, id };
}

const isAnchorKind = (v: string): v is AnchorKind =>
  (ANCHOR_KINDS as readonly string[]).includes(v);
const isSurfaceType = (v: string): v is AttachableSurfaceType =>
  (ATTACHABLE_SURFACE_TYPES as readonly string[]).includes(v);

/** Ids of one kind on the page, uuid-shaped only (`links` ids are text). */
function idsWhere<T>(rows: readonly T[], pick: (r: T) => string | null) {
  return [
    ...new Set(
      rows.map(pick).filter((v): v is string => !!v && isLikelyUUID(v))
    ),
  ];
}

type Named = { id: string; title: string | null; extra?: string | null };

/** One grouped read, or nothing when the page names no id of it. */
async function readNames(
  ids: string[],
  read: (ids: string[]) => Promise<Named[]>
): Promise<Map<string, Named>> {
  if (ids.length === 0) return new Map();
  const rows = await read(ids);
  return new Map(rows.map((r) => [r.id, r]));
}

export async function listPodAttachedSurfaces(
  input: PodAttachedSurfacesInput
): Promise<PodAttachedSurfacesPage> {
  const limit = Math.max(1, Math.min(input.limit, POD_ATTACHED_PAGE_MAX));
  const after = input.cursor ? decodeAttachedCursor(input.cursor) : null;

  const edges = await db
    .select({
      id: links.id,
      fromType: links.fromType,
      fromId: links.fromId,
      toType: links.toType,
      toId: links.toId,
      metadata: links.metadata,
      workspaceId: links.workspaceId,
      createdBy: links.createdBy,
      createdAt: links.createdAt,
    })
    .from(links)
    .where(
      and(
        eq(links.linkType, "attaches"),
        inArray(links.fromType, [...ANCHOR_KINDS]),
        inArray(links.toType, [...ATTACHABLE_SURFACE_TYPES]),
        input.slot
          ? drizzleSql`${links.metadata}->>'slot' = ${input.slot}`
          : undefined,
        input.workspaceId
          ? eq(links.workspaceId, input.workspaceId)
          : undefined,
        after
          ? drizzleSql`(${links.createdAt}, ${links.id}) < (${after.createdAt.toISOString()}::timestamptz, ${after.id}::uuid)`
          : undefined
      )
    )
    .orderBy(desc(links.createdAt), desc(links.id))
    .limit(limit + 1);

  const more = edges.length > limit;
  const page = more ? edges.slice(0, limit) : edges;
  if (page.length === 0) return { rows: [], nextCursor: null };

  const anchorIds = (kind: AnchorKind) =>
    idsWhere(page, (e) => (e.fromType === kind ? e.fromId : null));
  const surfaceIds = (type: AttachableSurfaceType) =>
    idsWhere(page, (e) => (e.toType === type ? e.toId : null));

  // Every name the page shows, one grouped read per table, all at once.
  const [
    entityNames,
    profileNames,
    workspaceNames,
    projectNames,
    trackNames,
    playbookNames,
    sessionNames,
    viewNames,
    documentNames,
    cellNames,
    people,
  ] = await Promise.all([
    readNames(anchorIds("entity"), (ids) =>
      db
        .select({
          id: entities.id,
          title: entities.title,
          extra: entities.type,
        })
        .from(entities)
        .where(inArray(entities.id, ids))
    ),
    readNames(anchorIds("profile"), (ids) =>
      db
        .select({ id: profiles.id, title: profiles.displayName })
        .from(profiles)
        .where(inArray(profiles.id, ids))
    ),
    readNames(anchorIds("workspace"), (ids) =>
      db
        .select({ id: workspaces.id, title: workspaces.name })
        .from(workspaces)
        .where(inArray(workspaces.id, ids))
    ),
    readNames(anchorIds("project"), (ids) =>
      db
        .select({ id: projects.id, title: projects.name })
        .from(projects)
        .where(inArray(projects.id, ids))
    ),
    readNames(anchorIds("track"), (ids) =>
      db
        .select({ id: projectTracks.id, title: projectTracks.name })
        .from(projectTracks)
        .where(inArray(projectTracks.id, ids))
    ),
    readNames(anchorIds("playbook"), (ids) =>
      db
        .select({ id: playbooks.id, title: playbooks.name })
        .from(playbooks)
        .where(inArray(playbooks.id, ids))
    ),
    readNames(anchorIds("session"), (ids) =>
      db
        .select({ id: focusSessions.id, title: focusSessions.title })
        .from(focusSessions)
        .where(inArray(focusSessions.id, ids))
    ),
    readNames(surfaceIds("view"), (ids) =>
      db
        .select({ id: views.id, title: views.name, extra: views.type })
        .from(views)
        .where(inArray(views.id, ids))
    ),
    readNames(surfaceIds("document"), (ids) =>
      db
        .select({
          id: documents.id,
          title: documents.title,
          extra: documents.type,
        })
        .from(documents)
        .where(inArray(documents.id, ids))
    ),
    readNames(surfaceIds("cell_instance"), (ids) =>
      db
        .select({
          id: cellInstances.id,
          title: cellInstances.name,
          extra: cellInstances.cellType,
        })
        .from(cellInstances)
        .where(inArray(cellInstances.id, ids))
    ),
    readNames(
      idsWhere(page, (e) => e.createdBy),
      (ids) =>
        db
          .select({ id: users.id, title: users.name })
          .from(users)
          .where(inArray(users.id, ids))
    ),
  ]);

  const anchorNames: Record<AnchorKind, Map<string, Named>> = {
    entity: entityNames,
    profile: profileNames,
    workspace: workspaceNames,
    project: projectNames,
    track: trackNames,
    playbook: playbookNames,
    session: sessionNames,
  };

  const rows = page.flatMap((e): PodAttachedSurfaceRow[] => {
    if (!isAnchorKind(e.fromType) || !isSurfaceType(e.toType)) return [];
    const meta = (e.metadata ?? {}) as Partial<AttachmentMeta>;
    const label =
      typeof meta.label === "string" && meta.label ? meta.label : null;
    const anchor = anchorNames[e.fromType].get(e.fromId);
    const surface = surfaceOf(e.toType, e.toId, {
      view: viewNames,
      document: documentNames,
      cell_instance: cellNames,
    });
    const person = e.createdBy ? people.get(e.createdBy) : undefined;
    return [
      {
        linkId: e.id,
        anchor: {
          kind: e.fromType,
          id: e.fromId,
          title: anchor ? (anchor.title ?? "") : null,
          entityKind:
            e.fromType === "entity" && anchor ? (anchor.extra ?? null) : null,
        },
        surface: {
          type: e.toType,
          id: e.toId,
          body: surface?.body ?? null,
          title: surface ? (label ?? surface.title) : null,
        },
        slot: typeof meta.slot === "string" && meta.slot ? meta.slot : null,
        workspaceId: e.workspaceId,
        attachedBy: e.createdBy
          ? { id: e.createdBy, name: person?.title ?? null }
          : null,
        attachedAt: e.createdAt.toISOString(),
      },
    ];
  });

  const last = page[page.length - 1]!;
  return {
    rows,
    nextCursor: more ? encodeAttachedCursor(last.createdAt, last.id) : null,
  };
}

/** The body a stored surface draws as, the way `readAttachedSurfaces` says it. */
function surfaceOf(
  type: AttachableSurfaceType,
  id: string,
  names: Record<AttachableSurfaceType, Map<string, Named>>
): { body: SurfaceBody; title: string } | null {
  const row = names[type].get(id);
  if (!row) return null;
  if (type === "view") {
    const body: SurfaceBody =
      row.extra === "bento"
        ? "bento"
        : row.extra === "whiteboard"
          ? "whiteboard"
          : "view";
    return { body, title: row.title ?? "" };
  }
  if (type === "document") {
    return {
      body: row.extra === "html" ? "html" : "document",
      title: row.title ?? "",
    };
  }
  return { body: "cell", title: row.title || row.extra || "" };
}
