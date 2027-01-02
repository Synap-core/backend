/**
 * Yjs Server - CRDT-based document synchronization
 *
 * Provides conflict-free collaboration for:
 * - Whiteboards (Tldraw + Yjs)
 * - Documents (Monaco + Yjs)
 * - Any CRDT-based content
 *
 * Uses y-socket.io for Socket.IO integration
 */

import * as Y from "yjs";
import { YSocketIO } from "y-socket.io/dist/server";
import type { Server as SocketIOServer } from "socket.io";
import {
  db,
  eq,
  and,
  claimDocumentRevision,
  INHERIT_LAST_AUTHOR,
  ROOM_CLOSE_CHECKPOINT,
} from "@synap/database";
import { documents, documentSessions } from "@synap/database/schema";
import { resolveDocumentRoomAccess } from "./vendor/document-access.js";
import type { Socket } from "socket.io";
import { verifyHandshakeUser } from "./session-auth.js";
import { trackDeviceSocket } from "./device-sockets.js";
import {
  trackSessionTicketSocket,
  trackTicketSocket,
} from "./ticket-sockets.js";
import type { SweptYjsSocket, YjsAdmission } from "./yjs-sweep.js";
import { claimRoomTicket } from "@synap/database/realtime-room-tickets";
import { storage } from "@synap/storage";
import { getViewCategory } from "@synap-core/types/views";
import { recordYjsPersist, recordYjsPersistFailure } from "./bridge.js";
import {
  applyDocumentRoomPlan,
  declaredEditorSchema,
  markDocumentRoomLoadFailed,
  planDocumentRoomLoad,
  roomMeta,
  roomSchemaOutdates,
  ROOM_META_KEYS,
  keepRoomEdited,
  takeRoomEdited,
  trustedCacheRevision,
  trackRoomEdits,
  markRoomReplaced,
  type RoomReplacedOutcome,
  UNSTAMPED_EDITOR_SCHEMA,
} from "./document-room.js";
import { isUuid } from "@synap-core/types/property-render";
// The pure subpath: no provider, no config (and untouched by a test's mock
// of the provider module).
import {
  isStorageObjectNotFound,
  keepBoardOriginal,
} from "@synap/storage/interface";
import {
  boardText,
  forgetBoardOnDisk,
  hasSavedBoard,
  isBoardOnDisk,
  keepRecordCopiesOut,
  markWhiteboardLoadFailed,
  noteBoardOnDisk,
  stripWhiteboardLoadErrorKey,
  WHITEBOARD_LOAD_FAILED_MESSAGE,
  whiteboardLoadFailed,
} from "./whiteboard-room-state.js";
import { readStoredBoard } from "./whiteboard-stored-body.js";
import { RoomLockTimeoutError, withRoomLock } from "./room-lock.js";
import {
  BoardApplyError,
  boardStoreMapName,
  planBoardApply,
} from "@synap-core/types/whiteboard";
import {
  YJS_APPLY_FAILURES,
  type YjsApplyFailure,
  type YjsRoomApplyReply,
  type YjsRoomApplyRequest,
} from "@synap/events/realtime-schemas";

export interface YjsServerConfig {
  io: SocketIOServer;
  persistenceInterval?: number; // ms between saves
}

/**
 * Parse room name to get documentId.
 * - "whiteboard-{documentId}" -> documentId (whiteboard room)
 * - "{documentId}" (raw UUID) -> documentId (document room, e.g. TipTap)
 */
function parseRoomName(roomName: string): string | null {
  if (roomName.startsWith("whiteboard-")) {
    return roomName.slice("whiteboard-".length);
  }
  // Raw documentId (e.g. for TipTap documents)
  if (roomName.length > 0) {
    return roomName;
  }
  return null;
}

/** What a socket may do in a Yjs room. */
export type RoomAccess = "edit" | "read" | "none";

/**
 * A room's kind must be its document's kind. A `whiteboard-` room persists a
 * Tldraw store over the document's body (`writeState`), and a bare document
 * room seeds and writes back markdown; either one opened on the other kind of
 * document overwrites its body with no version. Canvas documents are typed by
 * their canvas view type (`views.create`: whiteboard, mindmap), so the one
 * view-category table decides.
 *
 * Exported for `__tests__/yjs-room-auth.test.ts`.
 */
export function roomFitsDocumentType(
  roomName: string,
  documentType: string
): boolean {
  const isCanvas = getViewCategory(documentType) === "canvas";
  return roomName.startsWith("whiteboard-") ? isCanvas : !isCanvas;
}

/**
 * Authorize a (server-proven) user against the ROOM they are joining.
 *
 * The room name carries the documentId; the answer is the DOCUMENT'S OWN
 * floor, through the one predicate the api uses (`resolveDocumentRoomAccess`
 * in `@synap/api/document-access` — never a copy):
 *   - `edit` — the user may change the document (`canEditDocument`: editor+
 *     workspace member, editor+ project member, the owner of a pod-wide
 *     document, a pod member on a pod-shared body);
 *   - `read` — the document is visible to them (the `documents` VisibilityRule:
 *     viewer, project viewer/guest, portal exposure…) but not editable;
 *   - `none` — invisible, missing, or not a document room.
 *
 * There is NO "any workspace membership" fallback any more: a document with no
 * workspace used to admit a member of ANY workspace on the pod. Whiteboard
 * rooms (`whiteboard-{documentId}`) follow the same floor — canvas documents
 * are created with their view's workspace (`views.create`,
 * `views.resolveScopedSurface`).
 *
 * Exported for `__tests__/yjs-room-auth.test.ts`.
 */
export async function authorizeRoomAccess(
  roomName: string,
  userId: string
): Promise<RoomAccess> {
  const documentId = parseRoomName(roomName);
  // A room name only maps to a document when its id is a real UUID.
  if (!documentId || !isUuid(documentId)) return "none";
  const access = await resolveDocumentRoomAccess(userId, documentId);
  if (access === "none") return "none";
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, documentId),
    columns: { type: true },
  });
  if (!doc || !roomFitsDocumentType(roomName, doc.type)) {
    console.warn(
      `[Yjs] Room ${roomName} does not fit document type ${doc?.type ?? "(missing)"} — refused`
    );
    return "none";
  }
  return access;
}

/**
 * `ALLOW_INSECURE_YJS=true` disables the gates — for LOCAL DEV only. It is
 * refused outright in production, so a copied `.env` can never open every
 * document on a pod.
 */
export function insecureYjsAllowed(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.ALLOW_INSECURE_YJS !== "true") return false;
  if (env.NODE_ENV === "production") {
    console.error(
      "[Yjs] ALLOW_INSECURE_YJS=true is IGNORED in production — document authorization stays ON."
    );
    return false;
  }
  return true;
}

/** The access the room gate granted this socket (set before `connection`). */
function socketAccess(socket: Socket): RoomAccess {
  const access = (socket.data as { yjsAccess?: RoomAccess }).yjsAccess;
  return access ?? "none";
}

