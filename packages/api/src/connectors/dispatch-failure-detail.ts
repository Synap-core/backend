/**
 * What a failed provider dispatch says BEYOND its class (Sources wave
 * 9783abbc, defect 5). A pure leaf (only the service-marks door), so the sync
 * layer reads it without loading the dispatcher: `external-dispatch.ts`
 * classifies (`classifyDispatchFailure`) and stamps these at its single exit;
 * `classifySyncRead` reads them again from a message the executor carried
 * without them (a code skill's failure).
 */
import type { FailureErrorClass } from "@synap-core/types/failures";
import {
  resolveServiceIdFor,
  serviceOwnsUrl,
} from "@synap-core/types/service-marks";

/**
 * A provider's own "turn this on first" refusal, as Google and others word it.
 * Pinned to the phrases providers use; it cannot see a refusal worded another
 * way (that one stays `provider`, whose remedy is ours).
 */
export const PROVIDER_SETUP_MESSAGE =
  /has not been used|is disabled|not enabled|enable it|\bactivate\b/i;

/** The first https address in a provider's message (a "visit … to enable" link). */
const FIRST_HTTPS_URL = /https:\/\/[^\s"'<>)\]]+/i;

/**
 * What a failed dispatch says BEYOND its class, for the caller to act on
 * (Sources wave 9783abbc, defect 5):
 *   - `retryAt` (ISO) — a `rate_limited` failure's `Retry-After` (seconds or an
 *     HTTP date), when the provider sent one;
 *   - `setupUrl` — a `provider_setup` failure's fix link: the first https
 *     address in the provider's message, kept ONLY on the provider's own domain
 *     (`serviceOwnsUrl`). A link to anywhere else is never offered as the fix.
 * Pure: `now` is the clock the retry time is counted from.
 */
export function dispatchFailureDetail(args: {
  errorClass: FailureErrorClass | undefined;
  message?: string;
  headers?: Record<string, string> | null;
  /** The provider the call targeted (a tool name or provider config key). */
  provider?: string | null;
  now?: Date;
}): { retryAt?: string; setupUrl?: string } {
  if (args.errorClass === "rate_limited") {
    const retryAt = retryAfterAt(args.headers, args.now ?? new Date());
    return retryAt ? { retryAt } : {};
  }
  if (args.errorClass === "provider_setup") {
    const url = FIRST_HTTPS_URL.exec(args.message ?? "")?.[0]?.replace(
      /(?<![.,;:])[.,;:]+$/,
      ""
    );
    const service = resolveServiceIdFor({ provider: args.provider });
    return url && service && serviceOwnsUrl(service, url)
      ? { setupUrl: url }
      : {};
  }
  return {};
}

/**
 * `Retry-After` (delta seconds, or an HTTP date) as an ISO time; null when
 * absent, unreadable, or not in the future. A 429 that says "retry now"
 * (`Retry-After: 0`, or a date already passed) names no wait: read as one, the
 * scheduler retried at once and the page held nothing (live, 19 Dec 2026,
 * Google connection 8848af0b: retryAt equal to the failure time). Null lets the
 * caller's own backoff decide.
 */
function retryAfterAt(
  headers: Record<string, string> | null | undefined,
  now: Date
): string | null {
  const raw = Object.entries(headers ?? {}).find(
    ([k]) => k.toLowerCase() === "retry-after"
  )?.[1];
  if (typeof raw !== "string" || !raw.trim()) return null;
  const value = raw.trim();
  const at = /^\d+$/.test(value)
    ? now.getTime() + Number(value) * 1000
    : Date.parse(value);
  return Number.isNaN(at) || at <= now.getTime()
    ? null
    : new Date(at).toISOString();
}

/**
 * The class a failure's TEXT names, for a failure that reached the caller
 * without one: a code skill's `callProvider failed: provider call failed
 * (status 429)`, a run envelope that carries only its message. Pinned to the
 * wording the dispatcher and providers use (`(status NNN)`, "rate limit",
 * "too many requests", "timed out"); anything else is null: never a guess.
 */
export function classifyFailureText(
  message: string | null | undefined
): "rate_limited" | "transient" | null {
  const text = message ?? "";
  if (
    /\(status 429\)|\b429\b|rate.?limit|too many requests|resource.?exhausted/i.test(
      text
    )
  ) {
    return "rate_limited";
  }
  if (
    /\(status 5\d\d\)|\b50[0-4]\b|timed? ?out|temporarily unavailable/i.test(
      text
    )
  ) {
    return "transient";
  }
  return null;
}
