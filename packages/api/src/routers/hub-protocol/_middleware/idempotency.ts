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
 *   - TTL is 24h. Only 2xx responses are cached. 4xx/5xx are intentionally
 *     never cached (so a client can recover after a server-side fix or a
 *     transient 5xx).
 *   - Replays return the cached response with `X-Idempotent-Replay: true`.
 *   - The store is BOUNDED: `MAX_ENTRIES` with LRU eviction on top of the TTL.
 *     Losing an entry early only costs a replay its cache hit — the middleware
 *     already fails open — whereas an unbounded Map is a real leak.
 *   - The middleware fails OPEN: if the cache backend errors, the request is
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
 * Storage backend:
 *   The Synap backend currently has no shared Redis client (rate limiters use
 *   in-memory Maps with periodic GC; see `hub-protocol-rate-limit.ts`). Until a
 *   shared Redis dep is introduced, this middleware uses the same in-memory
 *   pattern. This is per-instance only — a multi-pod deployment will fall back
 *   to local idempotency, which is fine for the single-pod case (the dominant
 *   topology) and degrades gracefully for the rest.
 *
 *   When a Redis client lands, swap the `cacheGet` / `cacheSet` calls below for
 *   `redis.get` / `redis.setex` and delete the in-memory store + GC interval.
 */

import { createHash } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { isPublicDoorPath } from "../../../public-doors.js";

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
const DEFAULT_SECRET_BODY_PATTERN =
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

// ── In-memory store (degraded mode — see file header) ─────────────────────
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

// One-shot startup warning so operators know this is in-memory.
let warned = false;
function warnIfFirst() {
  if (warned) return;
  warned = true;

  console.warn(
    "[hub-idempotency] Using in-memory idempotency cache (per-instance). " +
      "Replace with Redis for multi-instance deployments."
  );
}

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
 * it must partition it by principal and payload, as `cacheKey` does above.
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
 * Test-only escape hatch. Resets the in-memory store + warning flag so
 * `idempotency.test.ts` can isolate cases. Not exported from the package
 * barrel — internal use only.
 *
 * @internal
 */
export function __resetIdempotencyStoreForTests(): void {
  store.clear();
  warned = false;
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

    warnIfFirst();

    // Buffer the request body so we can hash it AND replay it to the handler.
    let bodyText = "";
    try {
      bodyText = await c.req.text();
    } catch {
      bodyText = "";
    }
    const bodyHash = createHash("sha256").update(bodyText).digest("hex");

    // A Synap app's device token partitions by DEVICE too: another device of
    // the same person (or one whose step-up has gone stale since) never gets
    // an answer this device's request earned, e.g. a credential route's.
    const deviceId = c.get("personDeviceId" as never) as string | undefined;
    const partition = deviceId ? `${principal}#device:${deviceId}` : principal;
    const cacheKey = `idem:${partition}:${key}:${bodyHash}`;

    // Cache lookup — fail OPEN on any error.
    let cached: CachedResponse | null = null;
    try {
      cached = await cacheGet(cacheKey);
    } catch (err) {
      console.warn("[hub-idempotency] cache get failed", err);
    }

    if (cached) {
      return new Response(cached.bodyText, {
        status: cached.status,
        headers: {
          "Content-Type": cached.contentType,
          "X-Idempotent-Replay": "true",
        },
      });
    }

    // Re-attach the body before invoking downstream handlers.
    reattachBody(c, bodyText);

    await next();

    // Only cache 2xx. Caching 4xx prevents recovery after a fix; caching 5xx
    // turns a transient blip into a permanent failure.
    const status = c.res.status;
    if (status >= 200 && status < 300) {
      try {
        const clone = c.res.clone();
        const text = await clone.text();
        const contentType =
          clone.headers.get("content-type") ?? "application/json";

        // Belt-and-suspenders: never cache a response whose body looks like
        // it carries a secret. Even if a path slips past skipPaths, the
        // pattern check stops the secret from being served on replay. The
        // response itself still flows back to the original caller.
        if (secretPattern.test(text)) {
          console.warn(
            `[hub-idempotency] response body matched secretBodyPattern at ${reqPath} — skipping cache`
          );
          return;
        }

        await cacheSet(cacheKey, {
          status,
          bodyText: text,
          contentType,
        });
      } catch (err) {
        console.warn("[hub-idempotency] cache set failed", err);
      }
    }
  };
}
