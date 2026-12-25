/**
 * A board's file as it was before the first save that rewrites it, kept ONCE
 * beside it. Nothing serves it: it is there for the operator to restore, and
 * goes when the board is deleted (`withBoardCopies`).
 */
import { isStorageObjectNotFound, type IFileStorage } from "./interface.js";

const originalKey = (boardKey: string) => `${boardKey}.original`;

/** Keeps `body` unless an original is there already; throws when unsure. */
export async function keepBoardOriginal(
  storage: Pick<IFileStorage, "downloadBuffer" | "upload">,
  boardKey: string,
  body: Buffer
): Promise<void> {
  const key = originalKey(boardKey);
  try {
    await storage.downloadBuffer(key);
    return;
  } catch (error) {
    if (!isStorageObjectNotFound(error)) throw error;
  }
  await storage.upload(key, body, { contentType: "application/json" });
}

/**
 * A stored key and, for a board's, the copies kept beside it: all go together.
 * A board is at `users/<user>/whiteboards/<id>.json` (`buildPath`), or at
 * `whiteboards/<user>/<id>.json` (the realtime server's own, for an old one).
 */
export function withBoardCopies(key: string): string[] {
  return /(?:^|\/)whiteboards\/(?:[^/]+\/)?[^/]+\.json$/.test(key)
    ? [key, `${key}.bak`, originalKey(key)]
    : [key];
}
