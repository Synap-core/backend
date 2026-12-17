/**
 * Hub Protocol Idempotency Middleware
 *
 * Adds opt-in HTTP `Idempotency-Key` semantics to all `/api/hub/*` write
 * operations (POST/PUT/PATCH/DELETE).
 *
 * Contract:
 *   - The header is opt-in. Requests without `Idempotency-Key` pass through
 *     unchanged. Read-only methods (GET/HEAD/OPTIONS) are always passed through.
 *   - Cache key is `(userId[, device], idempotencyKey, sha256(body))` (a
 *     Synap app's device token adds its device). Bodies that differ
 *     under the same key produce different cache entries, so a buggy retry with
 *     a mutated body is NOT served a stale 200.
 *   - The request is CLAIMED before the handler runs (the durable
 *     `write_receipts` table, `services/write-receipts/write-receipts.ts`), so
 *     a retry sent WHILE the first request still runs is answered 409
 *     `IN_PROGRESS` (with `Retry-After: 5`, after waiting up to 10 s for the
 *     first to finish) instead of running the write a second time.
 *   - TTL is 24h. Only 2xx responses are stored. 4xx/5xx are intentionally
 *     never stored (the claim is deleted, so a client can recover after a
 *     server-side fix or a transient 5xx).
 *   - Replays return the stored response with `X-Idempotent-Replay: true`.
 *   - The middleware fails OPEN: if the receipt store errors, the request is
 *     processed normally. Idempotency is a safety net, never a hard dependency.
 *
 * Secret-leak hardening (E1.1):
 *   - `skipPaths` lets the mount point exclude endpoints that either issue
 *     secrets (e.g. `/setup/agent` returns a one-shot `hubApiKey`) or are
 *     authed out-of-band so `c.userId` would otherwise fall back to
 *     "anonymous" — which would let two operators sharing an Idempotency-Key
 *     value receive each other's response. These endpoints MUST be skipped.
 *   - As belt-and-suspenders, the response body is matched against
 *     `secretBodyPattern` before caching. If common secret field names appear
 *     in the body text, the response is sent to the original caller but never
 *     stored in the cache.
 *
 * Storage backend (findings 6e63ad4a, 71358e8e, 3cbfd0fa, d2f8e2bf, 7c00a6d3,
 * 26aa479c): the answer used to live in an in-memory per-process LRU, stored
 * only AFTER the first request finished. A redeploy lost every entry, and a
 * client that timed out (its timeout shorter than a slow door, or the pod's
 * request timeout answering 503 after the handler wrote) retried into a store
 * that did not know the first request yet: the write ran twice. The durable
 * receipt survives a restart and is claimed before the write.
 *
 * The bounded in-memory LRU below remains ONLY for the body-keyed door store
 * (`recallIdempotentResult` / `rememberIdempotentResult`, `entities.updateMany`).
 */

import type { MiddlewareHandler } from "hono";
import { isPublicDoorPath } from "../../../public-doors.js";
import { hubRelativePath } from "../../../middleware/hub-request-guard.js";
import { guardedHubWriteRoute } from "../../../services/write-receipts/write-requests.js";
import {
  claimWriteReceipt,
  completeWriteReceipt,
  hashWriteRequest,
  releaseWriteReceipt,
  WRITE_RECEIPT_EXPLICIT_WINDOW_SECONDS,
} from "../../../services/write-receipts/write-receipts.js";

const IDEMPOTENT_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const TTL_MS = 24 * 60 * 60 * 1000; // 24h

/**
 * Hard ceiling on cached entries. TTL alone is not a bound: an entry lives 24h
 * regardless of volume, and the GC only reclaims EXPIRED ones — so on a busy
 * pod the Map grows with write throughput for a whole day before anything is
 * reclaimed.
 *
 * That was survivable while the header was rare. It stopped being survivable
 * when `@synap-core/hub-rest-client` began minting a fresh `crypto.randomUUID()`
 * key on every mutating request: a unique key per call means near-zero hit
 * rate outside a within-call retry, so essentially every write now ALLOCATES a
 * 24h entry that will never be read. The retry-safety that change bought is
 * worth keeping; unbounded retention is not the price of it.
 *
 * 5k entries × a few KB of response body ≈ tens of MB worst case. Eviction is
 * least-recently-USED, not merely oldest-written: the entries worth keeping
 * are the ones a retry is still likely to replay.
 *
 * Since the durable write receipts, the `Idempotency-Key` header no longer
 * fills this store (it claims a `write_receipts` row); only the body-keyed door
 * store below does.
 */
