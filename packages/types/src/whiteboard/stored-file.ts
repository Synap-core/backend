/**
 * A board's stored file, read whole: the ONE reader of the realtime server (the
 * room) and of the agents' board read. Its own entry
 * (`@synap-core/types/whiteboard-file`), since it runs Yjs. Throws on
 * anything that is not a board (`readStoredBoardBody`) or was not read to its
 * end: nothing of a refused file may be in a doc people receive.
 */
import * as Y from "yjs";
import { boardStoreMapName } from "./records.js";
import { readStoredBoardBody, type StoredBoardBody } from "./stored-body.js";

/** The room's own marks (`ROOM_META_MAP`, `@synap/events/realtime-schemas`). */
const ROOM_META_MAP = "synap-room";

export interface StoredBoard extends StoredBoardBody {
  /** A legacy `yjs:` file's own editor state, to apply as it is. */
  state?: Uint8Array;
}

export function readStoredBoard(
  content: string,
  documentId: string
): StoredBoard {
  if (!content.startsWith("yjs:"))
    return readStoredBoardBody(JSON.parse(content));

  const text = content.slice(4).trim();
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text))
    throw new Error("the stored editor state is damaged");
  const state = new Uint8Array(Buffer.from(text, "base64"));
  const scratch = new Y.Doc();
  try {
    Y.applyUpdate(scratch, state);
    // Yjs keeps what it cannot place and says nothing: a part is missing.
    if (scratch.store.pendingStructs || scratch.store.pendingDs)
      throw new Error("the stored editor state is incomplete");
    const name = boardStoreMapName(documentId);
    const records = scratch.getMap(name).toJSON() as Record<string, unknown>;
    if (Object.keys(records).length > 0)
      return { ...readStoredBoardBody({ store: records }), state };
    // No records: a board only when it holds nothing but the room's own marks.
    for (const key of scratch.share.keys())
      if (key !== name && key !== ROOM_META_MAP)
        throw new Error("the stored editor state holds no board");
    return { records: {}, ignored: [], state };
  } finally {
    scratch.destroy();
  }
}
