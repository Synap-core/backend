/**
 * The pod's public address, as the console's SERVER knows it, and the one
 * rule that decides whether a value is a usable address.
 *
 * Next's NEXT_PUBLIC_* values are build-time substitutions, so they cannot be
 * trusted for a reusable image whose Pod hostname changes at claim/restore.
 * The server reads `POD_PUBLIC_URL` at request time; the browser gets it from
 * `lib/pod-address.ts` (the root layout's prop, or `/api/runtime-config`).
 * No React in here: server code, route handlers and the browser share it.
 */

export const POD_PUBLIC_URL_CONFIGURATION_ERROR =
  "This Pod Console is not configured with the Pod's secure API URL. A Pod owner needs to set PUBLIC_URL to the Pod's HTTPS address and restart Pod Console.";

/** The origin of `value` when it is a usable pod address, else null. */
export function canonicalPublicPodUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    const localHttp =
      url.protocol === "http:" &&
      (url.hostname === "localhost" ||
        url.hostname === "127.0.0.1" ||
        url.hostname === "[::1]");
    if (
      (url.protocol !== "https:" && !localHttp) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * The address from the environment, read at request time; "" when it is
 * missing or not usable. Server only (the browser never sees `process.env`).
 */
export function serverPodUrl(): string {
  return canonicalPublicPodUrl(process.env.POD_PUBLIC_URL?.trim()) ?? "";
}