const MAX_ENTRIES = 5_000;

/**
 * Default regex for response bodies that should never be cached. Matches the
 * common secret field names emitted by the hub protocol surface — kept in
 * sync with the auth/setup/vault routes — and a JSON key named exactly
 * `"token"` (every Hub response carrying one is a credential: magic link,
 * device and key-request tokens, the IS delegation, the GitHub pass). Add new
 * field names here if a new endpoint starts returning a one-shot secret.
 */
export const DEFAULT_SECRET_BODY_PATTERN =
  /\b(hubApiKey|subToken|apiKey|provisioningToken|sessionToken|secret|privateKey|kratosSecret)\b|"token"\s*:/i;

/**
 * The Hub mount's skip list (`hub-protocol-rest.ts`): endpoints that issue a
 * secret or are authed out-of-band. Suffix match (see `skipPaths`).
 */
export const HUB_IDEMPOTENCY_SKIP_PATHS: readonly string[] = [
  "/setup/agent",
  // /setup/service returns a one-shot `serviceKey` secret — same
  // replay-a-cached-secret hazard as /setup/agent. NEVER cache.
  "/setup/service",
  "/entity-share/deliver",
  // ── Unauthenticated setup/auth-bootstrap doors ───────────────────────
  // These fall to `userId = "anonymous"` (they are in `HUB_AUTH_SKIP_PATHS`), so
  // the cache key is NOT partitioned by a real user — a replayed
  // Idempotency-Key would serve one caller another caller's response.
  // `/setup/magic-link` is the sharpest: it returns `{ token, url }` where
  // `token` is a signed setup JWT (rest/setup.ts:1471), and the default
  // `secretBodyPattern` matches neither `token` nor `url`, so the
  // belt-and-suspenders body check does NOT save it either. `/mcp/redeem`
  // returns `apiKey` and is caught by that pattern — but one layer is not
  // a design. NEVER cache any of these.
  "/setup/magic-link",
  "/setup/first-admin",
  "/setup/accept-invite",
  "/federation/oidc-config",
  "/mcp/redeem",
  "/mcp/revoke",
  // Device door: unauthenticated (userId "anonymous") and the token
  // route returns one-shot keys — never cache either.
  "/setup/device",
  "/setup/device/token",
  // Key requests: the token route returns a one-shot key — never cache.
  // The request route returns the poll secret (`request_code`) — never
  // cache it either.
  "/keys/requests",
  "/keys/requests/token",
  // Mint/rotate return the plaintext feed URL once — never cache.
  "/calendar/feed",
  "/calendar/feed/rotate",
  // Returns a fresh IS delegation token — a credential, never cached.
  "/delegation/refresh",
  // The run's GitHub pass (design 2763e190 G2b) returns `token`, a GitHub
  // App installation token. A replay would hand it out again WITHOUT the
  // live-claimed-run check (a fenced run, another key of the person). NEVER
  // cache.
  "/github-pass",
];

export interface IdempotencyOptions {
  /**
   * Paths that should never be subject to idempotency caching.
   * Match is suffix-based (same shape as the auth middleware's
   * HUB_AUTH_SKIP_PATHS) so we work with the mount path being `/api/hub`.
   * Endpoints that issue secrets (`/setup/agent`) or are authed
   * out-of-band (`/entity-share/deliver`) MUST be in this list.
   */
  skipPaths?: readonly string[];
  /**
   * Regex tested against response body text. Matches → never cached.
   * Default: a regex covering common secret field names.
   */
  secretBodyPattern?: RegExp;
  /**
   * How long a retry waits for a first request that is still running before
   * it is answered 409 IN_PROGRESS. Default 10 s (`WRITE_RECEIPT_IN_FLIGHT_WAIT_MS`).
   */
  inFlightWaitMs?: number;
}

interface CachedResponse {
  status: number;
  bodyText: string;
  contentType: string;
}

interface CacheEntry {
  value: CachedResponse;
  expiresAt: number;
}

// ── In-memory store (the body-keyed door store only — see file header) ────
//
// Insertion order IS the recency order: `cacheGet` re-inserts on a hit and
// `cacheSet` deletes-then-sets, so the FIRST key returned by `store.keys()` is
// always the least recently used one. That is what makes the O(1) eviction in
// `cacheSet` an LRU rather than a FIFO.
const store = new Map<string, CacheEntry>();

