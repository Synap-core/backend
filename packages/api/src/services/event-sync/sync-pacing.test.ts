import { describe, expect, it } from "vitest";
import {
  INITIAL_PACE,
  RATE_LIMIT_BACKOFF_FIRST_MS,
  paceAfterRateLimit,
} from "./sync-pacing.js";

/**
 * Live, 19 Dec 2026, Google connection 8848af0b: a 429 that named "now"
 * stored retryAt = the failure time, so nothing held the next run.
 */
describe("paceAfterRateLimit: the wait after a run that ended on a rate limit", () => {
  const NOW = Date.parse("2026-12-19T16:01:58.000Z");
  const waitOf = (providerRetryAt?: string) =>
    Date.parse(paceAfterRateLimit(INITIAL_PACE, NOW, providerRetryAt).retryAt) -
    NOW;

  it("a provider time of now, or one already passed, still waits the backoff", () => {
    expect(waitOf(new Date(NOW).toISOString())).toBe(
      RATE_LIMIT_BACKOFF_FIRST_MS
    );
    expect(waitOf(new Date(NOW - 60_000).toISOString())).toBe(
      RATE_LIMIT_BACKOFF_FIRST_MS
    );
  });

  it("a provider time sooner than the backoff waits the backoff", () => {
    expect(waitOf(new Date(NOW + 5_000).toISOString())).toBe(
      RATE_LIMIT_BACKOFF_FIRST_MS
    );
  });

  it("a provider time later than the backoff is kept", () => {
    expect(waitOf(new Date(NOW + 30 * 60_000).toISOString())).toBe(30 * 60_000);
  });

  it("no provider time: the backoff", () => {
    expect(waitOf()).toBe(RATE_LIMIT_BACKOFF_FIRST_MS);
  });
});
