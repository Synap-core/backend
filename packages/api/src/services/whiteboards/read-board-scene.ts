/**
 * readBoardScene — the ONE governed read of a whiteboard's content.
 *
 * Doors: Hub `GET /api/hub/whiteboards/:viewId/scene` and MCP
 * `synap_read_board` call this function and nothing else.
 *
 * Floor: the realtime room's own (`resolveDocumentRoomAccess`, the predicate
 * `@synap/realtime` uses to admit a socket into `whiteboard-<documentId>`):
 * `read` or `edit` reads the board, `none` is a 404. A reader of this door can
 * therefore never see more than joining the room would show them. A key bound
 * to a space reads only that space's boards.
 *
 * Source: the live Y.Doc when the room is open (realtime bridge
 * `GET /yjs/:roomId/state`, BRIDGE_SECRET-gated, 404 = room not open), else the
 * stored file at `documents.storageKey` (written by the room every ~10 s, so it
 * lags an open room; that is why the live doc answers first). A board that was
 * never saved has no file: an empty scene, `source: "new"`.
 *
 * A failed read is an ERROR with a reason code (`BoardSceneReadError`), never
 * an empty board: the bridge down, a stored file that cannot be fetched or
 * parsed. `views.get` folds a failed read into `{}`; this door does not.
 */

import * as Y from "yjs";
import { db, documents, eq, views } from "@synap/database";
import { storage } from "@synap/storage";
import { isStorageObjectNotFound } from "@synap/storage/interface";
import { createLogger } from "@synap-core/core";
import {
  boardRoomId,
  boardStoreMapName,
  boardWithoutRecordCopies,
  readStoredBoardBody,
  type BoardLayoutReport,
} from "@synap-core/types/whiteboard";
import type { YjsRoomStateReply } from "@synap/events/realtime-schemas";
import { resolveDocumentRoomAccess } from "../../utils/document-edit-access.js";
import { bridgeRequestHeaders } from "../../utils/chat-realtime-broadcast.js";
import { layoutOfScene } from "./board-layout.js";
import {
  boardContentVersion,
  buildBoardScene,
  windowBoardScene,
  type BoardSceneWindow,
  type BoardSceneWindowed,
} from "./board-scene.js";

const logger = createLogger({ module: "read-board-scene" });

/** How long the live read may take before it is a failure (ms). */
export const BOARD_LIVE_READ_TIMEOUT_MS = 5_000;

/**
 * Why a board could not be read. A MACHINE code (the door maps it to an HTTP
 * status and the agent reads it); never "empty".
 */
export const BOARD_SCENE_FAILURES = {
  /** No such view, or the caller may not see it (no existence oracle). */
  not_found: 404,
  /** The view is not a whiteboard. */
  not_a_board: 400,
  /** The whiteboard has no content document (never initialised). */
  not_initialized: 409,
  /** The realtime server could not be asked whether the room is open. */
  live_unavailable: 503,
  /** The room answered, but its state could not be decoded. */
  live_unreadable: 502,
  /** The stored file could not be fetched from object storage. */
  stored_unavailable: 503,
  /** The stored file was fetched but is not a tldraw store. */
  stored_unreadable: 502,
} as const;
export type BoardSceneFailure = keyof typeof BOARD_SCENE_FAILURES;

export class BoardSceneReadError extends Error {
  readonly status: (typeof BOARD_SCENE_FAILURES)[BoardSceneFailure];
  constructor(
    readonly reason: BoardSceneFailure,
    message: string
  ) {
    super(message);
    this.name = "BoardSceneReadError";
    this.status = BOARD_SCENE_FAILURES[reason];
  }
}

export interface BoardSceneRead {
  viewId: string;
  documentId: string;
  workspaceId: string | null;
  title: string | null;
  /**
   * `live` = the open room's Y.Doc; `stored` = the saved file (an open room
   * would have answered first); `new` = never saved, empty by fact.
   */
  source: "live" | "stored" | "new";
  /** ISO time the content is true as of (now for live, last save for stored). */
  asOf: string;
  /** Whether the caller may also edit the board (the room floor's answer). */
  access: "read" | "edit";
  /**
   * The version of everything the board holds as read (`boardContentVersion`):
   * pass it to `synap_update_view_content` as `baseContentVersion`; a board
   * changed since is refused there, never overwritten.
   */
  contentVersion: string;
  /** A stored body in the pre-JSON `yjs:<base64>` form. */
  legacyFormat?: true;
  scene: BoardSceneWindowed;
  /**
   * The layout faults of the WHOLE board (or of the section asked for with
   * `window.frameId`), whatever page of shapes `scene` holds.
   */
  layout: BoardLayoutReport;
}

export interface ReadBoardSceneInput {
  viewId: string;
  /** The person the read is for (the key's linked user). */
  userId: string;
  /** A key bound to one space reads only that space's boards. */
  confinedWorkspaceId?: string | null;
  /** Read one frame and/or one page of shapes (`windowBoardScene`). */
  window?: BoardSceneWindow;
}

