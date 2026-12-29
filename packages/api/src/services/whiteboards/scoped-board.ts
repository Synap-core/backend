/**
 * The board of a place — the ONE resolver (plan "boards per place", S1;
 * founder, 22 Dec 2026). It finds, and by default makes, the canonical
 * scoped surface of a place: a `views` row marked `metadata.scopedSurface`,
 * unique per place through `views_scoped_surface_uniq_idx` (0166, per person
 * for the pod place since 0573).
 *
 * Doors (all call this, none keeps a copy): tRPC `views.resolveScopedSurface`
 * (the desktop app and the web canvas, which make the board on visit), Hub
 * `POST /api/hub/boards/resolve` (`create: false` looks and writes nothing),
 * and the place door by place (`placeOnBoard` with `place`: the first
 * placement makes the board).
 *
 * Places (`BoardPlace`, `@synap-core/types/whiteboard`):
 *  - pod: the caller's OWN board (one per person, never shared);
 *  - space: one board shared with the space's members (the lens floor);
 *  - project: one board shared with the project's members: made EXPOSED to
 *    the project (`exposed_at`), the read the view floor already grants
 *    project members (`exposedViewMemberWhere`);
 *  - junction (a space within a project): one board, the space's members.
 *
 * ACCESS (never wider than the place): the space must be readable
 * (`verifyPermission` read) and the project visible (`loadVisibleProject`, the
 * one single-project floor); MAKING the board needs the place's write floor
 * (`mayMakePlaceBoard`), a reader of a place with no board is told "none"; a project's existing board must also be readable
 * by the caller through the views floor (exposed to the project, read by its
 * members; 0573 exposed the boards made before). A key bound to one space reaches only that
 * space's places; a key's grant must permit `view.read` at the place: a
 * grant reading views only in named spaces reaches no place without a space
 * (the pod's or a project's own board), a pod-wide `view.read` reaches them.
 *
 * GOVERNANCE: making the empty board is a direct write (an empty container,
 * not content: "a place's board is infrastructure; its contents are
 * governed"), bounded by the calling key's grant (`grantWriteDenial`,
 * `view.create` in the place). What goes ON it goes through `placeOnBoard`'s
 * gate.
 */

import { randomUUID } from "node:crypto";
import { createLogger } from "@synap-core/core";
import {
  db,
  eq,
  and,
  isNull,
  views,
  documents,
  documentVersions,
  documentVersionIsDraft,
  getDb,
  ViewRepository,
  storedVersionValues,
  uploadDocumentVersionSnapshot,
  isUniqueViolation,
  verifyPermission,
  getRequestGrant,
} from "@synap/database";
import { storage } from "@synap/storage";
import { dispatchOwed, oweEvent } from "@synap/events";
import { commitEntityWrite } from "../entities/entity-fact.js";
import { getViewCategory } from "@synap-core/types";
import {
  boardPlaceOf,
  boardPlaceScope,
  type BoardPlace,
  type BoardResolveReply,
} from "@synap-core/types/whiteboard";
import { workspaceLensWhere } from "../../utils/user-visible-where.js";
import { viewReadableWhere } from "../../utils/view-visibility.js";
import { loadVisibleProject } from "../projects/load-visible-project.js";
import { permits } from "@synap/governance-policy/grants";
import { grantWriteDenial } from "../../utils/grant-write-check.js";
import {
  PROJECT_WRITE_ROLES,
  holdsProjectRole,
} from "../../utils/project-board.js";

const logger = createLogger({ module: "scoped-board" });

type ViewRow = typeof views.$inferSelect;

/** Why a place's board could not be resolved. */
export type ScopedBoardFailure = "forbidden" | "not_found" | "conflict";

export class ScopedBoardError extends Error {
  constructor(
    readonly reason: ScopedBoardFailure,
    message: string
  ) {
    super(message);
    this.name = "ScopedBoardError";
  }
  get status(): 403 | 404 | 409 {
    return this.reason === "forbidden"
      ? 403
      : this.reason === "not_found"
        ? 404
        : 409;
  }
}

export interface ResolveScopedSurfaceInput {
  /** The person the board is resolved for (owner of a pod board). */
  userId: string;
  /** `whiteboard` for a board; the desktop app also resolves `home` / `bento`. */
  type: string;
  place: BoardPlace;
  /** Legacy desktop session surface (`metadata.sessionId`); boards pass none. */
  sessionId?: string | null;
  /** Default true: make the surface when the place has none. */
  create?: boolean;
  /** A key bound to one space reaches only that space's places. */
  confinedWorkspaceId?: string | null;
}

