/**
 * Response compression in the API itself, so every edge gets it.
 *
 * A pod behind Traefik (`SYNAP_EDGE=traefik`) never runs the Caddy `encode`
 * of `deploy/Caddyfile` (`synap update` skips Caddy on those edges), so its
 * large JSON reads (the work graph, entity lists) went out uncompressed. Here
 * the answer is gzipped (else deflate) by `hono/compress` when the client
 * accepts it; an outer Caddy or Traefik never re-encodes an answer that
 * already has a Content-Encoding, so the edge config stays as it is.
 *
 * `hono/compress` already leaves alone: an answer with a Content-Encoding or a
 * Transfer-Encoding, HEAD, a Content-Length under the threshold, a type outside
 * its compressible list (text/event-stream is outside it, so SSE is never
 * held back), and `Cache-Control: no-transform`. It turns a strong ETag weak
 * (the pod's If-None-Match checks compare weakly). This wrapper adds what it
 * cannot see from the response alone, the same set the Caddy snippet skips:
 *   - a streamed tRPC batch (`trpc-accept: application/jsonl`, or
 *     `application/jsonl` in Accept; @trpc/server getAcceptHeader): its body
 *     is `application/json` written chunk by chunk, and a compressor would
 *     hold each chunk back until its window fills;
 *   - a protocol upgrade (websocket), Socket.IO and MinIO blob paths (clients
 *     rely on their ETag, Content-Length and ranges).
 * And `Vary: Accept-Encoding` on every compressible answer it decided on, so a
 * cache never hands a gzipped body to a client that did not ask for one.
 */
import type { Context, MiddlewareHandler } from "hono";
import { compress, COMPRESSIBLE_CONTENT_TYPE_REGEX } from "hono/compress";

/** Below this many bytes (when the answer states its length) it goes as is. */
export const COMPRESSION_THRESHOLD_BYTES = 1024;

const SKIPPED_PATH_PREFIXES = ["/socket.io/", "/synap-storage/"] as const;

/** True when the REQUEST alone says the answer must not be encoded here. */
export function compressionSkippedForRequest(c: Context): boolean {
  if (c.req.header("Upgrade")) return true;
  const path = c.req.path;
  if (SKIPPED_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return true;
  }
  const trpcAccept = c.req.header("trpc-accept");
  if (trpcAccept && trpcAccept.toLowerCase().includes("application/jsonl")) {
    return true;
  }
  const accept = c.req.header("Accept");
  return Boolean(accept && accept.toLowerCase().includes("application/jsonl"));
}

function appendVaryAcceptEncoding(headers: Headers): void {
  const vary = headers.get("Vary");
  if (!vary) {
    headers.set("Vary", "Accept-Encoding");
    return;
  }
  const tokens = vary.split(",").map((t) => t.trim().toLowerCase());
  if (tokens.includes("*") || tokens.includes("accept-encoding")) return;
  headers.set("Vary", `${vary}, Accept-Encoding`);
}

/** Mounted FIRST on `*` in `index.ts`, so it sees every final answer. */
export function responseCompression(): MiddlewareHandler {
  const encode = compress({ threshold: COMPRESSION_THRESHOLD_BYTES });
  return async (c, next) => {
    if (compressionSkippedForRequest(c)) return next();
    let encodedUpstream = false;
    await encode(c, async () => {
      await next();
      encodedUpstream = c.res.headers.has("Content-Encoding");
    });
    if (encodedUpstream) return;
    const type = c.res.headers.get("Content-Type");
    if (type && COMPRESSIBLE_CONTENT_TYPE_REGEX.test(type)) {
      appendVaryAcceptEncoding(c.res.headers);
    }
  };
}