/** The editor schema version the socket declared at the room gate (see `declaredEditorSchema`). */
function socketEditorSchema(socket: Socket): number {
  const schema = (socket.data as { editorSchema?: number }).editorSchema;
  return typeof schema === "number" ? schema : UNSTAMPED_EDITOR_SCHEMA;
}

/**
 * The room has been stamped past this socket's editor schema: its editor
 * lacks node types the room may hold, and y-tiptap would DELETE them from the
 * shared document (columns.md R1). Such a socket is served read-only — at
 * connection, and from the first update after the stamp rises mid-session.
 */
function editorOutdated(socket: Socket, doc: Y.Doc): boolean {
  return roomSchemaOutdates(doc, socketEditorSchema(socket));
}

/** What an outdated editor is told (a client words it "Update Synap to edit"). */
const OUTDATED_ACCESS = { access: "read", reason: "editor-outdated" } as const;

// A whiteboard room whose saved content FAILED to load is flagged on the
// SERVER (`whiteboard-room-state.ts`, never a Y.Doc key a client can write):
// it takes no client write (every socket is served it read-only) and is never
// saved (`writeState` refuses), so the stored file keeps the real board. The
// room is loaded again from storage once every socket has left.
export {
  WHITEBOARD_LOAD_FAILED_MESSAGE,
  whiteboardLoadFailed,
} from "./whiteboard-room-state.js";

/** What every socket of such a room is told (a client words it "could not load"). */
const LOAD_FAILED_ACCESS = { access: "read", reason: "load-failed" } as const;

/**
 * The verified user of a handshake, handed from the library's `authenticate`
 * (which sees only the handshake) to the room gate (which sees the socket, and
 * `socket.handshake` is the SAME object) — so the Kratos session is validated
 * once per connection.
 */
const verifiedHandshakes = new WeakMap<object, string>();
/** The device a handshake's token belongs to, when it was a device token. */
const verifiedDevices = new WeakMap<object, string>();
/** A handshake's room ticket (unclaimed), when its token was one. */
const verifiedTickets = new WeakMap<object, string>();

/**
 * The room gate's answer for a socket that came with a pod app's ROOM TICKET
 * (0438): the ticket is claimed ONCE, for this room's document only (another
 * document, expired, already used → refused), and the socket gets the LESSER
 * of what the ticket allows (decided from the app connection's grant when it
 * was made) and what the document's own floor allows now: a read ticket never
 * writes, and an edit ticket of a person demoted since is read-only.
 *
 * What the socket must end with: `apiKeyId`, the pod app's connection key;
 * or `session`, the Kratos session pod admin's ticket was asked for (0470),
 * whose expiry and person's pod access the ticket sweep re-checks.
 *
 * Exported for `__tests__/yjs-room-auth.test.ts`.
 */
export async function authorizeTicketRoomAccess(
  roomName: string,
  userId: string,
  ticket: string
): Promise<{
  access: RoomAccess;
  apiKeyId?: string | null;
  session?: { sessionId: string; expiresAt: Date | null } | null;
}> {
  const documentId = parseRoomName(roomName);
  if (!documentId || !isUuid(documentId)) return { access: "none" };
  const claimed = await claimRoomTicket(db, ticket, documentId);
  if (!claimed || claimed.userId !== userId) return { access: "none" };
  const floor = await authorizeRoomAccess(roomName, userId);
  if (floor === "none") return { access: "none" };
  const access: RoomAccess =
    floor === "edit" && claimed.access === "edit" ? "edit" : "read";
  return {
    access,
    apiKeyId: claimed.apiKeyId,
    session: claimed.kratosSessionId
      ? {
          sessionId: claimed.kratosSessionId,
          expiresAt: claimed.sessionExpiresAt,
        }
      : null,
  };
}

/** Tldraw store snapshot format: Record<id, record> */
type TldrawStoreSnapshot = Record<string, unknown>;

/** Per room: its file as loaded, when the next save leaves something of it out. */
const originalToKeep = new WeakMap<Y.Doc, Buffer>();

/** What one whiteboard save did (`saveWhiteboardRoom`). */
export type WhiteboardSaveOutcome =
  | "saved"
  | "unchanged"
  | "no-document"
  | "wrong-type"
  | "load-failed"
  | "empty-skipped"
  | "refused-empty-over-content"
  | "upload-failed";

/** A refused place-door write: the reason the bridge answers with. */
export class WhiteboardApplyError extends Error {
  readonly status: number;
  constructor(
    readonly reason: YjsApplyFailure,
    message: string
  ) {
    super(message);
    this.name = "WhiteboardApplyError";
    this.status = YJS_APPLY_FAILURES[reason];
  }
}

/**
 * Decide, against the board's records as they are NOW, what the write does
 * (`planBoardApply`), then put and delete them as ONE Y transaction.
 */
function applyBoardRecords(
  ydoc: Y.Doc,
  documentId: string,
  request: Omit<YjsRoomApplyRequest, "documentId">
): Pick<YjsRoomApplyReply, "moved" | "undo" | "restored" | "left"> & {
  put: number;
  patched: number;
  removed: number;
  skipped: string[];
  emptied: boolean;
} {
  const yMap = ydoc.getMap(boardStoreMapName(documentId));
  let plan;
  try {
    plan = planBoardApply(yMap.toJSON() as Record<string, unknown>, {
      create: request.put,
      patch: request.patch,
      move: request.move,
      byAgent: request.byAgent,
      remove: request.remove,
      own: request.own,
      restore: request.restore,
    });
  } catch (err) {
    if (err instanceof BoardApplyError) {
      throw new WhiteboardApplyError(err.reason, err.message);
    }
    throw err;
  }
  ydoc.transact(() => {
    for (const record of plan.put) yMap.set(record.id, record);
    for (const id of plan.delete) yMap.delete(id);
  }, request.origin);
  const moves = [...(request.move ?? []), ...(request.own?.move ?? [])];
  const patchedIds = new Set(
    [...(request.patch ?? []), ...(request.own?.patch ?? []), ...moves].map(
      (u) => u.shapeId
    )
  );
  return {
    put: plan.created.length + (plan.restored?.length ?? 0),
    patched: plan.put.filter((r) => patchedIds.has(r.id)).length,
    removed: plan.delete.length,
    skipped: plan.skipped,
    ...(moves.length > 0 ? { moved: moves.length } : {}),
    // Removing the last record is a real save, not an empty client state.
    emptied: plan.delete.length > 0 && yMap.size === 0,
    ...(plan.undo ? { undo: plan.undo } : {}),
    ...(plan.restored
      ? { restored: plan.restored, left: plan.left ?? [] }
      : {}),
  };
}

