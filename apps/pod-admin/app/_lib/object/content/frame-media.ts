/**
 * The host's half of `files.media` (`@synap-core/types/cell-bridge`
 * `file-media.ts`): the pod said the person may play this file; the console
 * fetches it through the pod's own file door, as the person, and hands the
 * frame the bytes. The signed address stays here: the frame never reads it.
 */

import {
  FILE_MEDIA_FRAME_MAX_BYTES,
  FILE_MEDIA_TOO_LARGE,
  type FileMediaAnswer,
  type FileMediaRow,
} from "@synap-core/types/cell-bridge";
import { podUrlOrNull } from "../../../../lib/pod-address";
import { signingPath } from "../../media/stored-media-model";
import { signStoredMedia } from "../../media/use-stored-media";

const NOT_LOADED = "This file could not be loaded. Try again.";

export async function frameMediaFile(
  row: FileMediaRow,
  podUrl: string | null = podUrlOrNull(),
  fetchImpl: typeof fetch = fetch
): Promise<FileMediaAnswer> {
  const path = signingPath({ via: "stored", entityId: row.id });
  if (!podUrl || !path) throw new Error(NOT_LOADED);
  // Signed on the person's own floor: a second check, by the file door.
  const { url } = await signStoredMedia(podUrl, path, fetchImpl);
  // The address carries its own right to read: no cookie goes with it.
  const res = await fetchImpl(url, { credentials: "omit" });
  if (!res.ok) throw new Error(NOT_LOADED);
  // The stored size can be absent or wrong: stop before the download.
  if (Number(res.headers.get("content-length")) > FILE_MEDIA_FRAME_MAX_BYTES) {
    await res.body?.cancel();
    throw new Error(FILE_MEDIA_TOO_LARGE);
  }
  const blob = await res.blob();
  if (blob.size > FILE_MEDIA_FRAME_MAX_BYTES)
    throw new Error(FILE_MEDIA_TOO_LARGE);
  return { id: row.id, mimeType: row.mimeType, size: blob.size, blob };
}
