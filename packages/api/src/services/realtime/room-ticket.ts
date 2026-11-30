/**
 * The room ticket door (0438, board lane wb-room; founder decisions of 18 Nov
 * 2026, session 52ce3ee9: "Apps open live rooms: Yes").
 *
 * A pod app holds its person's connection token on its own server. To open a
 * document's live Yjs room from the browser it asks this door for a TICKET:
 * 60 s, single use, bound to the person, ONE document and the most the socket
 * may do there. The `/yjs` gate claims it once and gives the socket the lesser
 * of the ticket's access and the document's floor at that moment
 * (`packages/realtime/src/yjs-server.ts`, `authorizeTicketRoomAccess`).
 *
 * The access, decided here because only this request carries the grant:
 *   read — the document's floor admits the person (`resolveDocumentRoomAccess`,
 *          the same predicate the `/yjs` gate asks) AND the connection's grant
 *          reads it: that predicate reads through `scopedDb`, which ANDs the
 *          request's grant (`grantReadPredicate`; a view-owned canvas is read
 *          through its view). A document the grant does not read is "not
 *          found", as on every narrowed door.
 *   edit — the floor says edit, the caller holds `hub-protocol.write`, and the
 *          grant permits writing that body: `document.update` on the document
 *          (its space), or, for a canvas, `view.update_content` on the view
 *          that owns it (the permission the board's REST save asks,
 *          `views.updateContent`). Otherwise read.
 * A caller may ask for less (`access: "read"`), never more.
 *
 * WHO may ask: a key held by a person (a pod app's `app_person` connection
 * token first of all). An agent never gets a live room — its writes are
 * proposals (`checkPermissionOrPropose`), and a room writes directly. A
 * signed-in person on a client that holds their token (the Synap app: a
 * Kratos session token, a device token) opens the room with it and needs no
 * ticket. Both are refused at the Hub route.
 *
 * SESSION TICKETS (0470, design 03ceae14 §2, founder default Q1): pod admin
 * is signed in with the Kratos COOKIE, so its page holds no token for the
 * `/yjs` handshake. Its session asks tRPC `realtime.roomTicket` instead,
 * naming the ONE cell its frame relays the room to (`forCell`). The ticket is
 * the same row and the same rules: one person, one document, 60 s, one use,
 * the access decided here from the person's own floor (a session carries no
 * grant) and lowered again by the gate. `issueSessionRoomTicket` refuses
 * first unless that cell may hold a live room (`cellMayOpenRoom`).
 */
import {
  and,
  db,
  eq,
  getRequestGrant,
  isNull,
  type KeyGrant,
} from "@synap/database";
import {
  documents,
  rendererBundles,
  views,
  widgetDefinitions,
} from "@synap/database/schema";
import {
  mintRoomTicket,
  type RoomTicketHolder,
} from "@synap/database/realtime-room-tickets";
import { getViewCategory } from "@synap-core/types/views";
import { resolveDocumentRoomAccess } from "../../utils/document-edit-access.js";
import { grantDeniedKey } from "../../utils/grant-write-check.js";

export type RoomTicketAccess = "read" | "edit";

/**
 * `apiKeyId`: the connection key asking (the socket lives no longer than it);
 * or `forCell`: the cell a signed-in session asks for (0470). Exactly one.
 */
export type RoomTicketRequest = {
  userId: string;
  documentId: string;
  /** May the caller write at all (a key: `hub-protocol.write`)? */
  mayWrite: boolean;
  /** Ask for less than the most allowed. */
  access?: RoomTicketAccess;
} & RoomTicketHolder;

export type RoomTicketResult =
  | {
      ok: true;
      ticket: string;
      expiresAt: Date;
      userId: string;
      documentId: string;
      /** `whiteboard-<id>` for a canvas document, `<id>` otherwise. */
      room: string;
      access: RoomTicketAccess;
    }
  | { ok: false; reason: "not_found" };

/** The `/yjs` room of a document of this type (`parseRoomName` in realtime). */
export function roomNameFor(documentId: string, documentType: string): string {
  return getViewCategory(documentType) === "canvas"
    ? `whiteboard-${documentId}`
    : documentId;
}

/** May this grant write the body of this document? (no grant = a person). */
async function grantWritesBody(
  grant: KeyGrant | undefined,
  doc: { id: string; workspaceId: string | null },
  canvas: boolean
): Promise<boolean> {
  if (!grant) return true;
  const asDocument = await grantDeniedKey(
    {
      subjectType: "document",
      action: "update",
      workspaceId: doc.workspaceId,
      data: { id: doc.id },
    },
    grant
  );
  if (!asDocument) return true;
  if (!canvas) return false;
  const view = await db.query.views.findFirst({
    where: eq(views.documentId, doc.id),
    columns: { id: true, workspaceId: true, projectId: true },
  });
  if (!view) return false;
  const asView = await grantDeniedKey(
    {
      subjectType: "view",
      action: "updateContent",
      workspaceId: view.workspaceId,
      projectId: view.projectId,
      data: { id: view.id },
    },
    grant
  );
  return !asView;
}

