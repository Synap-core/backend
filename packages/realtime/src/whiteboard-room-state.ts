/**
 * Server-only state of whiteboard rooms: whether the room failed to load the
 * board's saved content.
 *
 * WHY HERE AND NOT IN THE Y.DOC. A key in the shared document (the
 * `synap-room.loadError` mark document rooms use) is a value every client
 * receives, keeps (the whiteboard client persists its Y.Doc in IndexedDB) and
 * sends back. A client that once opened a failed board would carry the mark
 * into a later, HEALTHY room and fail it: its editors' strokes dropped, its
 * saves refused, its reads answered "unreadable". So the flag lives on the
 * server, keyed by the room's Y.Doc, set ONLY by `bindState` when a load fails
 * and gone with the doc when the room closes (the next open loads again).
 * Clients learn it from `yjs-access {access:"read", reason:"load-failed"}`;
 * the board read door learns it from the bridge's state reply
 * (`YjsRoomStateReply.loadFailed`).
 *
 * NO IN-ROOM RETRY (deliberate). Reloading a failed room while sockets are in
 * it is not safe: every update those sockets sent was dropped, so their later
 * updates depend on operations the server never applied and Yjs would hold
 * them pending forever (silently lost edits); forcing a resync needs a
 * server-side disconnect, which the socket.io client does not auto-reconnect.
 * The room loads again once every socket has left (y-socket.io destroys the
 * doc). A safe retry is a follow-up: it needs the client to resync on heal.
 *
 * WHAT PEOPLE SEE MEANWHILE (until the client follow-up lands): the whiteboard
 * client (synap-app `whiteboard/hooks/room-access.ts`) reads only `access`
 * from `yjs-access`, not `reason`, so a failed room shows an EMPTY, READ-ONLY
 * board, with no "could not load" wording and nothing telling anyone to close
 * the board. It stays that way until EVERY tab that has the board open closes
 * it; only then does the next open load the board again.
 */

import type * as Y from "yjs";
import { withoutRecordCopy } from "@synap-core/types/whiteboard";
import { ROOM_META_KEYS, roomMeta } from "./document-room.js";

/** What the room says when a whiteboard's saved content failed to load. */
export const WHITEBOARD_LOAD_FAILED_MESSAGE =
  "The board's saved content could not be loaded.";

export interface WhiteboardLoadFailure {
  message: string;
  /** When the load failed (ms since epoch). */
  at: number;
}

const failedRooms = new WeakMap<Y.Doc, WhiteboardLoadFailure>();

/** Record that this room's load FAILED (only `bindState` calls it). */
export function markWhiteboardLoadFailed(
  doc: Y.Doc,
  message: string = WHITEBOARD_LOAD_FAILED_MESSAGE,
  now: number = Date.now()
): void {
  failedRooms.set(doc, { message, at: now });
}

/**
 * Did this whiteboard room fail to load? Such a room holds no board: it takes
 * no client write and is never saved over the stored file.
 */
export function whiteboardLoadFailed(doc: Y.Doc): boolean {
  return failedRooms.has(doc);
}

/** The failure, for the bridge's state reply; undefined for a loaded room. */
export function whiteboardLoadFailure(
  doc: Y.Doc
): WhiteboardLoadFailure | undefined {
  return failedRooms.get(doc);
}

/**
 * Keep a room free of the copies older boards and older apps hold of the
 * records their cards show (`withoutRecordCopy`), whichever way a card comes
 * in: the load, a client's update, a restored version, the place door. Only
 * the records a transaction touched are looked at. Yjs drops what is replaced
 * (the room collects garbage), so the next person to open the board never
 * receives it; those already on it do, for the moment before the clean one.
 */
export function keepRecordCopiesOut(doc: Y.Doc, records: Y.Map<unknown>): void {
  records.observe((event) => {
    const clean: Array<[string, unknown]> = [];
    for (const id of event.keysChanged as Set<string>) {
      const record = records.get(id);
      const without = withoutRecordCopy(record);
      if (without !== record) clean.push([id, without]);
    }
    if (clean.length === 0) return;
    doc.transact(() => {
      for (const [id, record] of clean) records.set(id, record);
    });
  });
}

/** A room's records as text, whatever order they came in: to tell a change. */
export function boardText(records: Y.Map<unknown>): string {
  return JSON.stringify(
    [...records.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );
}

/** What the stored file holds, per room: as loaded, then as last saved. */
const onDisk = new WeakMap<Y.Doc, { text: string | null; saved: boolean }>();

/** Record what the file holds now; `saved`: this room wrote it. */
export function noteBoardOnDisk(
  doc: Y.Doc,
  text: string,
  saved: boolean
): void {
  onDisk.set(doc, { text, saved });
}

/** A write is on its way: until it is known to be done, the file is unknown. */
export function forgetBoardOnDisk(doc: Y.Doc): void {
  onDisk.set(doc, { text: null, saved: hasSavedBoard(doc) });
}

/** Is `text` what the file already holds? Then there is nothing to save. */
export const isBoardOnDisk = (doc: Y.Doc, text: string): boolean =>
  onDisk.get(doc)?.text === text;

/** Did this room write its file at least once? */
export const hasSavedBoard = (doc: Y.Doc): boolean =>
  onDisk.get(doc)?.saved === true;

/** Is this Y.Doc a whiteboard room (`whiteboard-<documentId>`)? */
export function isWhiteboardRoom(doc: Y.Doc): boolean {
  const name = (doc as Y.Doc & { name?: unknown }).name;
  return typeof name === "string" && name.startsWith("whiteboard-");
}

/**
 * Remove a `synap-room.loadError` key from a whiteboard room. The server never
 * writes it there (see above); one can only arrive from a client or from a
 * legacy `yjs:` body, and it means nothing in a whiteboard room. Removing it
 * also clears it from every client's copy as the change syncs. Document rooms
 * keep their own contract: the key is theirs.
 */
export function stripWhiteboardLoadErrorKey(doc: Y.Doc): void {
  if (!isWhiteboardRoom(doc)) return;
  const meta = roomMeta(doc);
  if (!meta.has(ROOM_META_KEYS.loadError)) return;
  doc.transact(() => meta.delete(ROOM_META_KEYS.loadError));
}