export type ResolvedScopedSurface = {
  view: ViewRow;
  status: "resolved" | "created";
};
export type ScopedSurfaceLookup =
  ResolvedScopedSurface | { view: null; status: "none" };

const isScopedSurface = (m: unknown) =>
  (m as Record<string, unknown> | null)?.scopedSurface === true;
const metaSessionId = (m: unknown) =>
  (m as Record<string, unknown> | null)?.sessionId ?? null;

/**
 * The place a view is the board of, or null when it is not a place's board (an
 * ordinary whiteboard, a Home, a desktop session surface): the inverse of the
 * resolver's find, for a door that holds the view. Access is the caller's job:
 * pass only a row it has read through its own floor.
 */
export function boardPlaceOfView(
  view: Pick<ViewRow, "type" | "metadata" | "workspaceId" | "projectId">
): BoardPlace | null {
  return view.type === "whiteboard" &&
    isScopedSurface(view.metadata) &&
    metaSessionId(view.metadata) === null
    ? boardPlaceOf(view)
    : null;
}

/**
 * May the caller (and the key it calls with) read this place? Throws if not.
 * Answers the place's project (when it names one) for the write check below.
 */
async function assertPlaceReadable(
  userId: string,
  place: BoardPlace,
  confinedWorkspaceId: string | null | undefined
): Promise<{ workspaceId: string | null } | null> {
  const { workspaceId, projectId } = boardPlaceScope(place);
  if (confinedWorkspaceId && workspaceId !== confinedWorkspaceId) {
    throw new ScopedBoardError(
      "forbidden",
      `This key is confined to workspace ${confinedWorkspaceId}: it reaches only the boards of that space.`
    );
  }
  // The key's grant must READ views at this place (`view.read`, the
  // permission `GET /views` and `/whiteboards/:id/state` read boards with).
  // Asked of that one permission, never of the spaces the grant's OTHER
  // scopes name: an app holds pod-wide reads beside writes pinned to the
  // spaces the person picked, and its pinned writes must not hide the pod's
  // or a project's board its pod-wide `view.read` reads (chat app, 25 Dec
  // 2026: "Permission needed" after every consent). Making the board is
  // bounded separately (`grantWriteDenial`, `view.create` in the place).
  const grant = getRequestGrant();
  if (
    grant &&
    !grant.scopes.some((scope) =>
      permits(scope, {
        subject: "view",
        action: "read",
        workspaceId,
        projectIds: projectId ? [projectId] : null,
      })
    )
  ) {
    throw new ScopedBoardError(
      "forbidden",
      workspaceId
        ? "This key's grant does not read views in that space, so it cannot reach its board."
        : "This key's grant reads views only in the spaces it names: it cannot reach a board outside them (the pod's or a project's own board)."
    );
  }
  if (workspaceId) {
    const perm = await verifyPermission({
      db,
      userId,
      workspace: { id: workspaceId },
      requiredPermission: "read",
    });
    if (!perm.allowed) {
      throw new ScopedBoardError(
        "forbidden",
        perm.reason ?? "Insufficient permissions"
      );
    }
  }
  if (projectId) {
    const project = await loadVisibleProject(db, projectId, userId);
    if (!project) {
      throw new ScopedBoardError(
        "not_found",
        "Project not found or inaccessible."
      );
    }
    return project;
  }
  return null;
}

/**
 * May the caller MAKE this place's board? Reading a place is not enough to
 * write a row into it (review of #2474, principled default): a space or
 * junction needs the space's write floor; a project or junction needs the
 * project's: a writing role in it (`PROJECT_WRITE_ROLES`, its owner
 * included), or the project's own write floor (a writer of the space it is
 * filed in; a pod-personal project is visible to its owner only, so a caller
 * who sees it may write it). The pod place is the caller's own.
 */
async function mayMakePlaceBoard(
  userId: string,
  place: BoardPlace,
  project: { workspaceId: string | null } | null
): Promise<boolean> {
  const { workspaceId, projectId } = boardPlaceScope(place);
  const writesSpace = async (id: string) =>
    (
      await verifyPermission({
        db,
        userId,
        workspace: { id },
        requiredPermission: "write",
      })
    ).allowed;
  if (workspaceId && !(await writesSpace(workspaceId))) return false;
  if (projectId && project) {
    if (await holdsProjectRole(userId, projectId, PROJECT_WRITE_ROLES)) {
      return true;
    }
    return project.workspaceId ? writesSpace(project.workspaceId) : true;
  }
  return true;
}

