/**
 * What `/api/health` answers, decided from the error ledger alone.
 *
 * Pure on purpose: the route passes the ledger, the clock and the threshold,
 * so every case is a unit test with a fake clock. Only `render` and `proxy`
 * errors count toward "degraded": they are the ones that fail every page
 * (10 Dec 2026). A `route` or `action` error is one failed request, recorded
 * in the ledger but not a console outage. The window slides: no latch, the
 * console is healthy again once the errors are older than 60 s.
 */
import type { ErrorKind, ErrorLedger } from "./error-ledger";

export const HEALTH_WINDOW_MS = 60_000;
export const DEFAULT_ERROR_THRESHOLD = 3;
const COUNTED_KINDS: readonly ErrorKind[] = ["render", "proxy"];

export interface ConsoleHealth {
  status: 200 | 503;
  body: {
    ok: boolean;
    app: "pod-admin";
    degraded?: "render-errors";
    errors: {
      renderLast60s: number;
      lastDigest: string | null;
      lastAt: string | null;
    };
  };
}

/** `POD_ADMIN_HEALTH_ERROR_THRESHOLD`: an integer 1..50, else the default. */
export function thresholdFromEnv(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 50 ? n : DEFAULT_ERROR_THRESHOLD;
}

export function healthFromLedger(
  ledger: ErrorLedger,
  now: number,
  threshold: number
): ConsoleHealth {
  const count = ledger.countSince(COUNTED_KINDS, now - HEALTH_WINDOW_MS);
  const last = ledger
    .entries()
    .filter((e) => COUNTED_KINDS.includes(e.kind))
    .at(-1);
  const errors = {
    renderLast60s: count,
    lastDigest: last?.digest ?? null,
    lastAt: last ? new Date(last.at).toISOString() : null,
  };
  return count >= threshold
    ? {
        status: 503,
        body: {
          ok: false,
          app: "pod-admin",
          degraded: "render-errors",
          errors,
        },
      }
    : { status: 200, body: { ok: true, app: "pod-admin", errors } };
}
