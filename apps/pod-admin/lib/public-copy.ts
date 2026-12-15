/**
 * The PUBLIC COPY page's address and what its responses carry: the pure half
 * of `proxy.ts` for `app/d/[token]`, beside `route-policy.ts`.
 *
 * `/d/<token>` is the page a stranger opens for a published copy. The pod's
 * one page-link builder (`sharePageUrl`, `packages/api/src/utils/deep-links.ts`)
 * points here when no external showcase site is configured, so a hosted and a
 * self-hosted pod both give out a working link.
 *
 * It is NOT a matcher exclusion: the matcher skips paths by their first
 * characters, so excluding `d` would strip the gate from `/device`, `/display`
 * and every other page that starts with a d. The proxy matches it like any
 * page and lets EXACTLY `/d/<one segment>` through ungated
 * ({@link isPublicCopyPath}), with {@link PUBLIC_COPY_RESPONSE_HEADERS}.
 */

import type { Metadata } from "next";
import { resolveLocale, type Locale } from "@synap-core/types/i18n";

/** `/d/<token>`: one non-empty segment after `/d/`, nothing below it. */
export function isPublicCopyPath(path: string): boolean {
  return /^\/d\/[^/]+$/.test(path);
}

/**
 * The request header the proxy sets on a public copy page (and deletes from
 * anything a client sends), so the root layout mounts the public providers:
 * no tRPC client, no session read, no presence, nothing that asks the pod
 * but the copy's own public read.
 */
export const PUBLIC_PAGE_HEADER = "x-pod-public-page";
export const PUBLIC_PAGE_COPY = "copy";

/**
 * Sent with every public copy page:
 *   - `X-Robots-Tag`: a copy is shared by its link, never found by a search
 *     engine (the page also carries the robots meta);
 *   - `Referrer-Policy: no-referrer`: the token is the capability and sits in
 *     the address; a link followed from the copy must not carry it away;
 *   - `Cache-Control: no-store`: a stopped copy must not live on in a cache.
 */
export const PUBLIC_COPY_RESPONSE_HEADERS: Readonly<Record<string, string>> =
  Object.freeze({
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });

/**
 * Every header the proxy itself sets on a request carries this prefix
 * (identity, role, the public-page mark). A request reaches a page with
 * none a client sent: the proxy deletes them all, derived from the prefix,
 * never a hand list a new header could miss ({@link withoutPodHeaders}).
 */
export const POD_HEADER_PREFIX = "x-pod-";

/** `headers` with every {@link POD_HEADER_PREFIX} header removed. */
export function withoutPodHeaders(headers: Headers): Headers {
  const out = new Headers(headers);
  for (const name of ["x-pod-admin-id", "x-pod-admin-email", "x-pod-admin-name", "x-pod-console-role"]) out.delete(name); // NEGCTL M30: hand list
  return out;
}

/**
 * The reader's catalog language from an `Accept-Language` header (the one
 * resolver, `resolveLocale`): the public page's title and its first render
 * use it, so the page draws once, in that language.
 */
export function publicCopyLocale(acceptLanguage: string | null): Locale {
  return resolveLocale(
    (acceptLanguage ?? "")
      .split(",")
      .map((part) => part.split(";")[0]!.trim())
      .filter(Boolean)
  );
}

/** The page's robots meta: never indexed, followed, cached or image-indexed. */
export const PUBLIC_COPY_ROBOTS: NonNullable<Metadata["robots"]> = {
  index: false,
  follow: false,
  nocache: true,
  googleBot: { index: false, follow: false, noimageindex: true },
};
