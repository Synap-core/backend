/**
 * The body-keyed idempotency store, and the secret-body pattern.
 *
 * The opt-in Hub `Idempotency-Key` MIDDLEWARE that lived here is retired
 * (plan 7684aee5 A, PR 3; finding 31a0529b): it claimed a receipt around
 * `next()` and read `c.res` afterwards, so when the request guard answered
 * 503 first it took that 503 for the handler's answer and released its claim,
 * and a timed-out keyed write ran again on retry. Every Hub write route now
 * runs under the one write wrapper (`guarded-write.ts`,
 * `services/write-receipts/write-requests.ts`), which reads the
 * `Idempotency-Key` header itself and holds the handler's own answer.
 *
 * What remains:
 *  - {@link DEFAULT_SECRET_BODY_PATTERN}: a response body that looks like it
 *    carries a secret is never kept for a replay (`guarded-write.ts`).
 *  - The bounded in-memory LRU for a door whose key rides in the request BODY
 *    (`recallIdempotentResult` / `rememberIdempotentResult`,
 *    `entities.updateMany`): a per-door dedup, removed with the others in PR 4.
 */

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
