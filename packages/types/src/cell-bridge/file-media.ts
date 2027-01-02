/**
 * One stored video or sound a frame plays (`files.media`, frame contract 83).
 *
 * Such a cell's policy lets it play a `blob:` it holds and no address
 * (`media-src blob:`, `buildCellModuleFrameCsp`), so the HOST hands it over:
 *
 *   1. the pod checks the viewer may read the file, and its type and size, and
 *      answers {@link FileMediaRow}: no address, no key, no bytes;
 *   2. the host fetches the bytes through the pod's own file door, with the
 *      person's session, and hands the frame a `Blob` ({@link FileMediaAnswer}).
 *
 * A `Blob` crosses `postMessage` by reference: a large file is never written
 * as JSON, which is why this is not `files.image`. A host that does not do
 * step 2 answers an error (`cellBridgeAnswer`), never a row with no bytes.
 */

import {
  INLINE_AUDIO_MIME_TYPES,
  INLINE_VIDEO_MIME_TYPES,
} from "../presentation/index.js";

/**
 * The types a frame is handed: the same two lists a `<video>` and an
 * `<audio>` of the console may play. A media element only decodes its bytes;
 * it never runs them as a document.
 */
export const FILE_MEDIA_FRAME_MIME_TYPES: readonly string[] = [
  ...INLINE_VIDEO_MIME_TYPES,
  ...INLINE_AUDIO_MIME_TYPES,
];

/** The largest file handed over (bytes): the frame holds it in memory. */
export const FILE_MEDIA_FRAME_MAX_BYTES = 200 * 1024 * 1024;

/** What a frame reads when the file is larger than that. */
export const FILE_MEDIA_TOO_LARGE =
  "This file is too large to play here. Use a lighter copy of it.";
/** What a frame reads when the file is not a video or a sound it may play. */
export const FILE_MEDIA_NOT_PLAYABLE =
  "This file is not a video or a sound a frame can play.";
/** What a frame reads when its host did not fetch the bytes. */
export const FILE_MEDIA_NO_BYTES = "This file could not be handed to the page.";

/** Whether a declaration (`storedDeclaredReads`) names `files.media`. */
export function declaresFrameMedia(
  reads: ReadonlyArray<{ op: string }> | null
): boolean {
  return (reads ?? []).some((r) => r.op === "files.media");
}

/**
 * May this cell's frame play what it is handed: the POD's word on the row
 * (`widgetDefinitions.get`), which knows the bundle it came from. The stored
 * row alone does not say it: a cell installed from the marketplace is
 * `installed` too, and may declare any read.
 */
export function cellPlaysMedia(row: unknown): boolean {
  return (
    !!row &&
    typeof row === "object" &&
    (row as { playsMedia?: unknown }).playsMedia === true
  );
}

/** A stored type without its parameters, lower case; "" when there is none. */
export function bareMediaType(mimeType: unknown): string {
  return typeof mimeType === "string"
    ? mimeType.toLowerCase().split(";")[0]!.trim()
    : "";
}

/** True only for a type a frame is handed to play. */
export function isFrameMediaMimeType(mimeType: unknown): boolean {
  return FILE_MEDIA_FRAME_MIME_TYPES.includes(bareMediaType(mimeType));
}

/** The pod's answer: the viewer may play this file. `size` null: not stored. */
export interface FileMediaRow {
  id: string;
  mimeType: string;
  size: number | null;
}

/** What the frame receives: the row, and the file itself. */
export interface FileMediaAnswer {
  id: string;
  mimeType: string;
  size: number;
  blob: Blob;
}

/**
 * The host's answer as the frame may have it: these four fields and nothing
 * else the host held (an address never rides along), or null when it has no
 * bytes, a type a frame may not play, or too many bytes.
 */
export function fileMediaAnswer(data: unknown): FileMediaAnswer | null {
  const a = (data ?? {}) as Partial<Record<keyof FileMediaAnswer, unknown>>;
  if (typeof Blob === "undefined" || !(a.blob instanceof Blob)) return null;
  if (typeof a.id !== "string" || !isFrameMediaMimeType(a.mimeType))
    return null;
  if (a.blob.size > FILE_MEDIA_FRAME_MAX_BYTES) return null;
  const mimeType = bareMediaType(a.mimeType);
  return {
    id: a.id,
    mimeType,
    size: a.blob.size,
    // The type the pod checked, never the one the bytes were served with.
    blob:
      a.blob.type === mimeType
        ? a.blob
        : a.blob.slice(0, a.blob.size, mimeType),
  };
}
