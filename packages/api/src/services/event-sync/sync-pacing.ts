/**
 * How one connection × kind paces its provider (Sources dogfood round 3,
 * 19 Dec 2026, live on Google connection 8848af0b): Google answered 429 with
 * no `Retry-After`, so the failure carried no `retryAt`, the scheduler retried
 * every tick, and each run ended at the first 429 after four reads at once.
 *
 *  - a run that ends on the provider's rate limit waits before the next one:
 *    the provider's own time when it named a later one, else a backoff that doubles
 *    from {@link RATE_LIMIT_BACKOFF_FIRST_MS} per rate-limited run in a row,
 *    up to {@link RATE_LIMIT_BACKOFF_MAX_MS}. Stored as the failure's
 *    `retryAt`: the scheduler waits until then, and the page says when;
 *  - its full-content reads run fewer at once: halved per rate-limited run,
 *    never below 1; a clean run gives one back, up to
 *    {@link DETAIL_CONCURRENCY_MAX};
 *  - a clean run resets the streak.
 *
 * Pure: the runner (`connection-sync.ts`) stores the result in the kind's run
 * state (`KindSyncState.pace`), the detail reader (`declared-sync-kind.ts`)
 * reads it.
 */

/** A connection × kind's pacing, kept across runs in its run state. */
export interface SyncPace {
  /** Runs in a row that ended on the provider's rate limit; 0 after a clean run. */
  rateLimitStreak: number;
  /** Full-content reads run at once (1 … {@link DETAIL_CONCURRENCY_MAX}). */
  detailConcurrency: number;
}

/**
 * The most full-content reads run at once. A page holds up to a hundred
 * records and the provider's quota is shared by every kind of the connection:
 * a burst is what makes it answer 429 (Sources wave 9783abbc, live finding of
 * 18 Dec 2026: 100 thread reads, 83 refused).
 */
export const DETAIL_CONCURRENCY_MAX = 4;

/** The first wait after a rate limit that named no time. */
export const RATE_LIMIT_BACKOFF_FIRST_MS = 2 * 60_000;

/** The longest wait after rate limits that named no time. */
export const RATE_LIMIT_BACKOFF_MAX_MS = 2 * 60 * 60_000;

/** The pace a kind starts from (none stored yet). */
export const INITIAL_PACE: SyncPace = {
  rateLimitStreak: 0,
  detailConcurrency: DETAIL_CONCURRENCY_MAX,
};

function clampConcurrency(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n)
    ? Math.min(DETAIL_CONCURRENCY_MAX, Math.max(1, Math.floor(n)))
    : DETAIL_CONCURRENCY_MAX;
}

/** The stored pace of a run state, read defensively (state is jsonb). */
export function paceOf(state: { pace?: unknown } | null | undefined): SyncPace {
  const p = state?.pace as Partial<SyncPace> | null | undefined;
  if (!p || typeof p !== "object") return INITIAL_PACE;
  const streak =
    typeof p.rateLimitStreak === "number" && p.rateLimitStreak > 0
      ? Math.floor(p.rateLimitStreak)
      : 0;
  return {
    rateLimitStreak: streak,
    detailConcurrency: clampConcurrency(p.detailConcurrency),
  };
}

/** Half as many reads at once, never below 1. */
export function halvedConcurrency(n: number): number {
  return Math.max(1, Math.floor(n / 2));
}

/** The wait after the `streak`-th rate-limited run in a row that named no time. */
export function rateLimitBackoffMs(streak: number): number {
  const doublings = Math.max(0, streak - 1);
  // 2^doublings overflows nothing here: the cap is reached at doubling 6.
  return Math.min(
    RATE_LIMIT_BACKOFF_MAX_MS,
    RATE_LIMIT_BACKOFF_FIRST_MS * 2 ** Math.min(doublings, 16)
  );
}

/**
 * A run ended on the provider's rate limit: the pace it leaves, and when the
 * next run may read: the later of the provider's time (when it named one) and
 * the backoff. A run ends on a rate limit only after its reads waited out a
 * short provider time and were refused again, so a time sooner than the
 * backoff has already failed (live, 19 Dec 2026, Google connection 8848af0b:
 * a 429 naming "now" left no wait at all).
 */
export function paceAfterRateLimit(
  pace: SyncPace,
  now: number,
  providerRetryAt?: string
): { pace: SyncPace; retryAt: string } {
  const next: SyncPace = {
    rateLimitStreak: pace.rateLimitStreak + 1,
    detailConcurrency: halvedConcurrency(pace.detailConcurrency),
  };
  const backoff = now + rateLimitBackoffMs(next.rateLimitStreak);
  const named = providerRetryAt ? Date.parse(providerRetryAt) : Number.NaN;
  const retryAt = new Date(
    Number.isNaN(named) ? backoff : Math.max(named, backoff)
  ).toISOString();
  return { pace: next, retryAt };
}

/** A run finished without a rate limit: the streak resets, one more read at once. */
export function paceAfterCleanRun(pace: SyncPace): SyncPace {
  return {
    rateLimitStreak: 0,
    detailConcurrency: clampConcurrency(pace.detailConcurrency + 1),
  };
}

/** Whether two paces are the same (a clean run at full pace writes nothing). */
export function samePace(a: SyncPace, b: SyncPace): boolean {
  return (
    a.rateLimitStreak === b.rateLimitStreak &&
    a.detailConcurrency === b.detailConcurrency
  );
}
