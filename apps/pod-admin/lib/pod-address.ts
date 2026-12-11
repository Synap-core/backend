import { useSyncExternalStore } from "react";
import {
  POD_PUBLIC_URL_CONFIGURATION_ERROR,
  canonicalPublicPodUrl,
  serverPodUrl,
} from "./public-pod-url";

/**
 * THE one place the console's code asks "where is my pod?".
 *
 * The address is a request-time value (a managed pod changes hostname without
 * a rebuild), so it is never read at import: every use calls `podUrl()` inside
 * a function, handler or queryFn (tripwire `no-frozen-pod-url`).
 *
 *  - On the server it is `POD_PUBLIC_URL`, read directly (never shared between
 *    requests through this module).
 *  - In the browser it is whatever `Providers` stored before it mounted any
 *    child: the root layout's prop (travels in the RSC payload, so it survives
 *    a failed HTML render), else `GET /api/runtime-config`. Until then it
 *    THROWS: a read with no address must fail by name, never go to the
 *    console's own origin.
 */

let known: string | null = null;
const listeners = new Set<() => void>();

/** Store the address the browser was given. False (nothing stored) when it is not a usable address. */
export function setPodAddress(raw: unknown): boolean {
  const address = canonicalPublicPodUrl(raw);
  if (address === null) return false;
  if (known !== address) {
    known = address;
    for (const l of listeners) l();
  }
  return true;
}

/** Forget it (tests, and a browser starting over). */
export function resetPodAddress(): void {
  known = null;
  for (const l of listeners) l();
}

function current(): string | null {
  if (typeof window === "undefined") return serverPodUrl() || null;
  return known;
}

/** The pod's public address; throws POD_PUBLIC_URL_CONFIGURATION_ERROR before it is known. */
export function podUrl(): string {
  const address = current();
  if (address === null) throw new Error(POD_PUBLIC_URL_CONFIGURATION_ERROR);
  return address;
}

/** The address, or null when it is not known (for the one caller that must tell). */
export function podUrlOrNull(): string | null {
  return current();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The address for React; throws like `podUrl()` (children mount only once it is known). */
export function usePodAddress(): string {
  const address = useSyncExternalStore(subscribe, current, current);
  if (address === null) throw new Error(POD_PUBLIC_URL_CONFIGURATION_ERROR);
  return address;
}

/** Where the browser asks when no server-passed value reached it. */
export const RUNTIME_CONFIG_PATH = "/api/runtime-config";

/** Read the address from the console's own origin; null when it cannot be read or is unusable. */
export async function fetchPodAddress(
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  try {
    const res = await fetchImpl(RUNTIME_CONFIG_PATH, { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { podUrl?: unknown };
    return canonicalPublicPodUrl(body.podUrl);
  } catch {
    return null;
  }
}