/** Issue a ticket for one document's live room, or say it is not found. */
export async function issueRoomTicket(
  req: RoomTicketRequest
): Promise<RoomTicketResult> {
  // Grant-aware: reads through scopedDb under the request's grant.
  const floor = await resolveDocumentRoomAccess(req.userId, req.documentId);
  if (floor === "none") return { ok: false, reason: "not_found" };
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, req.documentId),
    columns: { id: true, type: true, workspaceId: true },
  });
  if (!doc) return { ok: false, reason: "not_found" };
  const canvas = getViewCategory(doc.type) === "canvas";

  const access: RoomTicketAccess =
    req.access !== "read" &&
    floor === "edit" &&
    req.mayWrite &&
    (await grantWritesBody(getRequestGrant(), doc, canvas))
      ? "edit"
      : "read";

  const { ticket, expiresAt } = await mintRoomTicket(db, {
    userId: req.userId,
    documentId: doc.id,
    access,
    ...(req.apiKeyId ? { apiKeyId: req.apiKeyId } : { forCell: req.forCell! }),
  });
  return {
    ok: true,
    ticket,
    expiresAt,
    userId: req.userId,
    documentId: doc.id,
    room: roomNameFor(doc.id, doc.type),
    access,
  };
}

/**
 * The write a cell declares to be handed a document's live room by its host
 * (design 03ceae14 §2, bridge contract v5). Matched against the cell's stored
 * declaration (`widget_definitions.writes`) as stored.
 */
export const DOCUMENT_ROOM_OP = "document.room";

/** A renderer bundle's cell type key: `cell:<bundle slug>:<cell key>`. */
const BUNDLE_CELL_TYPE_KEY = /^cell:([^:]+):(.+)$/;

/** Bundles from this catalog source may declare `document.room` (v1). */
const ROOM_BUNDLE_SOURCE = "synap";

/** Does a stored declaration (`widget_definitions.writes`) name the room? */
export function declaresDocumentRoom(stored: unknown): boolean {
  return (
    Array.isArray(stored) &&
    stored.some(
      (entry) =>
        !!entry &&
        typeof entry === "object" &&
        (entry as { op?: unknown }).op === DOCUMENT_ROOM_OP
    )
  );
}

/**
 * May a frame of this cell type be handed a document's live room? A room
 * write is direct, not a proposal (the threat model of design 03ceae14 §2),
 * so in v1 only a cell of an installed renderer bundle from the `synap`
 * source may: the pod-wide, active cell `cell:<slug>:<key>` declares
 * `document.room`, still holds the trust its install gave it (`installed`: a
 * later define over the same key that omits `writes` keeps the stored
 * declaration but drops the trust to `generated`), and the bundle `<slug>`
 * came from source `synap`. A space's own cell of the same key never counts.
 */
export async function cellMayOpenRoom(typeKey: string): Promise<boolean> {
  const match = BUNDLE_CELL_TYPE_KEY.exec(typeKey);
  if (!match) return false;
  const [cell] = await db
    .select({ writes: widgetDefinitions.writes })
    .from(widgetDefinitions)
    .where(
      and(
        eq(widgetDefinitions.typeKey, typeKey),
        isNull(widgetDefinitions.workspaceId),
        eq(widgetDefinitions.isActive, true),
        eq(widgetDefinitions.trustLevel, "installed")
      )
    )
    .limit(1);
  if (!cell || !declaresDocumentRoom(cell.writes)) return false;
  const [bundle] = await db
    .select({ source: rendererBundles.source })
    .from(rendererBundles)
    .where(eq(rendererBundles.slug, match[1]!))
    .limit(1);
  return bundle?.source === ROOM_BUNDLE_SOURCE;
}

export interface SessionRoomTicketRequest {
  /** The signed-in person (a Kratos session: no key, no grant). */
  userId: string;
  documentId: string;
  /** The cell type key of the frame the host relays the room to. */
  forCell: string;
  /** Ask for less than the most allowed. */
  access?: RoomTicketAccess;
}

export type SessionRoomTicketResult =
  RoomTicketResult | { ok: false; reason: "cell_undeclared" };

/**
 * A ticket for a signed-in session's host to relay ONE document's live room
 * to the frame of `forCell` (0470). The cell is checked first, so a refusal
 * says nothing about the document. The access is the person's own floor: a
 * session holds no grant and may write (`mayWrite`), and the room's gate
 * lowers it again when the ticket is claimed.
 */
export async function issueSessionRoomTicket(
  req: SessionRoomTicketRequest
): Promise<SessionRoomTicketResult> {
  if (!(await cellMayOpenRoom(req.forCell))) {
    return { ok: false, reason: "cell_undeclared" };
  }
  return issueRoomTicket({
    userId: req.userId,
    documentId: req.documentId,
    mayWrite: true,
    access: req.access,
    forCell: req.forCell,
  });
}