// Periodic GC of expired entries (cheap; runs every 5 min)
const gcInterval = setInterval(
  () => {
    const now = Date.now();
    for (const [key, entry] of store.entries()) {
      if (entry.expiresAt < now) store.delete(key);
    }
  },
  5 * 60 * 1000
);
// Don't keep the Node event loop alive just for GC.
if (typeof gcInterval.unref === "function") gcInterval.unref();

async function cacheGet(key: string): Promise<CachedResponse | null> {
  const entry = store.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    store.delete(key);
    return null;
  }
  // Touch: move to the most-recent end so eviction never drops a key that is
  // still being replayed.
  store.delete(key);
  store.set(key, entry);
  return entry.value;
}

async function cacheSet(key: string, value: CachedResponse): Promise<void> {
  // Delete first so a re-set moves the key to the most-recent end instead of
  // keeping its original insertion position.
  store.delete(key);
  store.set(key, { value, expiresAt: Date.now() + TTL_MS });
  while (store.size > MAX_ENTRIES) {
    const lru = store.keys().next();
    if (lru.done) break;
    store.delete(lru.value);
  }
}

/**
 * The SAME bounded store, for a door whose idempotency key rides in the
 * request BODY rather than the header — an MCP or tRPC call has no
 * `Idempotency-Key` header (`entities.updateMany`). The caller owns the key:
 * it must partition it by principal and payload.
 */
export async function recallIdempotentResult(
  key: string
): Promise<string | null> {
  return (await cacheGet(key))?.bodyText ?? null;
}

/** Store a result for {@link recallIdempotentResult} (24h, LRU-bounded). */
export async function rememberIdempotentResult(
  key: string,
  bodyText: string
): Promise<void> {
  await cacheSet(key, {
    status: 200,
    bodyText,
    contentType: "application/json",
  });
}

/**
 * Test-only view of the store size, so the bound can be asserted without
 * exporting the store itself.
 *
 * @internal
 */
export function __idempotencyStoreSizeForTests(): number {
  return store.size;
}

/**
 * Test-only escape hatch. Resets the in-memory body-keyed store so a test
 * can isolate cases. Not exported from the package barrel — internal use only.
 *
 * @internal
 */
export function __resetIdempotencyStoreForTests(): void {
  store.clear();
}

/**
 * Re-attach a consumed body to the Hono request so downstream handlers can
 * still call `c.req.text()` / `c.req.json()` / etc.
 *
 * In Hono 4.x, `bodyCache` stores Promises, not plain strings. The internal
 * `#cachedBody(key)` method checks `bodyCache[key]` and calls `.then()` on
 * whatever it finds. Setting `bodyCache.text = string` (not a Promise) causes
 * `c.req.json()` → `#cachedBody("text").then(JSON.parse)` to throw
 * "TypeError: .then is not a function", which Hono's validator catches and
 * re-throws as HTTPException(400, "Malformed JSON in request body").
 *
 * Fix: store `Promise.resolve(bodyText)` — a real thenable — so the cache hit
 * path works correctly across all body accessors (text, json, arrayBuffer).
 */
function reattachBody(
  c: { req: { raw: Request; bodyCache: Record<string, unknown> } },
  bodyText: string
): void {
  (c.req.bodyCache as Record<string, unknown>).text = Promise.resolve(bodyText);
}

/**
 * Hub Protocol idempotency middleware. Mount once on the hub app, AFTER the
 * auth middleware (we need `userId` from context) and BEFORE the route slices.
 */
