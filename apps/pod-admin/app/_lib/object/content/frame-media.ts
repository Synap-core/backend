/**
 * The host's half of `files.media` (`@synap-core/types/cell-bridge`
 * `file-media.ts`): the pod said the person may play this file; the console
 * fetches it through the pod's own file door, as the person, and hands the
 * frame the bytes. The signed address stays here: the frame never reads it.
 */

import {
  CELL_BRIDGE_READ_WAIT_MS,
  FILE_MEDIA_FRAME_MAX_BYTES,
  FILE_MEDIA_TOO_LARGE,
  type FileMediaAnswer,
  type FileMediaRow,
} from "@synap-core/types/cell-bridge";
import { podUrlOrNull } from "../../../../lib/pod-address";
import { signingPath } from "../../media/stored-media-model";
import { signStoredMedia } from "../../media/use-stored-media";

const MEDIA_WAIT_MS = CELL_BRIDGE_READ_WAIT_MS["files.media"] ?? 300_000;
const NOT_LOADED = "This file could not be loaded. Try again.";

/** Files fetched at once, over every frame: each may weigh the whole cap. */
const AT_ONCE = 2;
let fetching = 0;
const waiting: Array<() => void> = [];

async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  if (fetching >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else fetching += 1;
  try {
    return await run();
  } finally {
    // The place goes straight to the next one, or is given back.
    const next = waiting.shift();
    if (next) next();
    else fetching -= 1;
  }
}

/** The body, counted as it arrives: past the cap the download stops. */
async function readUpTo(res: Response, max: number): Promise<Blob> {
  if (!res.body) throw new Error(NOT_LOADED);
  const reader = res.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks);
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error(FILE_MEDIA_TOO_LARGE);
    }
    chunks.push(value);
  }
}

export function frameMediaFile(
  row: FileMediaRow,
  podUrl: string | null = podUrlOrNull(),
  fetchImpl: typeof fetch = fetch,
  waitMs: number = MEDIA_WAIT_MS
): Promise<FileMediaAnswer> {
  // One clock, from the asking: past it the frame has stopped waiting, so
  // neither its turn, its signing nor its download may hold a place.
  const signal = AbortSignal.timeout(waitMs);
  const timed: typeof fetch = (input, init) =>
    fetchImpl(input, { ...init, signal });
  return inTurn(async () => {
    signal.throwIfAborted();
    const path = signingPath({ via: "stored", entityId: row.id });
    if (!podUrl || !path) throw new Error(NOT_LOADED);
    // Signed on the person's own floor: a second check, by the file door.
    const { url } = await signStoredMedia(podUrl, path, timed);
    // The address carries its own right to read: no cookie goes with it, and
    // the browser keeps neither the address nor the file.
    const res = await timed(url, { credentials: "omit", cache: "no-store" });
    if (!res.ok) throw new Error(NOT_LOADED);
    // The stored size can be absent or wrong: stop before the download.
    if (
      Number(res.headers.get("content-length")) > FILE_MEDIA_FRAME_MAX_BYTES
    ) {
      await res.body?.cancel();
      throw new Error(FILE_MEDIA_TOO_LARGE);
    }
    const blob = await readUpTo(res, FILE_MEDIA_FRAME_MAX_BYTES);
    return { id: row.id, mimeType: row.mimeType, size: blob.size, blob };
  });
}
