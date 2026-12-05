/**
 * The ONE signed-GET body of every S3 signer in this package (MinIO, R2 and
 * the legacy `R2Storage`), so they can never disagree on what a download URL
 * carries.
 *
 * A browser caches a file by its URL. A SigV4 URL embeds its signing time to
 * the second, so a URL minted per view is a new cache key per view and every
 * view re-downloads the bytes (finding 51a42f24). Here the signing time is
 * FLOORED to a window: every sign of the same object (same key, same lifetime,
 * same stored type) within one window yields the SAME URL, and the response
 * carries `Cache-Control: private, max-age=…`, so a second view is a browser
 * cache hit.
 *
 * Never more lenient than before: the URL is signed for exactly `expiresIn`
 * seconds from the window start, which is never after "now", so it expires
 * no later than a URL signed at "now" (it can expire up to one window sooner;
 * {@link signedGetWindow} says when, for the doors that report `expiresAt`).
 * Who may read is decided before signing, by the doors; this changes nothing
 * there. `max-age` is at most what the URL still has left when signed.
 */
import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { SignedGetObject } from "./interface.js";
import { attachmentDisposition, servedContentTypeOverride } from "./utils.js";

/** The longest signing window: URLs repeat for at most 15 minutes. */
export const SIGNED_GET_MAX_WINDOW_SECONDS = 15 * 60;

/** Where one signed GET sits in time. */
export interface SignedGetWindow {
  /** The SigV4 signing time: `now` floored to the window. */
  signingDate: Date;
  /** When the URL stops working: `signingDate + expiresIn`. Never after `now + expiresIn`. */
  expiresAt: Date;
  /** The served `max-age`: never more than the URL has left at any sign in the window. */
  maxAgeSeconds: number;
}

/**
 * The window of a signed GET of lifetime `expiresIn` (seconds) asked at `now`.
 * The window is a quarter of the lifetime, capped at
 * {@link SIGNED_GET_MAX_WINDOW_SECONDS}, so a URL always keeps at least three
 * quarters of the lifetime asked (1 h → 15 min window, at least 45 min left;
 * 15 min → 225 s window, at least 675 s left). Below 4 s, no window.
 */
export function signedGetWindow(
  expiresIn: number,
  now: Date = new Date()
): SignedGetWindow {
  const windowSeconds = Math.min(
    SIGNED_GET_MAX_WINDOW_SECONDS,
    Math.floor(expiresIn / 4)
  );
  const windowMs = Math.max(windowSeconds, 1) * 1000;
  const start = Math.floor(now.getTime() / windowMs) * windowMs;
  return {
    signingDate: new Date(start),
    expiresAt: new Date(start + expiresIn * 1000),
    maxAgeSeconds: Math.max(expiresIn - Math.max(windowSeconds, 1), 0),
  };
}

/**
 * Presign a GET of `key` in `bucket`. Always `attachment` (decision D10), a
 * script or style object served as plain text (`servedContentTypeOverride`),
 * and cacheable by the browser only (`private`) for {@link signedGetWindow}'s
 * `maxAgeSeconds`.
 */
export async function signGetObjectUrl(
  client: S3Client,
  bucket: string,
  key: string,
  expiresIn: number,
  object: SignedGetObject
): Promise<string> {
  const { signingDate, maxAgeSeconds } = signedGetWindow(expiresIn);
  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
    ResponseContentDisposition: attachmentDisposition(key),
    ResponseContentType: servedContentTypeOverride(object.contentType),
    ResponseCacheControl: `private, max-age=${maxAgeSeconds}`,
  });
  return await getSignedUrl(client, command, { expiresIn, signingDate });
}
