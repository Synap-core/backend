/**
 * Every surface attached to an object, in the caller's spaces: the pod
 * admin's "Attached surfaces" list (`surfaces.listAttached`, pod admins only).
 *
 * `surfaces.forObject` answers for ONE object; this answers "which objects
 * open on their own surface?" over the same store, the `links` edges
 * `<anchor> --attaches--> view | document | cell_instance` (`attach.ts`, the
 * one writer). Lean and paged:
 *
 *   1. one keyset page of edges (newest first, `limit + 1` to know a next
 *      page), narrowed by slot and by space (one, or a project's spaces);
 *   2. the names it shows, ONE grouped `IN (...)` read per table the page
 *      names (anchors by kind, surfaces by type, the people who attached),
 *      all at once: never one read per row.
 *
 * SCOPE: every registered table (links and the objects and surfaces it names)
 * is read through `scopedDb(access)`, so the list is the caller's: the spaces
 * they own or are a member of, plus pod-wide rows. An attachment in a space
 * the admin is not a member of is not listed, and a name the caller may not
 * read is `null`, like a gone one. The access layer has no pod-admin read mode
 * yet (finding 3dfff220): that mode is the path to the full pod-wide list; a
 * raw read here would hide a scoped read from the access guard.
 * `profiles`, `workspaces` and `users` are not access-scoped tables.
 *
 * A name that is `null` (an object or surface deleted, or not readable by the
 * caller) is never a dropped row: the edge is still listed. A table read that
 * fails fails the whole page (a failed read is never an empty list).
 */

import { db, and, eq, inArray, isNull, desc } from "@synap/database";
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
import type { AccessContext } from "../../access/context.js";
import { scopedDb } from "../../access/scoped-db.js";
import {
  decodeInstantCursor,
  encodeInstantCursor,
  INSTANT_CURSOR_FORMAT,
} from "../../utils/keyset-cursor.js";

/** The largest page one call answers. */
export const POD_ATTACHED_PAGE_MAX = 100;

