/**
 * A live board holds references only (`@synap-core/types/whiteboard`
 * `boardReferences`), whoever writes to it: the stored file as it loads, an
 * app that still sends a copy, a browser that comes back with an older one.
 *
 * The write and its correction are ONE Y transaction. Y.js drops what a
 * transaction itself replaced before it encodes the update, so what is sent to
 * the room never carries it; two transactions would send it, then correct it.
 */
import type * as Y from "yjs";
import {
  BOARD_SHAPE_TYPES,
  boardRecordReference,
  boardReferences,
  boardStoreMapName,
  isBoardRecord,
} from "@synap-core/types/whiteboard";
import { isWhiteboardRoom } from "./whiteboard-room-state.js";

type Rec = Record<string, unknown>;

/** A slide's name depends on the page it holds, so these are judged with the whole board. */
const JUDGED_TOGETHER: unknown[] = [
  BOARD_SHAPE_TYPES.artboard,
  BOARD_SHAPE_TYPES.cell,
];

/** Runs `write` on a room's doc; in a whiteboard room, what it changed is kept as references. */
export function writeAsReferences(doc: Y.Doc, write: () => void): void {
  if (!isWhiteboardRoom(doc)) return write();
  const { name } = doc as Y.Doc & { name: string };
  const records = doc.getMap<Rec>(
    boardStoreMapName(name.slice("whiteboard-".length))
  );
  doc.transact(() => {
    const before = new Map(records.entries());
    write();
    const changed = [...records.entries()].filter(
      ([id, record]) => before.get(id) !== record
    );
    const board = changed.some(([, r]) => JUDGED_TOGETHER.includes(r?.type))
      ? boardReferences(Object.fromEntries(records.entries()))
      : null;
    for (const [id, record] of changed) {
      // Not a record: no board reads it, and no reader is sent it.
      if (!isBoardRecord(id, record) && !record) {
        records.delete(id);
        continue;
      }
      const reference = board ? board[id]! : boardRecordReference(record);
      if (JSON.stringify(reference) !== JSON.stringify(record))
        records.set(id, reference);
    }
  });
}
