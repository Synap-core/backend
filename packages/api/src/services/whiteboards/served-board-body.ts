/**
 * A board's stored body as a DOCUMENT read hands it out (the document's
 * content, one of its versions): without the copies older boards hold of the
 * records their cards show (`record-copy.ts`), which a reader of the board may
 * have no right to read. Everything else is as stored.
 *
 * Three forms were ever stored: the JSON body, the old `yjs:<base64>` editor
 * state, and a saved version, which is the realtime server's state reply
 * (`{ state: <base64> }`), itself in base64. null: none of them, so what it
 * holds is unknown and it is not handed out.
 */

import * as Y from "yjs";
import { getViewCategory } from "@synap-core/types/views";
import {
  boardStoreMapName,
  boardTextWithoutRecordCopies,
  withoutRecordCopy,
} from "@synap-core/types/whiteboard";

/** Is a document of this type a board (as the realtime room decides it)? */
export const isBoardDocument = (type: string): boolean =>
  getViewCategory(type) === "canvas";

const OLD_STATE_PREFIX = "yjs:";

/** The editor state (base64) without the copies; null when it is not one. */
function cleanState(base64: string, documentId: string): string | null {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, new Uint8Array(Buffer.from(base64, "base64")));
    // Yjs keeps what it cannot place and says nothing: a part is unread.
    if (doc.store.pendingStructs || doc.store.pendingDs) return null;
    const records = doc.getMap(boardStoreMapName(documentId));
    doc.transact(() => {
      for (const [id, record] of [...records.entries()]) {
        const clean = withoutRecordCopy(record);
        if (clean !== record) records.set(id, clean);
      }
    });
    return Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

function savedState(body: string): Record<string, unknown> | null {
  try {
    const reply: unknown = JSON.parse(
      Buffer.from(body, "base64").toString("utf-8")
    );
    return typeof reply === "object" && reply !== null
      ? (reply as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function servedBoardBody(
  body: string,
  documentId: string
): string | null {
  if (body === "") return body;
  if (body.startsWith(OLD_STATE_PREFIX)) {
    const state = cleanState(body.slice(OLD_STATE_PREFIX.length), documentId);
    return state === null ? null : OLD_STATE_PREFIX + state;
  }
  const json = boardTextWithoutRecordCopies(body);
  if (json !== null) return json;
  const reply = savedState(body);
  if (typeof reply?.state !== "string") return null;
  const state = cleanState(reply.state, documentId);
  return state === null
    ? null
    : Buffer.from(JSON.stringify({ ...reply, state })).toString("base64");
}