/** A tldraw store with no record at all (not even its document or page). */
function isEmptyStore(records: unknown): boolean {
  return (
    typeof records !== "object" ||
    records === null ||
    Object.keys(records).length === 0
  );
}

function realtimeUrl(): string {
  return process.env.REALTIME_URL || "http://localhost:4001";
}

/** The records of a Y.Doc's tldraw map, from an encoded update. */
function recordsFromYjsUpdate(update: Uint8Array, documentId: string): unknown {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    // Yjs keeps what it cannot place and says nothing: a part is missing.
    if (doc.store.pendingStructs || doc.store.pendingDs)
      throw new Error("the editor state is incomplete");
    return doc.getMap(boardStoreMapName(documentId)).toJSON();
  } finally {
    doc.destroy();
  }
}

/**
 * The live room's records, or `null` when the room is not open (404). Any
 * other answer is a failure, never "not open": a closed bridge must not read
 * as a closed room, because the stored file lags an open one.
 */
export async function readLiveRecords(
  roomId: string,
  documentId: string
): Promise<unknown | null> {
  let res: Response;
  try {
    res = await fetch(
      `${realtimeUrl()}/yjs/${encodeURIComponent(roomId)}/state`,
      {
        headers: bridgeRequestHeaders(),
        signal: AbortSignal.timeout(BOARD_LIVE_READ_TIMEOUT_MS),
      }
    );
  } catch (err) {
    logger.warn({ err, roomId }, "board live read: realtime unreachable");
    throw new BoardSceneReadError(
      "live_unavailable",
      "The realtime server did not answer, so whether the board is open is unknown. Retry shortly."
    );
  }
  if (res.status === 404) {
    // "Room not open" only when the bridge says so for THIS room
    // (`handleYjsGetState` answers `{ error, roomId }`). Any other 404 (a
    // realtime server without the route, a proxy) is not a closed room: the
    // stored file would be read while an open room holds newer content.
    const body = (await res.json().catch(() => null)) as {
      roomId?: unknown;
    } | null;
    if (body && body.roomId === roomId) return null;
    logger.warn({ roomId }, "board live read: unexpected 404 from realtime");
    throw new BoardSceneReadError(
      "live_unavailable",
      "The realtime server answered 404 without naming the board's room, so whether the board is open is unknown."
    );
  }
  if (!res.ok) {
    logger.warn({ status: res.status, roomId }, "board live read refused");
    throw new BoardSceneReadError(
      "live_unavailable",
      `The realtime server answered ${res.status} for the board's room. Retry shortly.`
    );
  }
  let body: Partial<YjsRoomStateReply>;
  let records: unknown;
  try {
    body = (await res.json()) as Partial<YjsRoomStateReply>;
    if (typeof body.state !== "string") throw new Error("no state");
    records = recordsFromYjsUpdate(
      new Uint8Array(Buffer.from(body.state, "base64")),
      documentId
    );
  } catch (err) {
    logger.warn({ err, roomId }, "board live read: undecodable state");
    throw new BoardSceneReadError(
      "live_unreadable",
      "The open board's state could not be decoded."
    );
  }
  // The realtime server flagged the room as failed to load the saved board
  // (its own flag, never a Y.Doc key): the live map is not the board.
  if (body.loadFailed === true) {
    throw new BoardSceneReadError(
      "live_unreadable",
      `The board is open but failed to load its saved content: ${body.loadError ?? "unknown error."} Retry once everyone has left the board, or reopen it.`
    );
  }
  return records;
}

/**
 * The stored file's records, whether it was the legacy `yjs:` form, and
 * whether the key names no object at all (a board never saved: empty, as the
 * realtime server opens it).
 */
async function readStoredRecords(
  storageKey: string,
  documentId: string
): Promise<{ records: unknown; legacy: boolean; missing?: true }> {
  let body: string;
  try {
    body = (await storage.downloadBuffer(storageKey)).toString("utf-8");
  } catch (err) {
    if (isStorageObjectNotFound(err)) {
      return { records: {}, legacy: false, missing: true };
    }
    logger.warn({ err, documentId }, "board stored read failed");
    throw new BoardSceneReadError(
      "stored_unavailable",
      "The board's saved file could not be fetched from storage. Retry shortly."
    );
  }
  try {
    // Same two forms the realtime server loads (`yjs-server.ts` bindState).
    if (body.startsWith("yjs:")) {
      return {
        records: recordsFromYjsUpdate(
          new Uint8Array(Buffer.from(body.slice(4), "base64")),
          documentId
        ),
        legacy: true,
      };
    }
    const { records } = readStoredBoardBody(JSON.parse(body));
    return { records, legacy: false };
  } catch (err) {
    logger.warn({ err, documentId }, "board stored file unreadable");
    throw new BoardSceneReadError(
      "stored_unreadable",
      "The board's saved file is not a readable board."
    );
  }
}

/** A board the caller may at least read: its view row and room. */
export interface ResolvedBoard {
  view: typeof views.$inferSelect;
  documentId: string;
  /** The realtime room (`whiteboard-<documentId>` unless the row names one). */
  roomId: string;
  /** The room floor's answer for the caller. */
  access: "read" | "edit";
}

