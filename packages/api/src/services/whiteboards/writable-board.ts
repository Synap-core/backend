/**
 * A whole board a caller sends (`views.create`, `views.save`,
 * `views.updateContent`, and the agents' door before it files a request): it
 * must be one a room can open again. Read as the next read will, and refused
 * BEFORE anything is filed or written, in words the caller can act on.
 */
import { TRPCError } from "@trpc/server";
import {
  boardContentReferences,
  readStoredBoardBody,
} from "@synap-core/types/whiteboard";

export const VALID_BOARD_STORE =
  '`store` maps each tldraw record\'s id to that record, for example {"page:page":{"id":"page:page","typeName":"page","name":"Page 1","index":"a1","meta":{}},"shape:a":{"id":"shape:a","typeName":"shape","type":"geo","parentId":"page:page","index":"a1","x":0,"y":0,"rotation":0,"isLocked":false,"opacity":1,"props":{…},"meta":{}}}. For an empty board send `store: {}`.';

/** `getSnapshot` of tldraw 2.x: `{ document: { store, schema }, session }`. */
function isTldrawSnapshot(content: unknown): boolean {
  const store = (content as { store?: { document?: { store?: unknown } } })
    ?.store?.document?.store;
  return typeof store === "object" && store !== null;
}

/** The records this content will be read back as; refused when none can be. */
export function assertWritableBoard(content: unknown): Record<string, unknown> {
  try {
    return readStoredBoardBody(
      JSON.parse(JSON.stringify(boardContentReferences(content)))
    ).records;
  } catch (error) {
    const why = isTldrawSnapshot(content)
      ? "it is tldraw's own snapshot (`getSnapshot`); send its `document.store` as `store`"
      : (error as Error).message.replace(/^[^:]*: /, "");
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `This content is not a board: ${why}. Nothing was written. ${VALID_BOARD_STORE}`,
    });
  }
}
