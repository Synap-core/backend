/**
 * What the doors that replace a key share: how an ended key is refused, and the
 * lifetime the new key keeps. Which key may be rotated is `readLiveKey`
 * (`@synap/database`).
 */
import { TRPCError } from "@trpc/server";
import { KeyEndedError } from "@synap/database";
import { DAY_MS } from "@synap-core/types/time";

/** An ended key is a refusal in the pod's words, not a failure. Rethrows. */
export function keyEndedAsRefusal(err: unknown): never {
  if (err instanceof KeyEndedError)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: err.message,
      cause: err,
    });
  throw err;
}

/** Days left on an expiry (fractional), or undefined for a key that never expires. */
export function remainingDays(expiresAt: Date | null): number | undefined {
  if (!expiresAt) return undefined;
  // Never 0, which would read as "never expires".
  return Math.max((expiresAt.getTime() - Date.now()) / DAY_MS, 1 / 1440);
}