/** A save the place door reports as done must be on disk. */
function assertSaved(outcome: WhiteboardSaveOutcome, roomName: string): void {
  // "unchanged": the file already holds these very records.
  if (outcome === "saved" || outcome === "unchanged") return;
  if (outcome === "no-document" || outcome === "wrong-type") {
    throw new WhiteboardApplyError(
      "not_found",
      `No whiteboard document for room ${roomName}.`
    );
  }
  if (outcome === "load-failed") {
    throw new WhiteboardApplyError(
      "load_failed",
      WHITEBOARD_LOAD_FAILED_MESSAGE
    );
  }
  throw new WhiteboardApplyError(
    "save_failed",
    `The board could not be saved (${outcome}). Retry: the same records replace themselves.`
  );
}

/**
 * Custom persistence adapter: MinIO for whiteboards (canonical); for text
 * documents the Yjs state is a CACHE in `documents.working_state` (see
 * `document-room.ts`) — never a `document_versions` row.
 */
class DatabasePersistence {
  /**
   * Load Y.Doc: whiteboard rooms from MinIO (Tldraw JSON); document rooms from
   * the trusted Yjs cache, or empty with a one-time seed request.
   */
  async bindState(roomName: string, ydoc: Y.Doc): Promise<void> {
    try {
      const documentId = parseRoomName(roomName);
      if (!documentId) {
        console.warn(`[Yjs] Invalid room name: ${roomName}`);
        return;
      }

      // read-guard: the room load, the ONE reader of the saved Y.Doc (`planDocumentRoomLoad` below)
      const doc = await db.query.documents.findFirst({
        where: eq(documents.id, documentId),
      });

      if (!doc) {
        // Defensive tolerance, NOT a supported flow — and formally unreachable
        // now: `authorizeRoomAccess` denies an unknown documentId before a
        // connection ever reaches bindState. Every real caller resolves the id
        // from a committed row first (views.create inserts the document before
        // deriving yjsRoomId; the TipTap path reads it out of the create
        // mutation's result), so a room cannot even be NAMED before its row
        // exists. If you ever need a legitimate open-then-create flow, widen the
        // GATE deliberately — do not lean on this branch. Leaving it as the only
        // permission would fail silently and look exactly like the months-long
        // outage where `initialize()` was never called.
        console.log(`[Yjs] New document for room: ${roomName}`);
        return;
      }

      const isWhiteboard = roomName.startsWith("whiteboard-");

      if (isWhiteboard) {
        // Before the load, so nothing of it is in the room people receive.
        keepRecordCopiesOut(ydoc, ydoc.getMap(boardStoreMapName(documentId)));
        if (!doc.storageKey) {
          // New whiteboard with no prior content — initialize empty
          console.log(
            `[Yjs] Whiteboard ${roomName} has no storageKey yet — starting fresh`
          );
          return;
        }
        // Whiteboard: load from MinIO (canonical source)
        try {
          let contentBuffer: Buffer;
          try {
            contentBuffer = await storage.downloadBuffer(doc.storageKey);
          } catch (error) {
            // A key that names no object is a board never saved yet (a derived
            // key, an upload that failed): EMPTY, and its first save creates
            // the object. Any other failure is a failed load.
            if (!isStorageObjectNotFound(error)) throw error;
            console.warn(
              `[Yjs] Whiteboard ${roomName} has no stored object yet — starting fresh`
            );
            return;
          }
          const content = contentBuffer.toString("utf-8");

          // Read whole first: a file that is not a board, or not all there,
          // throws before anything of it is in the room.
          const stored = readStoredBoard(content, documentId);
          const yMap = ydoc.getMap(boardStoreMapName(documentId));
          if (stored.state) {
            Y.applyUpdate(ydoc, stored.state);
            // A pre-fix save may have persisted a `synap-room.loadError` key
            // in this body: it means nothing here (the flag is server-side).
            stripWhiteboardLoadErrorKey(ydoc);
            // Only the board's records: an old room saved more among them.
            ydoc.transact(() => {
              for (const key of [...yMap.keys()])
                if (!(key in stored.records)) yMap.delete(key);
              for (const [key, val] of Object.entries(stored.records))
                if (!yMap.has(key)) yMap.set(key, val);
            });
          } else {
            ydoc.transact(() => {
              for (const [key, val] of Object.entries(stored.records)) {
                yMap.set(key, val);
              }
            });
          }
          noteBoardOnDisk(ydoc, boardText(yMap), false);
          if (stored.ignored.length > 0) {
            originalToKeep.set(ydoc, contentBuffer);
            console.warn(
              `[Yjs] Whiteboard ${roomName} holds more than its records, left out of the room: ${JSON.stringify(stored.ignored.slice(0, 10).map((key) => key.slice(0, 40)))}`
            );
          }
          console.log(
            `[Yjs] Loaded whiteboard from MinIO${stored.state ? " (legacy Yjs)" : ""} for ${roomName} (${yMap.size} records)`
          );
        } catch (error) {
          // A FAILED read is surfaced, never an empty board: the room is
          // flagged on the server, then takes no write and is never saved
          // over the stored file (`whiteboardLoadFailed`).
          console.error(
            `[Yjs] Failed to load whiteboard from MinIO for ${roomName}:`,
            error
          );
          markWhiteboardLoadFailed(ydoc);
        }
        return;
      }

      // Document room: the trusted cache, or an empty room that asks ONE
      // client to seed the markdown of this revision.
      const plan = planDocumentRoomLoad(doc);
      if (plan.kind === "cache") {
        applyDocumentRoomPlan(ydoc, plan);
        console.log(
          `[Yjs] Loaded cached state (revision ${plan.revision}) for ${roomName}`
        );
        return;
      }
      if (!doc.storageKey) {
        applyDocumentRoomPlan(ydoc, plan);
        return;
      }
      // Legacy recovery: a body that an old restore overwrote with `yjs:` state
      // holds no markdown to seed from — load it so a client writes markdown
      // back. A FAILED read is surfaced on the room, never an empty room.
      let body: Buffer;
      try {
        body = await storage.downloadBuffer(doc.storageKey);
      } catch (error) {
        console.error(
          `[Yjs] Failed to read the stored body of ${roomName}:`,
          error
        );
        markDocumentRoomLoadFailed(
          ydoc,
          "The document's stored content could not be read."
        );
        return;
      }
      if (body.subarray(0, 4).toString("utf-8") === "yjs:") {
        Y.applyUpdate(
          ydoc,
          Buffer.from(body.subarray(4).toString("utf-8"), "base64")
        );
        roomMeta(ydoc).set(ROOM_META_KEYS.revision, doc.contentRevision);
        trackRoomEdits(ydoc);
        console.warn(
          `[Yjs] ${roomName} stored body is legacy Yjs state — loaded for markdown write-back`
        );
        return;
      }
      applyDocumentRoomPlan(ydoc, plan);
    } catch (error) {
      console.error(`[Yjs] Failed to load document ${roomName}:`, error);
      // A room that failed to load must not look like an empty document. A
      // whiteboard room is flagged on the SERVER (a doc key would be stripped
      // by the first client update and the room saved over the real board).
      if (roomName.startsWith("whiteboard-")) {
        markWhiteboardLoadFailed(ydoc);
      } else {
        markDocumentRoomLoadFailed(ydoc, "The document could not be loaded.");
      }
    }
  }

