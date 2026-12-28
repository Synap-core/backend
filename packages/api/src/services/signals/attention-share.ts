/**
 * The needs-you read (`readAttention`, `routers/signals.ts`), shared between
 * the callers that ask the same thing at the same time, and kept a few
 * seconds.
 *
 * Measured live 22 Dec 2026: the pod's Postgres spent 478 s of DB time in a
 * 120 s window on 4 CPUs, ~29% of it this union recomputed from scratch ~27
 * times a minute in its pod-wide form, by `signals.count` and
 * `signals.needsYou` polled from every pod admin tab, Hub `GET /needs-you`,
 * MCP `synap_needs_you` and the lifecycle home counts. Each of its halves
 * costs 0.1 to 0.6 s. Identical calls in flight now share one computation,
 * and a COMPLETE answer is kept {@link ATTENTION_KEEP_MS} per key.
 *
 * A flight that never settles is not joined for ever: a read arriving when it
 * is older than {@link ATTENTION_JOIN_MAX_MS} starts a new one.
 *
 * Two rules hold the sharing safe:
 *  - the key is the whole reader ({@link attentionReadKey}): two callers share
 *    an answer only when everything the read depends on is equal, so one
 *    principal can never be served another's rows;
 *  - a failed read is not an empty one: a rejection is shared by the callers
 *    of that one flight and never kept, and an answer the caller reads as
 *    partial (`isComplete` false) is never kept either.
 *
 * What drops an answer early: only a person's own tRPC write, in this
 * process. An agent's or MCP write, and a write served by another API
 * process, do not: they show within the keep time.
 *
 * The module imports nothing, so `trpc.ts` can drop a person's answers
 * after their own write ({@link AttentionShare.dropUser}) without loading the
 * signals router, and the tests build their own share on their own clock.
 */

/**
 * How long a complete needs-you answer is kept. 5 s: a count is at most 5 s
 * old, under every side-nav poll interval, so a poll never sees an answer
 * older than the one before it; and the ~27 pod-wide reads a minute of
 * 22 Dec 2026 fold to at most 12 per key.
 */
export const ATTENTION_KEEP_MS = 5_000;

/**
 * Most answers kept at once. One answer holds up to 100 clusters, 100
 * notifications and 100 owed slots, so memory is bounded by count; the
 * readers that poll at once are a few people, each over a few scopes. The
 * oldest-used answer goes first.
 */
export const ATTENTION_KEPT_MAX = 64;

/**
 * How long a running read may be joined: the MCP request guard's timeout, as
 * `SESSION_READ_JOIN_MAX_MS` (this module imports nothing).
 */
export const ATTENTION_JOIN_MAX_MS = 30_000;

/** The cache key of one read, or null for a read that is never shared. */
export type AttentionKey = { key: string; userId: string } | null;

/**
 * Context fields left out of the key, each because it is not an input of the
 * read: `db`, `req` and `socketIO` are handles of the connection, and `user`
 * and `session` are the person `userId` already names (no half reads them).
 * Every OTHER field the context carries is in the key, so a field added
 * later joins it by itself instead of being shared across.
 */
const CTX_NOT_KEYED = new Set(["db", "req", "socketIO", "user", "session"]);

const NOT_PLAIN = Symbol("not plain");

/**
 * `value` as plain JSON with sorted keys, or NOT_PLAIN when it holds anything
 * JSON cannot state faithfully (a function, a class instance, a Map): such a
 * value cannot be compared by its text, so its read is not shared.
 */
function sortedPlain(value: unknown): unknown {
  if (value === undefined || value === null) return value;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : NOT_PLAIN;
  }
  if (Array.isArray(value)) {
    const out = value.map(sortedPlain);
    return out.includes(NOT_PLAIN) ? NOT_PLAIN : out;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return NOT_PLAIN;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) {
      const v = sortedPlain((value as Record<string, unknown>)[k]);
      if (v === NOT_PLAIN) return NOT_PLAIN;
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return NOT_PLAIN;
}

/**
 * THE key of one needs-you read: everything its answer depends on.
 *  - `ctx`: the caller context, every field but {@link CTX_NOT_KEYED}. It
 *    holds the person (`userId`), the acting agent (`agentUserId`), the
 *    session roster (`isHubProtocol`, `personRoster`: `rosterReadFor`), the
 *    workspace and project header lenses (`resolveScope`), the key's type,
 *    binding and scopes, and any internal channel; a value that is not plain
 *    JSON (`openPrRead`, `revertPass`) makes the read unshared.
 *  - `request`: the request's own facts the read floors take from the
 *    request store, not from ctx (the key's grant, the acting agent, the
 *    calling key, probe, turn identity: `requestReadFacts` in signals.ts).
 *    The Hub `GET /needs-you` context names no agent: there, these facts are
 *    the only thing telling one key from another.
 *  - `scope`: the read's whole scope input (every `SignalScope` field).
 *  - `clusterLimit` and `withheld`: how many clusters it reads and which
 *    halves it does not read.
 * Null (never shared) without a person, or when any part is not plain JSON.
 */