export interface PodAttachedSurfaceRow {
  /** The `links` row: one attachment. */
  linkId: string;
  anchor: {
    kind: AnchorKind;
    id: string;
    /** null = the object is gone, or not readable by the caller. */
    title: string | null;
    /** An entity's kind slug; null for any other anchor kind. */
    entityKind: string | null;
  };
  surface: {
    type: AttachableSurfaceType;
    id: string;
    /** The body it draws as; null when the surface is gone or not readable. */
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
  /** One space; `null` = the pod-wide attachments (no space); omitted = all. */
  workspaceId?: string | null;
  /**
   * The spaces of a project lens (`projectLensSpaceIds`): only attachments
   * made in one of them; `[]` matches nothing. Unused with `workspaceId`.
   */
  workspaceIds?: readonly string[];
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

interface EdgeRow {
  id: string;
  fromType: string;
  fromId: string;
  toType: string;
  toId: string;
  metadata: unknown;
  workspaceId: string | null;
  createdBy: string | null;
  createdAt: Date;
  /** `created_at` at microsecond precision, for the keyset cursor. */
  cursorAt: string;
}

export async function listPodAttachedSurfaces(
  access: AccessContext,
  input: PodAttachedSurfacesInput
): Promise<PodAttachedSurfacesPage> {
  const limit = Math.max(1, Math.min(input.limit, POD_ATTACHED_PAGE_MAX));
  const after = input.cursor ? decodeInstantCursor(input.cursor) : null;
  const scoped = scopedDb(access);

  const edges = await scoped.findMany<EdgeRow>(links, {
    columns: {
      id: true,
      fromType: true,
      fromId: true,
      toType: true,
      toId: true,
      metadata: true,
      workspaceId: true,
      createdBy: true,
      createdAt: true,
    },
    extras: {
      cursorAt:
        drizzleSql<string>`to_char(${links.createdAt} at time zone 'UTC', ${INSTANT_CURSOR_FORMAT})`.as(
          "cursor_at"
        ),
    },
    where: and(
      eq(links.linkType, "attaches"),
      inArray(links.fromType, [...ANCHOR_KINDS]),
      inArray(links.toType, [...ATTACHABLE_SURFACE_TYPES]),
      input.slot
        ? drizzleSql`${links.metadata}->>'slot' = ${input.slot}`
        : undefined,
      input.workspaceId === null
        ? isNull(links.workspaceId)
        : input.workspaceId
          ? eq(links.workspaceId, input.workspaceId)
          : input.workspaceIds
            ? input.workspaceIds.length === 0
              ? drizzleSql`false`
              : inArray(links.workspaceId, [...input.workspaceIds])
            : undefined,
      after
        ? drizzleSql`(${links.createdAt}, ${links.id}) < (${after.at}::timestamptz, ${after.id}::uuid)`
        : undefined
    ),
    orderBy: [desc(links.createdAt), desc(links.id)],
    limit: limit + 1,
  });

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
    anchorDocumentNames,
    viewNames,
    documentNames,
    cellNames,
    people,
  ] = await Promise.all([
    readNames(anchorIds("entity"), async (ids) =>
      (
        await scoped.findMany<{
          id: string;
          title: string | null;
          type: string;
        }>(entities, {
          where: inArray(entities.id, ids),
          columns: { id: true, title: true, type: true },
        })
      ).map((r) => ({ id: r.id, title: r.title, extra: r.type }))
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
    readNames(anchorIds("project"), async (ids) =>
      (
        await scoped.findMany<{ id: string; name: string | null }>(projects, {
          where: inArray(projects.id, ids),
          columns: { id: true, name: true },
        })
      ).map((r) => ({ id: r.id, title: r.name }))
    ),
    readNames(anchorIds("track"), async (ids) =>
      (
        await scoped.findMany<{ id: string; name: string | null }>(
          projectTracks,
          {
            where: inArray(projectTracks.id, ids),
            columns: { id: true, name: true },
          }
        )
      ).map((r) => ({ id: r.id, title: r.name }))
    ),
    readNames(anchorIds("playbook"), async (ids) =>
      (
        await scoped.findMany<{ id: string; name: string | null }>(playbooks, {
          where: inArray(playbooks.id, ids),
          columns: { id: true, name: true },
        })
      ).map((r) => ({ id: r.id, title: r.name }))
    ),
    readNames(anchorIds("session"), async (ids) =>
      (
        await scoped.findMany<{ id: string; title: string | null }>(
          focusSessions,
          {
            where: inArray(focusSessions.id, ids),
            columns: { id: true, title: true },
          }
        )
      ).map((r) => ({ id: r.id, title: r.title }))
    ),
    // A document as an ANCHOR (its own look, Look picker slice 3).
    readNames(anchorIds("document"), async (ids) =>
      (
        await scoped.findMany<{ id: string; title: string | null }>(documents, {
          where: and(inArray(documents.id, ids), isNull(documents.deletedAt)),
          columns: { id: true, title: true },
        })
      ).map((r) => ({ id: r.id, title: r.title }))
    ),
    readNames(surfaceIds("view"), async (ids) =>
      (
        await scoped.findMany<{
          id: string;
          name: string | null;
          type: string;
        }>(views, {
          where: inArray(views.id, ids),
          columns: { id: true, name: true, type: true },
        })
      ).map((r) => ({ id: r.id, title: r.name, extra: r.type }))
    ),
    readNames(surfaceIds("document"), async (ids) =>
      (
        await scoped.findMany<{
          id: string;
          title: string | null;
          type: string | null;
        }>(documents, {
          where: inArray(documents.id, ids),
          columns: { id: true, title: true, type: true },
        })
      ).map((r) => ({ id: r.id, title: r.title, extra: r.type }))
    ),
    readNames(surfaceIds("cell_instance"), async (ids) =>
      (
        await scoped.findMany<{
          id: string;
          name: string | null;
          cellType: string;
        }>(cellInstances, {
          where: inArray(cellInstances.id, ids),
          columns: { id: true, name: true, cellType: true },
        })
      ).map((r) => ({ id: r.id, title: r.name, extra: r.cellType }))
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
    document: anchorDocumentNames,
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
        attachedAt: new Date(e.createdAt).toISOString(),
      },
    ];
  });

  const last = page[page.length - 1]!;
  return {
    rows,
    nextCursor: more
      ? encodeInstantCursor({ at: last.cursorAt, id: last.id })
      : null,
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