  /**
   * Save a whiteboard room's records to MinIO (canonical, no version) and say
   * what happened. The room's own saves (`writeState`) log the outcome; the
   * place door's apply (`applyWhiteboardRecords`) needs it, since a write it
   * reports as done must be on disk. Throws only on an unexpected error.
   */
  async saveWhiteboardRoom(
    roomName: string,
    ydoc: Y.Doc,
    opts: { emptiedByApply?: boolean } = {}
  ): Promise<WhiteboardSaveOutcome> {
    const documentId = parseRoomName(roomName);
    if (!documentId) return "no-document";
    const doc = await db.query.documents.findFirst({
      columns: { workingState: false },
      where: eq(documents.id, documentId),
    });
    if (!doc) return "no-document";
    if (!roomFitsDocumentType(roomName, doc.type)) {
      console.error(
        `[Yjs] Refusing to persist room ${roomName} over a ${doc.type} document`
      );
      return "wrong-type";
    }
    // A room that failed to load holds no board: saving it would replace
    // the stored file (the real board) with whatever the room has.
    if (whiteboardLoadFailed(ydoc)) {
      console.error(
        `[Yjs] Refusing to save whiteboard ${roomName}: its saved content failed to load`
      );
      return "load-failed";
    }
    // Whiteboard: save to MinIO (canonical source, no version)
    let storageKey = doc.storageKey;

    // Safety net: derive storageKey if missing (legacy whiteboards or
    // creation edge cases). It is persisted only AFTER an upload succeeded
    // below, so the row never names an object that does not exist.
    const derivedKey = !storageKey;
    if (!storageKey) {
      console.warn(
        `[Yjs] Whiteboard ${roomName} missing storageKey — deriving fallback`
      );
      const userId = (doc as { userId?: string }).userId ?? "system";
      storageKey = `whiteboards/${userId}/${documentId}.json`;
    }

    // Extract Tldraw store from Yjs Map
    const yMap = ydoc.getMap(boardStoreMapName(documentId));
    const store: TldrawStoreSnapshot = {};
    yMap.forEach((val, key) => {
      if (val != null && typeof val === "object") {
        store[key] = val as unknown;
      }
    });

    // Opening a board is not a change: with the file's own records in the
    // room, nothing is written.
    const text = boardText(yMap);
    if (isBoardOnDisk(ydoc, text)) return "unchanged";

    let content: string;
    const storeIsEmpty = Object.keys(store).length === 0;

    if (opts.emptiedByApply && storeIsEmpty) {
      // The place door removed the board's last records: an empty store is
      // the result it was asked for, not a client's lost state (GUARD 1 below
      // is for the latter).
      content = JSON.stringify({ store });
    } else if (!storeIsEmpty) {
      // Tldraw store found — save as JSON
      content = JSON.stringify({ store });
    } else {
      // No Tldraw map — save raw Yjs state as base64
      const state = Y.encodeStateAsUpdate(ydoc);
      if (state.byteLength <= 2) {
        // Empty doc, skip save
        return "empty-skipped";
      }
      content = `yjs:${Buffer.from(state).toString("base64")}`;
    }

    // --- GUARD 1: Never overwrite non-empty with empty store ---
    // If the Yjs map is empty, check what's already in MinIO before writing.
    // An empty client state must not clobber existing content (e.g. after a
    // client error, reconnect, or partial sync).
    if (storeIsEmpty && !opts.emptiedByApply) {
      let priorIsNonEmpty = false;
      try {
        const prior = (await storage.downloadBuffer(storageKey)).toString(
          "utf-8"
        );
        // One that cannot be read as a board throws: never written over.
        priorIsNonEmpty =
          Object.keys(readStoredBoard(prior, documentId).records).length > 0;
      } catch (error) {
        // No object yet: nothing to clobber, the empty write creates it.
        // Any other failure is uncertain: skip the empty write.
        priorIsNonEmpty = !isStorageObjectNotFound(error);
      }

      if (priorIsNonEmpty) {
        console.warn(
          `[Yjs] Refusing to overwrite non-empty whiteboard ${roomName} with empty store — skipping write`
        );
        return "refused-empty-over-content";
      }
      // Prior is also empty (or didn't exist) — safe to proceed with empty write
    }

    // NOTE: versioned backups are taken on SESSION CLOSE (see createSnapshot),
    // not on every ~10s save — one bounded snapshot per editing session, so
    // overwrites stay recoverable without unbounded per-save storage bloat.

    // A file that holds more than this save writes is kept once as it was. No
    // copy, no save: the next one tries again.
    const original = originalToKeep.get(ydoc);
    if (original) {
      try {
        await keepBoardOriginal(storage, storageKey, original);
        originalToKeep.delete(ydoc);
      } catch (error) {
        console.error(
          `[Yjs] The original of ${roomName} could not be kept, so the board is NOT saved:`,
          error
        );
        recordYjsPersistFailure();
        return "upload-failed";
      }
    }

    // --- Upload with retry (3 attempts, exponential backoff) ---
    // From here the file may be the new one, whatever is answered: a change
    // undone after a failure must be saved too.
    forgetBoardOnDisk(ydoc);
    let uploadOk = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (attempt > 0) {
          await new Promise<void>((r) =>
            setTimeout(r, 200 * Math.pow(2, attempt - 1))
          );
        }
        await storage.upload(storageKey, Buffer.from(content, "utf-8"), {
          contentType: "application/json",
        });
        uploadOk = true;
        break;
      } catch (uploadErr) {
        console.warn(
          `[Yjs] MinIO upload attempt ${attempt + 1} failed for ${roomName}:`,
          uploadErr
        );
      }
    }

    // --- GUARD 3: Fail LOUD on upload failure ---
    if (!uploadOk) {
      console.error(
        `[Yjs] All MinIO upload attempts failed for ${roomName} — whiteboard data NOT saved`,
        { roomName, storageKey, contentBytes: content.length }
      );
      recordYjsPersistFailure();
      // Do NOT bump updatedAt — the DB timestamp must reflect the last VERIFIED save
      return "upload-failed";
    }

    await db
      .update(documents)
      .set(
        derivedKey
          ? { storageKey, updatedAt: new Date() }
          : { updatedAt: new Date() }
      )
      .where(eq(documents.id, documentId));
    if (derivedKey) {
      console.log(
        `[Yjs] Persisted derived storageKey for ${roomName}: ${storageKey}`
      );
    }
    noteBoardOnDisk(ydoc, text, true);
    recordYjsPersist();
    console.log(
      `[Yjs] Saved whiteboard to MinIO for ${roomName} (${Object.keys(store).length} tldraw records, ${content.length} bytes)`
    );
    return "saved";
  }

  /**
   * Save Y.Doc: whiteboard rooms to MinIO (canonical, no version), others to document_versions.
   * Realtime save every 30s – working state only, no version creation.
   */
  async writeState(roomName: string, ydoc: Y.Doc): Promise<void> {
    try {
      if (roomName.startsWith("whiteboard-")) {
        await this.saveWhiteboardRoom(roomName, ydoc);
        return;
      }

      const documentId = parseRoomName(roomName);
      if (!documentId) return;

      const doc = await db.query.documents.findFirst({
        columns: { workingState: false },
        where: eq(documents.id, documentId),
      });

      if (!doc) return;
      if (!roomFitsDocumentType(roomName, doc.type)) {
        console.error(
          `[Yjs] Refusing to persist room ${roomName} over a ${doc.type} document`
        );
        return;
      }

      // Document room: persist the Yjs CACHE only — never a version row.
      // Trusted (stamped with the revision) only when the room claims exactly
      // the document's current content revision.
      const state = Y.encodeStateAsUpdate(ydoc);
      if (state.byteLength <= 2) return;
      // When it was last EDITED: a room somebody only opened keeps the date
      // (a removal keeps a record whose body a person edited since it was asked).
      const edited = takeRoomEdited(ydoc);
      try {
        await db
          .update(documents)
          .set({
            workingState: Buffer.from(state).toString("base64"),
            ...(edited ? { workingStateUpdatedAt: new Date() } : {}),
          })
          .where(eq(documents.id, documentId));
      } catch (err) {
        if (edited) keepRoomEdited(ydoc);
        throw err;
      }
      const trusted = trustedCacheRevision(ydoc, doc.contentRevision);
      if (trusted !== null) {
        await db
          .update(documents)
          .set({ workingStateRevision: trusted })
          .where(
            and(
              eq(documents.id, documentId),
              eq(documents.contentRevision, trusted)
            )
          );
      }

      recordYjsPersist();
    } catch (error) {
      console.error(`[Yjs] Failed to save document ${roomName}:`, error);
    }
  }

  /**
   * Create a version snapshot when a room closes (all users disconnected).
   * This is the primary versioning mechanism — content is persisted through
   * Yjs realtime, and versions are created when editing sessions end.
   */
  async createSnapshot(roomName: string, ydoc: Y.Doc): Promise<void> {
    try {
      const documentId = parseRoomName(roomName);
      if (!documentId) return;

      const doc = await db.query.documents.findFirst({
        columns: { workingState: false },
        where: eq(documents.id, documentId),
      });

      if (!doc) return;
      // writeState refuses the same mismatch; never checkpoint it either.
      if (!roomFitsDocumentType(roomName, doc.type)) return;

      const isWhiteboard = roomName.startsWith("whiteboard-");

      if (isWhiteboard) {
        // Whiteboards: ensure MinIO is up-to-date (final flush), then take ONE
        // bounded version backup for this editing session so any later overwrite
        // is recoverable. (writeState itself never bumps updatedAt on a failed
        // upload, so we re-read the doc to reflect the verified state.)
        await this.writeState(roomName, ydoc);

        // Session-close backup — best-effort, never blocks. A SINGLE rolling
        // `.bak` key (overwritten each session close) so it stays bounded to ONE
        // object per board: it holds the previous session's final state, which is
        // the one-step rollback that would have recovered the original incident.
        // (Deeper versioned history — keep-last-N / point-in-time — needs storage
        // bucket-versioning or a list() API the IFileStorage interface lacks today;
        // tracked as the Pillar-B follow-up in WHITEBOARD-DURABILITY-ARCHITECTURE.md.)
        // A room that failed to load never touches the backup: its stored body
        // may be the corrupt one, and the last good `.bak` must survive it.
        // Nor does a session that changed nothing, or a board with nothing on
        // it: the backup may be the only copy that holds something.
        if (
          doc.storageKey &&
          !whiteboardLoadFailed(ydoc) &&
          hasSavedBoard(ydoc)
        ) {
          try {
            const current = await storage.downloadBuffer(doc.storageKey);
            const { records } = readStoredBoard(
              current.toString("utf-8"),
              documentId
            );
            // A board's page and document are records too: only a shape is
            // something on it.
            if (Object.keys(records).some((id) => id.startsWith("shape:"))) {
              const backupKey = `${doc.storageKey}.bak`;
              await storage.upload(backupKey, current, {
                contentType: "application/json",
              });
              console.log(
                `[Yjs] Session-close backup for ${roomName}: ${backupKey} (${current.byteLength} bytes)`
              );
            }
          } catch (backupErr) {
            console.warn(
              `[Yjs] Session-close backup failed for ${roomName} (non-fatal):`,
              backupErr
            );
          }
        }

        console.log(
          `[Yjs] Final save for whiteboard ${roomName} (session closed)`
        );
      } else {
        // Documents: persist the cache, then checkpoint the MARKDOWN (the
        // leader wrote it back while the room was open) through the one
        // content-write door — only when it moved since the last checkpoint.
        await this.writeState(roomName, ydoc);
        if (doc.storageKey) {
          const claimed = await db.transaction((tx) =>
            claimDocumentRevision(
              tx,
              documentId,
              undefined,
              INHERIT_LAST_AUTHOR,
              ROOM_CLOSE_CHECKPOINT
            )
          );
          console.log(
            `[Yjs] Session closed for ${roomName}: ${claimed.skipped ? "unchanged, no checkpoint" : `checkpoint v${claimed.currentVersion}`}`
          );
        }
      }

      // Mark all active sessions for this document as ended
      await db
        .update(documentSessions)
        .set({
          isActive: false,
          endedAt: new Date(),
        })
        .where(
          and(
            eq(documentSessions.documentId, documentId),
            eq(documentSessions.isActive, true)
          )
        );
    } catch (error) {
      console.error(`[Yjs] Failed to create snapshot for ${roomName}:`, error);
    }
  }
}