/**
 * The board a caller names, on the room's own floor
 * (`resolveDocumentRoomAccess`): `none` (or another space for a confined key)
 * is `not_found`, never an existence oracle. Shared by the read and place
 * doors so both see exactly the same boards.
 */
export async function resolveBoardView(input: {
  viewId: string;
  userId: string;
  confinedWorkspaceId?: string | null;
}): Promise<ResolvedBoard> {
  const notFound = () =>
    new BoardSceneReadError(
      "not_found",
      "Board not found (or you cannot see it). List boards with synap_list_views."
    );

  const view = await db.query.views.findFirst({
    where: eq(views.id, input.viewId),
  });
  if (!view) throw notFound();
  if (
    input.confinedWorkspaceId &&
    view.workspaceId !== input.confinedWorkspaceId
  )
    throw notFound();

  if (!view.documentId) {
    // Say "not initialised" only to someone who may see the view.
    const { assertViewAccess } = await import("../../routers/views.js");
    try {
      await assertViewAccess(view, input.userId, "read");
    } catch {
      throw notFound();
    }
    throw new BoardSceneReadError(
      "not_initialized",
      "This view has no content document, so it holds no board."
    );
  }
  const documentId = view.documentId;

  // The room floor: the same predicate that admits a socket to the room.
  const access = await resolveDocumentRoomAccess(input.userId, documentId);
  if (access === "none") throw notFound();

  if (view.type !== "whiteboard") {
    throw new BoardSceneReadError(
      "not_a_board",
      `This view is a ${view.type}, not a whiteboard.`
    );
  }
  return {
    view,
    documentId,
    roomId: view.yjsRoomId ?? boardRoomId(documentId),
    access,
  };
}

/** A board's records (id → tldraw record) and where they were read from. */
export interface BoardRecordsRead {
  records: Record<string, unknown>;
  source: "live" | "stored" | "new";
  asOf: string;
  legacyFormat?: true;
}

/**
 * The board's records: the open room's live doc first, else the stored file,
 * else nothing (never saved). A failed read throws, never answers empty.
 */
export async function loadBoardRecords(
  roomId: string,
  documentId: string
): Promise<BoardRecordsRead> {
  const asOfLive = new Date().toISOString();
  const live = await readLiveRecords(roomId, documentId);
  const loadDoc = () =>
    db.query.documents.findFirst({
      where: eq(documents.id, documentId),
      columns: { storageKey: true, updatedAt: true, createdAt: true },
    });
  if (live !== null) {
    // An open room whose map is EMPTY may be a room that failed to load its
    // saved content (the realtime server logs a failed load and serves the
    // room empty). Empty is only an answer when the saved file is empty too.
    if (isEmptyStore(live)) {
      const doc = await loadDoc();
      if (doc?.storageKey) {
        const stored = await readStoredRecords(doc.storageKey, documentId);
        if (!isEmptyStore(stored.records)) {
          throw new BoardSceneReadError(
            "live_unreadable",
            "The board is open but has not loaded its saved content (its live copy is empty, its saved file is not). Retry shortly, or reopen the board."
          );
        }
      }
    }
    return {
      records: asRecordMap(live),
      source: "live",
      asOf: asOfLive,
    };
  }

  const doc = await loadDoc();
  if (!doc) {
    throw new BoardSceneReadError(
      "not_found",
      "Board not found (or you cannot see it). List boards with synap_list_views."
    );
  }
  const stored = doc.storageKey
    ? await readStoredRecords(doc.storageKey, documentId)
    : null;
  if (!stored || stored.missing) {
    // Never saved (no key, or a key that names no object yet): the realtime
    // server starts such a room empty too.
    return { records: {}, source: "new", asOf: doc.createdAt.toISOString() };
  }
  return {
    records: asRecordMap(stored.records),
    source: "stored",
    asOf: doc.updatedAt.toISOString(),
    ...(stored.legacy ? { legacyFormat: true as const } : {}),
  };
}

/** The same records from the open room or an older file: one content version. */
function asRecordMap(records: unknown): Record<string, unknown> {
  return typeof records === "object" &&
    records !== null &&
    !Array.isArray(records)
    ? boardWithoutRecordCopies(records as Record<string, unknown>)
    : {};
}

export async function readBoardScene(
  input: ReadBoardSceneInput
): Promise<BoardSceneRead> {
  const board = await resolveBoardView(input);
  const read = await loadBoardRecords(board.roomId, board.documentId);
  const scene = buildBoardScene(read.records);
  return {
    viewId: board.view.id,
    documentId: board.documentId,
    workspaceId: board.view.workspaceId ?? null,
    title: board.view.name ?? null,
    access: board.access,
    contentVersion: boardContentVersion(read.records),
    source: read.source,
    asOf: read.asOf,
    ...(read.legacyFormat ? { legacyFormat: true as const } : {}),
    scene: windowBoardScene(scene, input.window ?? {}),
    layout: layoutOfScene(scene, input.window?.frameId),
  };
}
