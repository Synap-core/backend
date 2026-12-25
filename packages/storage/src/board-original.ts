/**
 * A board's file as it was before a save left something of it out, kept ONCE
 * beside it. Nothing serves it: it is there for the operator to restore.
 */
import { isStorageObjectNotFound, type IFileStorage } from "./interface.js";

/** Keeps `body` unless an original is there already; throws when unsure. */
export async function keepBoardOriginal(
  storage: Pick<IFileStorage, "downloadBuffer" | "upload">,
  boardKey: string,
  body: Buffer
): Promise<void> {
  const key = `${boardKey}.original`;
  try {
    await storage.downloadBuffer(key);
    return;
  } catch (error) {
    if (!isStorageObjectNotFound(error)) throw error;
  }
  await storage.upload(key, body, { contentType: "application/json" });
}