/** The two per-socket hooks y-socket.io@1.1.3 calls on every `connection`. */
interface YSocketIOSyncHooks {
  initSyncListeners: (socket: Socket, doc: Y.Doc) => void;
  startSynchronization: (socket: Socket, doc: Y.Doc) => void;
}

/**
 * Make the room READ-ONLY for sockets the gate admitted with `read`, and tell
 * every socket its access. y-socket.io@1.1.3 applies a client's updates in
 * exactly two places, both reached through these instance hooks:
 *   - `initSyncListeners`: `socket.on("sync-update", u => applyUpdate(doc, u))`;
 *   - `startSynchronization`: `socket.emit("sync-step-1", sv, diff =>
 *     applyUpdate(doc, diff))` — the client's answer carries its local state.
 * For a reader both are routed through a socket facade that drops the update;
 * everything that SENDS to the reader (sync-step-1 replies, awareness) is
 * unchanged. Throws at boot if the hooks are gone (a library upgrade), so the
 * server never runs with read-only silently disabled.
 *
 * An editor's access is read LIVE on both paths: the sweep of open sockets
 * (`yjs-sweep.ts`) lowers it to `read` while the socket stays connected.
 *
 * An EDITOR is read-only too once the room's `schemaVersion` stamp is above
 * the `editorSchema` it declared (`editorOutdated`): from connection when the
 * stamp is already there, else from its first update after the stamp rises.
 * It is told `yjs-access {access:"read", reason:"editor-outdated"}`.
 */