/**
 * The place's predicate on `views`: the scope columns exactly, the lens floor
 * for a space, the owner for the pod place. A forged scope never reaches
 * another place's surface.
 */
function placeWhere(userId: string, type: string, place: BoardPlace) {
  const { workspaceId, projectId } = boardPlaceScope(place);
  return and(
    eq(views.type, type),
    workspaceId
      ? and(
          eq(views.workspaceId, workspaceId),
          workspaceLensWhere(views.workspaceId, userId, workspaceId)
        )
      : isNull(views.workspaceId),
    projectId ? eq(views.projectId, projectId) : isNull(views.projectId),
    // Only the pod place is per person; a project's board is shared.
    !workspaceId && !projectId ? eq(views.userId, userId) : undefined
  );
}

/**
 * Find the place's surface; make it when there is none, `create` is not
 * false and the caller may write the place (`mayMakePlaceBoard`). Otherwise
 * it writes nothing and answers `status: none`.
 */
export async function resolveScopedSurface(
  input: ResolveScopedSurfaceInput
): Promise<ScopedSurfaceLookup> {
  const { userId, type, place } = input;
  const sessionId = input.sessionId ?? null;
  const project = await assertPlaceReadable(
    userId,
    place,
    input.confinedWorkspaceId
  );
  const { workspaceId, projectId } = boardPlaceScope(place);

  // Held in a const so the post-conflict re-read uses the EXACT same predicate.
  const scopeWhere = placeWhere(userId, type, place);
  // Session lives in metadata, not a column, so it is filtered in JS.
  const findCanonicalSurface = async () => {
    const candidates = await db.query.views.findMany({ where: scopeWhere });
    return (
      candidates.find(
        (v) =>
          isScopedSurface(v.metadata) && metaSessionId(v.metadata) === sessionId
      ) ?? null
    );
  };

  // A project's own board is found whoever made it; it is the caller's only
  // when the views floor lets them read it (exposed to the project and they
  // are a member, or they made it). Never hand back an id the caller cannot
  // open: they could not make their own either (the index holds one).
  const readable = async (view: ViewRow): Promise<ViewRow> => {
    if (place.kind !== "project") return view;
    const row = await db.query.views.findFirst({
      where: and(eq(views.id, view.id), viewReadableWhere(userId, undefined)),
      columns: { id: true },
    });
    if (!row) {
      throw new ScopedBoardError(
        "forbidden",
        "This project's board is shared with the project's members, and you are not one of them."
      );
    }
    return view;
  };

  const existing = await findCanonicalSurface();
  if (existing) return { view: await readable(existing), status: "resolved" };
  if (input.create === false) return { view: null, status: "none" };
  // A reader of the place whose place has no board yet is told so, as a
  // look would tell them: making it is a writer's act.
  if (!(await mayMakePlaceBoard(userId, place, project))) {
    return { view: null, status: "none" };
  }

  // The key's grant bounds the make: a key may make a place's board only
  // where it may make a view (no grant, a person: nothing to bound).
  const denied = await grantWriteDenial({
    subjectType: "view",
    action: "create",
    workspaceId,
    projectId,
  });
  if (denied) throw new ScopedBoardError("forbidden", denied);

  // None found — CREATE the canonical surface for this place.
  const category = getViewCategory(type);
  const viewId = randomUUID();

  // Canvas surfaces (whiteboard, mindmap) need a document for Yjs + MinIO +
  // versioning; a yjsRoomId is derived from it. Structured/bento surfaces
  // store config directly in views.config.
  let docId: string | null = null;
  if (category === "canvas") {
    const contentStr = JSON.stringify({});
    const contentBuffer = Buffer.from(contentStr, "utf-8");
    const storageKey = storage.buildPath(userId, type, viewId, "json");
    const uploadResult = await storage.upload(storageKey, contentBuffer, {
      contentType: "application/json",
    });

    docId = randomUUID();
    const versionId = randomUUID();
    const snapshot = await uploadDocumentVersionSnapshot({
      userId,
      documentId: docId,
      versionId,
      documentType: type,
      mimeType: "application/json",
      content: contentStr,
    });

    const [doc] = await db
      .insert(documents)
      .values({
        id: docId,
        userId,
        workspaceId: workspaceId ?? undefined,
        type,
        title: type,
        storageUrl: uploadResult.url,
        storageKey: uploadResult.path,
        size: uploadResult.size,
        mimeType: "application/json",
        currentVersion: 1,
        lastSavedVersion: 1,
      })
      .returning();

    await db.insert(documentVersions).values({
      id: versionId,
      documentId: doc.id,
      version: 1,
      ...storedVersionValues(snapshot),
      author: "user",
      authorId: userId,
      message: "Initial version",
    });
  }

  const yjsRoomId = docId ? `whiteboard-${docId}` : undefined;
  // A project's own board is shared with the project's members: made exposed
  // to it, the read the view floor already grants them.
  const exposed = place.kind === "project";

  try {
    // The board and its `view.create` fact commit together; the echo is the
    // fact's one events row. A racing insert that loses rolls both back.
    const fact = {
      id: randomUUID(),
      at: new Date(),
      workspaceId: workspaceId ?? null,
      sessionId: sessionId ?? null,
    };
    const committed = await commitEntityWrite(
      await getDb(),
      async (tx, events) => {
        const row = await new ViewRepository(tx as never, events).create(
          {
            id: viewId,
            type,
            name: type,
            documentId: docId,
            yjsRoomId,
            workspaceId,
            projectId,
            ...(exposed ? { exposedAt: new Date(), exposedBy: userId } : {}),
            userId,
            config: {},
            metadata: {
              scopedSurface: true,
              createdBy: userId,
              ...(sessionId ? { sessionId } : {}),
            },
          },
          userId,
          fact
        );
        const owed = await oweEvent(tx as never, {
          id: fact.id,
          at: fact.at,
          subjectType: "view",
          action: "create",
          subjectId: row.id,
          userId,
          sessionId: fact.sessionId,
          workspaceId: workspaceId ?? null,
          data: { id: row.id, type, name: type },
          delivery: "full",
        });
        return { row, owed };
      }
    );
    await committed.afterCommit();
    await dispatchOwed(committed.result.owed);
    const createdView = committed.result.row;
    return { view: createdView as ViewRow, status: "created" };
  } catch (err) {
    // Two concurrent resolvers can both pass the find above and race the
    // insert; `views_scoped_surface_uniq_idx` guarantees only one wins. The
    // loser CONVERGES on the winner's board, never a raw unique violation.
    if (!isUniqueViolation(err)) throw err;

    // Best-effort: reap the loser's orphaned canvas document + version so the
    // race leaves no stray rows (the storage object is left; harmless).
    if (docId) {
      // Drafts only: a release cannot be deleted while its document exists
      // (0533); the document delete below cascades to any.
      await db
        .delete(documentVersions)
        .where(
          and(eq(documentVersions.documentId, docId), documentVersionIsDraft())
        )
        .catch((reapErr: unknown) =>
          logger.warn(
            { err: reapErr, docId },
            "resolveScopedSurface: failed to reap orphan documentVersions"
          )
        );
      await db
        .delete(documents)
        .where(eq(documents.id, docId))
        .catch((reapErr: unknown) =>
          logger.warn(
            { err: reapErr, docId },
            "resolveScopedSurface: failed to reap orphan document"
          )
        );
    }

    const winner = await findCanonicalSurface();
    if (winner) return { view: await readable(winner), status: "resolved" };
    // The winner exists (the index refused us) but this caller's find does
    // not see it: a desktop session surface (`metadata.sessionId`) shares its
    // place's key, since the index ignores metadata.
    throw new ScopedBoardError(
      "conflict",
      "The canonical surface for this place already exists but is not visible to you."
    );
  }
}

/** The board of a place, as the Hub resolve door and the SDK answer it. */
export async function resolveBoardOfPlace(input: {
  userId: string;
  place: BoardPlace;
  create?: boolean;
  confinedWorkspaceId?: string | null;
}): Promise<BoardResolveReply> {
  const found = await resolveScopedSurface({
    userId: input.userId,
    type: "whiteboard",
    place: input.place,
    create: input.create ?? true,
    confinedWorkspaceId: input.confinedWorkspaceId,
  });
  return boardResolveReply(found, input.place);
}

/** A lookup as the resolve door answers it (`BoardResolveReply`). */
export function boardResolveReply(
  found: ScopedSurfaceLookup,
  place: BoardPlace
): BoardResolveReply {
  return {
    viewId: found.view?.id ?? null,
    documentId: found.view?.documentId ?? null,
    title: found.view?.name ?? null,
    created: found.status === "created",
    place,
  };
}
