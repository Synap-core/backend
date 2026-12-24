/**
 * The image facts the media copies share: the decoder bounds
 * (`exceedsImageBounds`) the byte layer applies to every image it holds
 * (`acquire-media-bytes.ts`), and the result/failure types of an image fetch
 * the copies' ledgers record. The fetch itself is the byte layer's
 * (`fetchGuardedBytes` + the sniff in `acquire-media-bytes.ts`); the 25 MB a
 * copied image may weigh is `COPY_IMAGE_MAX_BYTES`
 * (`@synap-core/types/capability-media`).
 */

import type { RemoteFetchFailure } from "./remote-fetch.js";
import type { CopiedImageMime } from "./image-sniff.js";

/**
 * A decoder allocates width × height × 4 bytes whatever the file size: a tiny
 * crafted header can claim a 60k × 60k canvas (a decompression bomb for every
 * client that draws it). Refused past either bound.
 */
export const MEDIA_COPY_MAX_SIDE = 16_384;
export const MEDIA_COPY_MAX_PIXELS = 100_000_000;

/** Why an image was not fetched: the guarded door's reasons, or not an image. */
export type ImageFetchFailure = RemoteFetchFailure | "not_image";

export type ImageFetchResult =
  | {
      ok: true;
      bytes: Buffer;
      mime: CopiedImageMime;
      width?: number;
      height?: number;
    }
  | { ok: false; reason: ImageFetchFailure };

/** Past either decoder bound ({@link MEDIA_COPY_MAX_SIDE}, {@link MEDIA_COPY_MAX_PIXELS})? */
export function exceedsImageBounds(size: {
  width: number;
  height: number;
}): boolean {
  return (
    size.width > MEDIA_COPY_MAX_SIDE ||
    size.height > MEDIA_COPY_MAX_SIDE ||
    size.width * size.height > MEDIA_COPY_MAX_PIXELS
  );
}