export function installReadOnlySync(yServer: unknown): void {
  const hooks = yServer as Partial<YSocketIOSyncHooks>;
  const initSync = hooks.initSyncListeners;
  const startSync = hooks.startSynchronization;
  if (typeof initSync !== "function" || typeof startSync !== "function") {
    throw new Error(
      "[Yjs] y-socket.io no longer exposes initSyncListeners/startSynchronization — cannot enforce read-only rooms"
    );
  }

  hooks.initSyncListeners = (socket, doc) => {
    const access = socketAccess(socket);
    const failed = whiteboardLoadFailed(doc);
    const outdated =
      access === "edit" && !failed && editorOutdated(socket, doc);
    socket.emit(
      "yjs-access",
      failed ? LOAD_FAILED_ACCESS : outdated ? OUTDATED_ACCESS : { access }
    );
    if (access === "edit" && !outdated && !failed) {
      // An editor — until a newer editor stamps the room past its schema.
      let told = false;
      const facade = Object.create(socket) as Socket;
      facade.on = ((event: string, listener: (...args: unknown[]) => void) => {
        if (event === "sync-update") {
          return socket.on(event, (...args: unknown[]) => {
            if (whiteboardLoadFailed(doc)) return;
            if (socketAccess(socket) !== "edit") {
              console.warn(
                `[Yjs] Dropped an update from a read-only socket in ${String((doc as Y.Doc & { name?: string }).name)}`
              );
              return;
            }
            if (!editorOutdated(socket, doc)) {
              listener(...args);
              // A whiteboard room has no client-writable failure mark.
              stripWhiteboardLoadErrorKey(doc);
              return;
            }
            if (!told) {
              told = true;
              socket.emit("yjs-access", OUTDATED_ACCESS);
            }
            console.warn(
              `[Yjs] Dropped an update from an outdated editor (schema ${socketEditorSchema(socket)}) in ${String((doc as Y.Doc & { name?: string }).name)}`
            );
          });
        }
        return socket.on(event, listener);
      }) as Socket["on"];
      return initSync(facade, doc);
    }
    const facade = Object.create(socket) as Socket;
    facade.on = ((event: string, listener: (...args: unknown[]) => void) => {
      if (event === "sync-update") {
        return socket.on(event, () => {
          console.warn(
            `[Yjs] Dropped an update from a read-only socket in ${String((doc as Y.Doc & { name?: string }).name)}`
          );
        });
      }
      return socket.on(event, listener);
    }) as Socket["on"];
    return initSync(facade, doc);
  };

  hooks.startSynchronization = (socket, doc) => {
    const facade = Object.create(socket) as Socket;
    facade.emit = ((event: string, ...args: unknown[]) => {
      if (event === "sync-step-1") {
        // The client's answer carries its local state: applied only for an
        // editor the room has not outgrown (checked when it ARRIVES).
        const apply = args[1];
        return socket.emit(event, args[0], (...reply: unknown[]) => {
          if (
            socketAccess(socket) !== "edit" ||
            editorOutdated(socket, doc) ||
            whiteboardLoadFailed(doc)
          )
            return;
          if (typeof apply === "function") apply(...reply);
          stripWhiteboardLoadErrorKey(doc);
        });
      }
      return socket.emit(event, ...args);
    }) as Socket["emit"];
    return startSync(facade, doc);
  };
}

export interface YjsServerInstance {
  /** Active Yjs documents keyed by room name (exposed by y-socket.io at runtime). */
  documents: Map<string, Y.Doc>;
  /** Flush all pending debounced saves immediately — call before process exit. */
  flushAll: () => Promise<void>;
  /** The connected `/yjs` sockets, every room (`yjs-sweep.ts`). */
  openSockets: () => Iterable<SweptYjsSocket>;
  /**
   * The place door's write (`POST /yjs/:roomId/apply`): records into the
   * open room (then saved at once), else into the stored file, under the
   * room's lock. Throws `WhiteboardApplyError` with the reason.
   */
  applyWhiteboardRecords: (
    roomName: string,
    request: YjsRoomApplyRequest
  ) => Promise<YjsRoomApplyReply>;
  /**
   * A writer other than the room replaced the document's content
   * (`document:content-replaced`): tell the room if it is OPEN. A closed room
   * needs nothing: it re-plans from the revision when it next loads.
   */
  noteDocumentReplaced: (
    documentId: string,
    revision: number
  ) => RoomReplacedOutcome | "no-room";
  // Expose event emitter surface used by server.ts
  on: YSocketIO["on"];
}

/**
 * Setup Yjs WebSocket server
 */
