/**
 * Which version of a document its page shows, as an address (versions plan
 * b24e4f1a, Track 2 slice 4): the page's own query, so a copied link opens the
 * same version, Back returns to the one before, and the beside panel stays.
 *
 *   (none)                     the working copy (the page as it was)
 *   ?at=<ref>                  that version, read-only (`documents.getAt`)
 *   ?compare=<ref>             what changed from <ref> to the working copy
 *   ?at=<ref>&compare=<ref2>   what changed between the two
 *
 * A ref is what `documents.getAt` reads (`read-document-at.ts`): a version
 * id, a release number, a release label or `released`. This module only
 * carries it; the pod resolves it, and says when it names nothing. `latest`
 * is the working copy, so it never stays in the address. Pure.
 */

export const VERSION_AT_PARAM = "at";
export const VERSION_COMPARE_PARAM = "compare";

/** The longest ref kept (the pod's own `DOCUMENT_AT_MAX_LENGTH`). */
const REF_MAX = 200;

export interface VersionAddress {
  /** The version read; null = the working copy. */
  at: string | null;
  /** The version compared with `at` (or with the working copy); null = no compare. */
  compare: string | null;
}

export const WORKING_COPY: VersionAddress = { at: null, compare: null };

function refOf(raw: string | null | undefined): string | null {
  const ref = (raw ?? "").trim();
  if (!ref || ref === "latest" || ref.length > REF_MAX) return null;
  return ref;
}

/** The version the page's query names (`useSearchParams` may be null outside Next). */
export function parseVersionAddress(
  params: Pick<URLSearchParams, "get"> | null | undefined
): VersionAddress {
  const at = refOf(params?.get(VERSION_AT_PARAM));
  const compare = refOf(params?.get(VERSION_COMPARE_PARAM));
  // A version compared with itself is that version, read.
  return { at, compare: compare === at ? null : compare };
}

/** True when the page shows anything but the working copy. */
export function isPastAddress(address: VersionAddress): boolean {
  return address.at !== null || address.compare !== null;
}

/**
 * The href `href` becomes when it shows `next`: every other parameter (the
 * beside panel's, a surface's) is kept, and a working copy leaves no `at` or
 * `compare` behind.
 */
export function versionHref(href: string, next: VersionAddress): string {
  const url = new URL(href, "http://local.invalid");
  url.searchParams.delete(VERSION_AT_PARAM);
  url.searchParams.delete(VERSION_COMPARE_PARAM);
  if (next.at) url.searchParams.set(VERSION_AT_PARAM, next.at);
  if (next.compare && next.compare !== next.at)
    url.searchParams.set(VERSION_COMPARE_PARAM, next.compare);
  const qs = url.searchParams.toString();
  return `${url.pathname}${qs ? `?${qs}` : ""}${url.hash}`;
}
