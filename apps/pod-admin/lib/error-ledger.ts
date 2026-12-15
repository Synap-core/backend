/**
 * The console's own record of the server errors it just served.
 *
 * Why: on 10 Dec 2026 every signed-in page answered HTTP 500 (a server-render
 * ReferenceError) for hours while `/api/health` and the container healthcheck
 * stayed green, because health measured liveness, not usability. Next calls
 * `onRequestError` (see `instrumentation.ts`) for every server error; this
 * module keeps the last few so `/api/health` can say "the console is up but
 * failing renders" (`lib/console-health.ts` decides).
 *
 * What is stored, and what is not. `/api/health` is public, so an entry holds
 * ONLY `{at, kind, routePath, digest}`: no message and no stack (they stay in
 * the server log, which Next already writes). `routePath` is Next's route
 * PATTERN (`/(admin)/items/[id]`), never the requested URL; `digest` is
 * sanitised to a short token or dropped.
 *
 * What is NOT counted (each is control flow or the client's doing, not a
 * failing console):
 *  - redirects (`redirect()` throws `NEXT_REDIRECT`);
 *  - `notFound()` / `forbidden()` / `unauthorized()` (digest
 *    `NEXT_HTTP_ERROR_FALLBACK;<status>`, legacy `NEXT_NOT_FOUND`): an expected
 *    answer, not a crash;
 *  - Next's own rendering signals (`DYNAMIC_SERVER_USAGE`,
 *    `BAILOUT_TO_CLIENT_SIDE_RENDERING`): a page choosing dynamic rendering;
 *  - request aborts and client disconnects (`AbortError`, ECONNRESET,
 *    ECONNABORTED, EPIPE, premature stream close): the browser left;
 *  - routes listed in `EXPECTED_ERROR_ROUTES` (none today: a route that is
 *    allowed to throw is added there, with its reason, never silenced here).
 *
 * Storage: a bounded ring (the last 50) plus per-minute counts of the last 60
 * minutes, held on `globalThis`. Next bundles `instrumentation.ts` apart from
 * the route handlers, so a plain module-level variable would be two stores
 * (the hook writing one, `/api/health` reading an empty other); a
 * `Symbol.for` slot on `globalThis` is the one both reach. In memory only:
 * a restart starts with an empty ledger, which is the right answer for a
 * fresh process.
 */

export type ErrorKind = "render" | "route" | "action" | "proxy";

export interface LedgerEntry {
  /** Epoch ms. */
  at: number;
  kind: ErrorKind;
  routePath: string;
  digest: string | null;
}

export const LEDGER_CAPACITY = 50;
const MINUTE_MS = 60_000;
const MINUTES_KEPT = 60;

/** Routes (Next route patterns) whose errors are expected and never counted. */
export const EXPECTED_ERROR_ROUTES: readonly string[] = [];

const CONTROL_FLOW_DIGEST_PREFIXES = [
  "NEXT_REDIRECT",
  "NEXT_HTTP_ERROR_FALLBACK",
  "NEXT_NOT_FOUND",
  "DYNAMIC_SERVER_USAGE",
  "BAILOUT_TO_CLIENT_SIDE_RENDERING",
] as const;

const ABORT_CODES = new Set([
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ERR_STREAM_PREMATURE_CLOSE",
  "UND_ERR_ABORTED",
]);

function field(err: unknown, key: string): unknown {
  return typeof err === "object" && err !== null
    ? (err as Record<string, unknown>)[key]
    : undefined;
}

/** A short opaque token, or null: never free text that could carry a message. */
export function safeDigest(err: unknown): string | null {
  const d = field(err, "digest");
  const s = typeof d === "number" ? String(d) : d;
  return typeof s === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(s) ? s : null;
}

/** True for the errors listed in the module header as never counted. */
export function isUncountedError(err: unknown, routePath: string): boolean {
  if (EXPECTED_ERROR_ROUTES.includes(routePath)) return true;
  const digest = field(err, "digest");
  if (
    typeof digest === "string" &&
    CONTROL_FLOW_DIGEST_PREFIXES.some((p) => digest.startsWith(p))
  ) {
    return true;
  }
  const message = field(err, "message");
  if (message === "NEXT_REDIRECT" || message === "NEXT_NOT_FOUND") return true;
  if (field(err, "name") === "AbortError") return true;
  const code = field(err, "code");
  return typeof code === "string" && ABORT_CODES.has(code);
}

export interface ErrorLedger {
  /** Records one error; false when it is one of the uncounted kinds. */
  record(
    err: unknown,
    context: { routeType: ErrorKind; routePath: string },
    now?: number
  ): boolean;
  /** Oldest first, at most LEDGER_CAPACITY. */
  entries(): readonly LedgerEntry[];
  /** Entries of these kinds at or after `since` (epoch ms). */
  countSince(kinds: readonly ErrorKind[], since: number): number;
  /** Errors per minute bucket (epoch minute number), the last 60 minutes. */
  perMinute(): Readonly<Record<number, number>>;
}

export function createErrorLedger(capacity = LEDGER_CAPACITY): ErrorLedger {
  const ring: LedgerEntry[] = [];
  const minutes = new Map<number, number>();

  return {
    record(err, context, now = Date.now()) {
      if (isUncountedError(err, context.routePath)) return false;
      ring.push({
        at: now,
        kind: context.routeType,
        routePath: context.routePath.slice(0, 120),
        digest: safeDigest(err),
      });
      if (ring.length > capacity) ring.splice(0, ring.length - capacity);
      const bucket = Math.floor(now / MINUTE_MS);
      minutes.set(bucket, (minutes.get(bucket) ?? 0) + 1);
      for (const b of minutes.keys()) {
        if (b <= bucket - MINUTES_KEPT) minutes.delete(b);
      }
      return true;
    },
    entries: () => ring.slice(),
    countSince: (kinds, since) =>
      ring.filter((e) => e.at >= since && kinds.includes(e.kind)).length,
    perMinute: () => Object.fromEntries(minutes),
  };
}

const SLOT = Symbol.for("synap.pod-admin.error-ledger");

/** The one ledger of this process (see "Storage" in the header). */
export function getErrorLedger(): ErrorLedger {
  const g = globalThis as unknown as Record<symbol, ErrorLedger | undefined>;
  return (g[SLOT] ??= createErrorLedger());
}