export function setupYjsServer(config: YjsServerConfig): YjsServerInstance {
  const { io, persistenceInterval = 5000 } = config;
  const persistence = new DatabasePersistence();

  console.log("[Yjs] Initializing y-socket.io server...");

  // Create YSocketIO server with database persistence and access control.
  //
  // Access model — TWO gates, both of which must pass:
  //
  //   1. `authenticate` (handshake gate, below): WHO is connecting. The client
  //      sends `{ userId, token }` — the same contract as `/presence` — and the
  //      Kratos session in `token` must resolve to `userId`
  //      (`verifyHandshakeUser`, shared with `/presence`). A client-asserted
  //      `userId` alone is refused. `workspaceId`, if sent, is ignored: it is
  //      client-supplied and never load-bearing. A pod app sends a ROOM
  //      TICKET as `token` instead (0438): its person is checked here, and
  //      gate 2 claims it once for its one document
  //      (`authorizeTicketRoomAccess`).
  //   2. the room gate (namespace middleware, installed further down): WHAT
  //      they may do in THIS room — `edit`, `read` or refused — from the
  //      document's own floor (`authorizeRoomAccess`).
  //
  // Gate 2 has to be a separate middleware because y-socket.io@1.1.3 hands
  // `authenticate` only the handshake — `dist/server/index.js` calls
  // `this.configuration.authenticate(e.handshake)`, and the room name lives on
  // `socket.nsp.name`, not on the handshake.
  //
  // READ-ONLY sockets: y-socket.io has no per-client read-only mode, so the
  // two per-socket hooks it calls on `connection` (`initSyncListeners`,
  // `startSynchronization`) are wrapped below: a reader is served the document
  // but every update it sends (`sync-update`, and its answer to the server's
  // `sync-step-1`) is dropped. The socket is told its access with a
  // `yjs-access` event so the client can render read-only.
  //
  // Both gates fail CLOSED, including on DB / Kratos error.
  const allowInsecure = insecureYjsAllowed();
  if (allowInsecure) {
    console.warn(
      "[Yjs] ⚠️  ALLOW_INSECURE_YJS=true — document authorization is DISABLED (dev only)."
    );
  }

  const yServer = new YSocketIO(io, {
    gcEnabled: true,
    authenticate: async (handshake) => {
      const identity = await verifyHandshakeUser(
        handshake.auth as Record<string, unknown> | undefined,
        { roomTicket: true }
      );
      if (identity.ok) {
        verifiedHandshakes.set(handshake, identity.userId);
        if (identity.deviceId)
          verifiedDevices.set(handshake, identity.deviceId);
        if (identity.roomTicket)
          verifiedTickets.set(handshake, identity.roomTicket);
        return true;
      }
      console.warn(`[Yjs] Auth rejected: ${identity.error}`);
      return allowInsecure;
    },
  });

  installReadOnlySync(yServer);

  // CRITICAL: Set persistence directly on the YSocketIO instance.
  // The library awaits persistence.bindState() BEFORE starting sync with clients.
  // If we used the "document-loaded" event instead, bindState would be fire-and-forget
  // and clients would receive an empty doc before MinIO content is loaded (race condition).
  //
  // The library calls writeState on room close (all connections dropped) BEFORE destroying
  // the doc, so we handle final snapshot creation inside writeState when the room is closing.
  const closingRooms = new Set<string>();

  // Whiteboard rooms whose load FINISHED, by name: what the place door writes
  // into. Set inside the room's lock at the end of `bindState`, so a write
  // waiting on that lock sees the loaded doc even before y-socket.io lists it
  // in `documents` (it does so only after `bindState` resolves). Dropped when
  // y-socket.io destroys the doc (`document-destroy`).
  const boundWhiteboards = new Map<string, Y.Doc>();
  const isWhiteboard = (docName: string) => docName.startsWith("whiteboard-");
  // A whiteboard room's load and saves hold the room's lock (room-lock.ts),
  // as the place door's write does; other rooms are unchanged.
  const lockedWrite = (docName: string, ydoc: Y.Doc) =>
    isWhiteboard(docName)
      ? withRoomLock(docName, () => persistence.writeState(docName, ydoc))
      : persistence.writeState(docName, ydoc);

  (yServer as any).persistence = {
    bindState: async (docName: string, ydoc: Y.Doc) => {
      if (!isWhiteboard(docName)) {
        await persistence.bindState(docName, ydoc);
        return;
      }
      try {
        await withRoomLock(docName, async () => {
          await persistence.bindState(docName, ydoc);
          boundWhiteboards.set(docName, ydoc);
        });
      } catch (err) {
        if (!(err instanceof RoomLockTimeoutError)) throw err;
        // The load did not finish: this room holds no board (it may fill in
        // later). Never let it save over the stored file.
        console.error(`[Yjs] bindState timed out for ${docName}:`, err);
        markWhiteboardLoadFailed(ydoc);
      }
    },
    writeState: async (docName: string, ydoc: Y.Doc) => {
      if (isWhiteboard(docName)) {
        await withRoomLock(docName, () => writeStateUnlocked(docName, ydoc));
        return;
      }
      await writeStateUnlocked(docName, ydoc);
    },
    provider: null,
  };

  async function writeStateUnlocked(docName: string, ydoc: Y.Doc) {
    if (closingRooms.has(docName)) {
      // Room is closing — do final snapshot instead of regular write
      closingRooms.delete(docName);
      try {
        await persistence.createSnapshot(docName, ydoc);
      } catch (err) {
        console.error(
          `[Yjs] createSnapshot failed for ${docName}, falling back to writeState:`,
          err
        );
        try {
          await persistence.writeState(docName, ydoc);
        } catch (fallbackErr) {
          console.error(
            `[Yjs] writeState fallback also failed for ${docName}:`,
            fallbackErr
          );
        }
      }
    } else {
      try {
        await persistence.writeState(docName, ydoc);
      } catch (err) {
        console.error(`[Yjs] writeState failed for ${docName}:`, err);
      }
    }
  }

  // Register the /yjs|* dynamic namespace. y-socket.io@1.1.3 does this in
  // `initialize()` — the constructor leaves `nsp` null — so nothing (including
  // the `authenticate` gate above) runs until it is called. Called AFTER the
  // persistence assignment so the library never binds a document without it.
  yServer.initialize();

  const yjsNamespace = yServer.nsp;
  if (!yjsNamespace) {
    // Refuse to run an unauthorized Yjs server rather than degrade silently.
    throw new Error(
      "[Yjs] YSocketIO.nsp is null after initialize() — cannot install the room authorization gate"
    );
  }

  // The connected sockets of every room: the dynamic namespace copies this
  // listener into each child namespace, as it does the library's own.
  const openSockets = new Set<Socket>();
  yjsNamespace.on("connection", (socket) => {
    openSockets.add(socket);
    socket.once("disconnect", () => openSockets.delete(socket));
  });

  // Gate 2: the room gate. Runs after the library's `authenticate` middleware
  // (socket.io applies namespace middlewares in registration order, and
  // ParentNamespace.createChild copies them into every child namespace).
  yjsNamespace.use((socket, next) => {
    const roomName = socket.nsp.name.replace(/^\/yjs\|/, "");
    const userId = verifiedHandshakes.get(socket.handshake);
    const data = socket.data as {
      yjsAccess?: RoomAccess;
      yjsAdmission?: YjsAdmission;
      editorSchema?: number;
    };
    data.editorSchema = declaredEditorSchema(socket.handshake.auth);

    if (!userId) {
      if (allowInsecure) {
        data.yjsAccess = "edit";
        return next();
      }
      return next(new Error("Unauthorized"));
    }

    const ticket = verifiedTickets.get(socket.handshake);
    // A ticket socket is admitted only through its ticket (never the
    // insecure dev fallback below): it opens its one room or nothing.
    if (ticket) {
      void authorizeTicketRoomAccess(roomName, userId, ticket)
        .then(({ access, apiKeyId, session }) => {
          // Every admitted ticket socket ends with its holder: a pod app's
          // connection key, or pod admin's Kratos session (0470). A ticket
          // with neither is refused (the table's holder check makes it
          // unreachable; fail closed if it ever is not).
          if (access !== "none" && (apiKeyId || session)) {
            data.yjsAccess = access;
            data.yjsAdmission = { userId, session: false };
            if (apiKeyId) trackTicketSocket(socket, apiKeyId);
            else if (session)
              trackSessionTicketSocket(socket, {
                sessionId: session.sessionId,
                userId,
                expiresAt: session.expiresAt,
              });
            return next();
          }
          console.warn(
            `[Yjs] Room ticket refused: userId=${userId} room=${roomName}`
          );
          next(new Error("Unauthorized"));
        })
        .catch((err) => {
          console.error(
            `[Yjs] Room ticket check failed (DB error) for room=${roomName}, rejecting:`,
            err
          );
          next(new Error("Unauthorized"));
        });
      return;
    }

    void authorizeRoomAccess(roomName, userId)
      .then((access) => {
        if (access !== "none") {
          data.yjsAccess = access;
          const deviceId = verifiedDevices.get(socket.handshake);
          data.yjsAdmission = { userId, session: !deviceId };
          if (deviceId) trackDeviceSocket(socket, deviceId);
          return next();
        }
        console.warn(
          `[Yjs] Room access denied: userId=${userId} room=${roomName}`
        );
        next(new Error("Unauthorized"));
      })
      .catch((err) => {
        console.error(
          `[Yjs] Room auth failed (DB error) for room=${roomName}, rejecting:`,
          err
        );
        if (allowInsecure) {
          data.yjsAccess = "edit";
          return next();
        }
        next(new Error("Unauthorized"));
      });
  });

  // Debounced auto-save using interval
  const saveIntervals = new Map<string, NodeJS.Timeout>();

  // y-socket.io emits "document-update" with (doc: Document, update: Uint8Array)
  // where Document extends Y.Doc and has a .name property (the room name string).
  yServer.on(
    "document-update",
    (doc: Y.Doc & { name?: string }, _update: Uint8Array) => {
      const docName = (doc as any).name as string | undefined;
      if (!docName) return;

      // Clear existing timeout for this document
      const existing = saveIntervals.get(docName);
      if (existing) clearTimeout(existing);

      // Set new timeout for debounced save
      const timeout = setTimeout(() => {
        void lockedWrite(docName, doc);
        saveIntervals.delete(docName);
      }, persistenceInterval);

      saveIntervals.set(docName, timeout);
    }
  );

  // When last user disconnects, mark room as closing.
  // The library then calls persistence.writeState() (which we intercept above
  // to run createSnapshot instead) followed by doc.destroy().
  yServer.on(
    "all-document-connections-closed",
    (docOrArray: Y.Doc | Y.Doc[]) => {
      const doc = Array.isArray(docOrArray) ? docOrArray[0] : docOrArray;
      if (!doc) return;
      const docName = (doc as any).name as string;
      if (!docName) return;

      // Cancel any pending debounced save — the library's writeState will handle it
      const pendingSave = saveIntervals.get(docName);
      if (pendingSave) {
        clearTimeout(pendingSave);
        saveIntervals.delete(docName);
      }

      // Mark this room as closing so persistence.writeState triggers createSnapshot
      closingRooms.add(docName);
      console.log(`[Yjs] Room closing: ${docName}`);
    }
  );

  console.log("[Yjs] Server ready ✅");
  console.log(`  - Persistence interval: ${persistenceInterval}ms`);
  console.log(`  - Auto-save: ✅ (debounced)`);
  console.log(`  - Garbage collection: ✅`);

  /** Flush all pending debounced saves — bypasses the debounce timer. */
  const flushAll = async (): Promise<void> => {
    const docs = (yServer as any).documents as Map<string, Y.Doc> | undefined;
    const flushPromises: Promise<void>[] = [];
    for (const [docName, timeout] of saveIntervals.entries()) {
      clearTimeout(timeout);
      saveIntervals.delete(docName);
      const doc = docs?.get(docName);
      if (doc) {
        flushPromises.push(
          lockedWrite(docName, doc).catch((err) => {
            console.error(
              `[Yjs] flushAll writeState failed for ${docName}:`,
              err
            );
          })
        );
      }
    }
    if (flushPromises.length > 0) {
      console.log(`[Yjs] Flushing ${flushPromises.length} pending save(s)...`);
      await Promise.allSettled(flushPromises);
      console.log("[Yjs] Flush complete");
    }
  };

  // A destroyed room is no longer the board: the next write goes to the file.
  yServer.on("document-destroy", (doc: Y.Doc & { name?: string }) => {
    const docName = doc?.name;
    if (docName && boundWhiteboards.get(docName) === doc) {
      boundWhiteboards.delete(docName);
    }
  });

  /**
   * The place door's write, under the room's lock:
   *  - OPEN room (loaded): one Y transaction in the live doc, which every
   *    client receives, then saved at once (a reported write is on disk).
   *    A room closing meanwhile is still safe: its final save either ran
   *    before (this save writes the doc with the records) or runs after (it
   *    saves the doc that holds them).
   *  - CLOSED: the stored file is loaded into a scratch doc exactly as a room
   *    would load it (`bindState`), the records applied, and saved back. A
   *    person opening the board meanwhile waits on the lock in `bindState`
   *    and loads the result.
   *  - A room, or a stored file, that failed to load takes no write.
   */
  const applyWhiteboardRecords = async (
    roomName: string,
    request: YjsRoomApplyRequest
  ): Promise<YjsRoomApplyReply> => {
    try {
      return await withRoomLock(roomName, async () => {
        const live =
          boundWhiteboards.get(roomName) ??
          (
            yServer as unknown as { documents: Map<string, Y.Doc> }
          ).documents.get(roomName);
        if (live) {
          if (whiteboardLoadFailed(live)) {
            throw new WhiteboardApplyError(
              "load_failed",
              `${WHITEBOARD_LOAD_FAILED_MESSAGE} It takes no write until everyone has left the board.`
            );
          }
          const done = applyBoardRecords(live, request.documentId, request);
          if (done.put + done.patched + done.removed > 0) {
            assertSaved(
              await persistence.saveWhiteboardRoom(roomName, live, {
                emptiedByApply: done.emptied,
              }),
              roomName
            );
          }
          const { emptied: _e, ...counts } = done;
          return { roomId: roomName, applied: true, target: "live", ...counts };
        }
        const scratch = Object.assign(new Y.Doc(), { name: roomName });
        try {
          await persistence.bindState(roomName, scratch);
          if (whiteboardLoadFailed(scratch)) {
            throw new WhiteboardApplyError(
              "load_failed",
              WHITEBOARD_LOAD_FAILED_MESSAGE
            );
          }
          const done = applyBoardRecords(scratch, request.documentId, request);
          if (done.put + done.patched + done.removed > 0) {
            assertSaved(
              await persistence.saveWhiteboardRoom(roomName, scratch, {
                emptiedByApply: done.emptied,
              }),
              roomName
            );
          }
          const { emptied: _e, ...counts } = done;
          return {
            roomId: roomName,
            applied: true,
            target: "stored",
            ...counts,
          };
        } finally {
          scratch.destroy();
        }
      });
    } catch (err) {
      if (err instanceof RoomLockTimeoutError) {
        throw new WhiteboardApplyError("timeout", err.message);
      }
      throw err;
    }
  };

  const noteDocumentReplaced: YjsServerInstance["noteDocumentReplaced"] = (
    documentId,
    revision
  ) => {
    const live = (
      yServer as unknown as { documents: Map<string, Y.Doc> }
    ).documents.get(documentId);
    return live ? markRoomReplaced(live, revision) : "no-room";
  };

  const server = yServer as unknown as YjsServerInstance;
  server.noteDocumentReplaced = noteDocumentReplaced;
  server.flushAll = flushAll;
  server.openSockets = () => openSockets as Set<unknown> as Set<SweptYjsSocket>;
  server.applyWhiteboardRecords = applyWhiteboardRecords;
  return server;
}
