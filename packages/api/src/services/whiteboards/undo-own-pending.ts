/**
 * Undo an agent's change to its OWN PENDING whiteboard pieces: put back what
 * the change replaced or removed, as recorded on its receipt
 * (`materialized.boardPieces`, stamped by `placeOnBoard`).
 *
 * Decided by the realtime server under the room's lock (`planBoardRestore`):
 * a piece kept or changed since is left as it is and named. Floor: the
 * person undoing must be able to edit the board.
 */

import type { BoardUndoEntry } from "@synap-core/types/whiteboard";
import {
  BoardPlaceError,
  applyToBoard,
  boardPlaceErrorToTrpc,
  resolveBoardForApprover,
} from "./place-on-board.js";

/** `data.materialized.boardPieces` of a receipt. */
export interface BoardPiecesRecord {
  viewId: string;
  pieces: BoardUndoEntry[];
}

export async function undoBoardPieces(input: {
  record: BoardPiecesRecord;
  /** The person undoing. */
  userId: string;
}): Promise<{ restored: string[]; left: string[] }> {
  try {
    const board = await resolveBoardForApprover(
      input.record.viewId,
      input.userId
    );
    const reply = await applyToBoard(board, {
      restore: input.record.pieces,
      origin: `synap-undo:${input.userId}`,
    });
    return { restored: reply.restored ?? [], left: reply.left ?? [] };
  } catch (err) {
    throw err instanceof BoardPlaceError ? boardPlaceErrorToTrpc(err) : err;
  }
}
