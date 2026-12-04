import { createHash } from "node:crypto";
import type { KeyGrant } from "@synap/database";

/** Sets are order-free: sort string arrays, sort keys, drop `undefined`. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) {
    const items = v.map(canonical);
    return items.every((i) => typeof i === "string")
      ? [...(items as string[])].sort()
      : items.map((i) => JSON.stringify(i)).sort();
  }
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, canonical(x)])
    );
  }
  return v;
}

/**
 * A stable fingerprint of what ONE key may touch (its scopes and the app it
 * acts as): equal for two grants that permit the same things in any order,
 * different as soon as a scope, a pin, a permission or the client differs. It
 * keys a cache that must never serve one grant's answer to another (the space
 * contract read, `space-start-read.ts`). A revoked or expired grant arrives as
 * a deny-all scope, so it fingerprints differently from the live one.
 */
export function grantFingerprint(grant: KeyGrant): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical({ s: grant.scopes, c: grant.clientId })))
    .digest("hex")
    .slice(0, 24);
}