export function idempotencyMiddleware(
  opts: IdempotencyOptions = {}
): MiddlewareHandler {
  const skipPaths = opts.skipPaths ?? [];
  const secretPattern = opts.secretBodyPattern ?? DEFAULT_SECRET_BODY_PATTERN;

  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    const key =
      c.req.header("idempotency-key") ?? c.req.header("Idempotency-Key");

    // Pass-through for read-only methods OR when the header is absent.
    if (!IDEMPOTENT_METHODS.has(method) || !key) {
      return next();
    }

    // A guarded write route claims its own record (`guarded-write.ts`, which
    // reads this header too): one claim per request.
    if (guardedHubWriteRoute(method, hubRelativePath(c.req.path))) {
      return next();
    }

    // Skip-path bypass — endpoints that issue secrets or are authed
    // out-of-band MUST be excluded so two callers sharing a key never
    // see each other's response. Suffix match mirrors the auth middleware
    // (we don't know the mount-path prefix at module load).
    const reqPath = c.req.path;
    if (skipPaths.some((p) => reqPath === p || reqPath.endsWith(p))) {
      return next();
    }

    // NO PRINCIPAL ⇒ NEVER CACHE (Sites W3). The cache key is partitioned by
    // `userId`; without one every caller would share the `"anonymous"`
    // partition, so two strangers sending the same Idempotency-Key + body would
    // be served each other's 2xx. That covers the credentialless public doors
    // (also skipped by the ONE predicate, explicitly) AND every other
    // unauthenticated door — including the `/setup/agent/pending/*` review
    // POSTs, which used to be cached under "anonymous". Safe direction: a skip
    // only ever re-runs a handler, it never serves a stale body.
    const principal = c.get("userId") as string | undefined;
    if (!principal || isPublicDoorPath(reqPath)) {
      return next();
    }

    // Reject obvious garbage early. UUIDs (36) + ULIDs (26) + short opaque
    // tokens fit in [8, 256].
    if (key.length < 8 || key.length > 256) {
      return c.json({ error: "Idempotency-Key must be 8-256 chars" }, 400);
    }

    // Buffer the request body so we can hash it AND replay it to the handler.
    let bodyText = "";
    try {
      bodyText = await c.req.text();
    } catch {
      bodyText = "";
    }
    const bodyHash = hashWriteRequest(bodyText);

    // A Synap app's device token partitions by DEVICE too: another device of
    // the same person (or one whose step-up has gone stale since) never gets
    // an answer this device's request earned, e.g. a credential route's.
    const deviceId = c.get("personDeviceId" as never) as string | undefined;
    const partition = deviceId ? `${principal}#device:${deviceId}` : principal;

    // CLAIM before the handler runs: a retry of a request still running is
    // told so instead of running the write a second time. Fails OPEN
    // (`unguarded`): the request is processed normally.
    const claim = await claimWriteReceipt(
      {
        principal: partition,
        door: `hub:${method} ${reqPath}`,
        key,
        requestHash: bodyHash,
        windowSeconds: WRITE_RECEIPT_EXPLICIT_WINDOW_SECONDS,
      },
      { inFlightWaitMs: opts.inFlightWaitMs }
    );

    if (claim.kind === "replay") {
      const { answer } = claim;
      // A first answer too large to keep: the write is done, say so rather
      // than run it again.
      const body =
        answer.body ??
        JSON.stringify({
          outcome: "duplicate-ignored",
          idempotencyKey: key,
          message:
            "The first request with this Idempotency-Key already succeeded; its response was too large to keep.",
        });
      return new Response(body, {
        status: answer.status,
        headers: {
          "Content-Type":
            answer.body !== null && answer.contentType
              ? answer.contentType
              : "application/json",
          "X-Idempotent-Replay": "true",
        },
      });
    }

    if (claim.kind === "in_progress") {
      return new Response(
        JSON.stringify({
          error: "IN_PROGRESS",
          outcome: "in_progress",
          idempotencyKey: key,
          message:
            "The first request with this Idempotency-Key is still running; ask again with the same key.",
        }),
        {
          status: 409,
          headers: { "Content-Type": "application/json", "Retry-After": "5" },
        }
      );
    }

    const claimId = claim.kind === "won" ? claim.id : null;

    // Re-attach the body before invoking downstream handlers.
    reattachBody(c, bodyText);

    try {
      await next();
    } catch (err) {
      if (claimId) await releaseWriteReceipt(claimId);
      throw err;
    }
    if (!claimId) return;

    // Only store 2xx. Storing 4xx prevents recovery after a fix; storing 5xx
    // turns a transient blip into a permanent failure. The claim is deleted so
    // a retry runs again.
    const status = c.res.status;
    if (status < 200 || status >= 300) {
      await releaseWriteReceipt(claimId);
      return;
    }
    try {
      const clone = c.res.clone();
      const text = await clone.text();
      const contentType =
        clone.headers.get("content-type") ?? "application/json";

      // Belt-and-suspenders: never store a response whose body looks like it
      // carries a secret. Even if a path slips past skipPaths, the pattern
      // check stops the secret from being served on replay. The response
      // itself still flows back to the original caller.
      if (secretPattern.test(text)) {
        console.warn(
          `[hub-idempotency] response body matched secretBodyPattern at ${reqPath} — not stored`
        );
        await releaseWriteReceipt(claimId);
        return;
      }

      await completeWriteReceipt(claimId, { status, body: text, contentType });
    } catch (err) {
      console.warn("[hub-idempotency] storing the response failed", err);
      await releaseWriteReceipt(claimId);
    }
  };
}