export function attentionReadKey(parts: {
  ctx: object;
  request: Readonly<Record<string, unknown>>;
  scope: Readonly<Record<string, unknown>>;
  clusterLimit: number;
  withheld: Iterable<string>;
}): AttentionKey {
  const entries = Object.entries(parts.ctx);
  const userId = entries.find(([k]) => k === "userId")?.[1];
  if (typeof userId !== "string" || userId === "") return null;
  const ctx = Object.fromEntries(
    entries.filter(([k]) => !CTX_NOT_KEYED.has(k))
  );
  const plain = sortedPlain({
    ctx,
    request: parts.request,
    scope: parts.scope,
    clusterLimit: parts.clusterLimit,
    withheld: [...parts.withheld].sort(),
  });
  if (plain === NOT_PLAIN) return null;
  return { key: JSON.stringify(plain), userId };
}

export interface AttentionShare {
  /**
   * The answer for `key`: a kept one younger than the keep time, else the
   * one in flight, else `compute()`'s. A null key computes, unshared.
   */
  read<T>(
    key: AttentionKey,
    compute: () => Promise<T>,
    isComplete: (value: T) => boolean
  ): Promise<T>;
  /**
   * Forget `userId`'s answers, kept and in flight: after the person's own
   * write, their next read computes again. A flight already running still
   * answers the callers that joined it before the write, but is not kept.
   */
  dropUser(userId: string): void;
}

export function createAttentionShare(
  opts: { keepMs?: number; maxKept?: number; now?: () => number } = {}
): AttentionShare {
  const keepMs = opts.keepMs ?? ATTENTION_KEEP_MS;
  const maxKept = opts.maxKept ?? ATTENTION_KEPT_MAX;
  const now = opts.now ?? Date.now;
  // Insertion order is use order: a hit moves its entry to the end.
  const kept = new Map<
    string,
    { userId: string; value: unknown; until: number }
  >();
  const running = new Map<
    string,
    {
      userId: string;
      answer: Promise<unknown>;
      dropped: boolean;
      startedAt: number;
    }
  >();

  function keep(key: string, userId: string, value: unknown): void {
    kept.delete(key);
    kept.set(key, { userId, value, until: now() + keepMs });
    if (kept.size <= maxKept) return;
    const t = now();
    for (const [k, e] of kept) if (e.until <= t) kept.delete(k);
    for (const k of kept.keys()) {
      if (kept.size <= maxKept) break;
      kept.delete(k);
    }
  }

  return {
    read<T>(
      key: AttentionKey,
      compute: () => Promise<T>,
      isComplete: (value: T) => boolean
    ): Promise<T> {
      if (!key) return compute();
      const hit = kept.get(key.key);
      if (hit) {
        kept.delete(key.key);
        if (hit.until > now()) {
          kept.set(key.key, hit);
          return Promise.resolve(hit.value as T);
        }
      }
      const flying = running.get(key.key);
      if (flying) {
        if (now() - flying.startedAt <= ATTENTION_JOIN_MAX_MS) {
          return flying.answer as Promise<T>;
        }
        // Replaced below. Should it settle after all, it is not kept.
        flying.dropped = true;
      }
      const flight = {
        userId: key.userId,
        answer: undefined as unknown as Promise<T>,
        dropped: false,
        startedAt: now(),
      };
      const settled = () => {
        if (running.get(key.key) === flight) running.delete(key.key);
      };
      flight.answer = (async () => compute())().then(
        (value) => {
          settled();
          if (!flight.dropped && isComplete(value)) {
            keep(key.key, key.userId, value);
          }
          return value;
        },
        (error: unknown) => {
          settled();
          throw error;
        }
      );
      running.set(key.key, flight);
      return flight.answer;
    },
    dropUser(userId: string): void {
      for (const [k, e] of kept) if (e.userId === userId) kept.delete(k);
      for (const [k, f] of running) {
        if (f.userId !== userId) continue;
        f.dropped = true;
        running.delete(k);
      }
    },
  };
}

/**
 * The pod's one share: `readAttention` reads through it, `trpc.ts` drops.
 * Under the test runner it keeps nothing (calls in flight still share): the
 * router suites write rows straight to the database between two reads of one
 * person, which no write door sees, and a kept answer would hide them.
 */
export const attentionShare = createAttentionShare({
  keepMs: process.env.NODE_ENV === "test" ? 0 : ATTENTION_KEEP_MS,
});
