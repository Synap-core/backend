/**
 * Which of an object's two versions an address opens (`object-versions.tsx`),
 * and the address of each. PURE: the page and the server's redirect read it.
 */
import { BESIDE_PARAM } from "../../beside/beside-model";
import { SUBJECT_PARAM } from "./handed-object";

/** `?version=normal`: the normal version's address; `?version=page`: the page's. */
export const VERSION_PARAM = "version";

/** What an address may say without pointing INTO the object: an object open beside, a run's kind, the object it is opened for. */
const keptParams = (): readonly string[] => [
  // Read when asked: `beside-model` imports the address parser that imports
  // this file, so its names may not exist yet while this one loads.
  BESIDE_PARAM,
  "flowType",
  SUBJECT_PARAM,
];

/** Which version a bare address opens: the page, except a closed goal's. */
export type Landing = "page" | "normal";

/**
 * Whether an address opens the normal version: it says so, or it points at a
 * part of it (a tab, a waiting change, an anchor). Any other name counts, so
 * a link made for the normal version tomorrow opens it too. `tab=home` names
 * the page: a Home was a tab before it had the whole view.
 */
export function opensNormal(
  params: Iterable<readonly [string, string]>,
  hash = "",
  landing: Landing = "page"
): boolean {
  const all = [...params];
  const asked = all.find(([name]) => name === VERSION_PARAM)?.[1];
  if (asked === "page") return false;
  const kept = keptParams();
  const home = all.some(([name, value]) => name === "tab" && value === "home");
  const into = all.some(
    ([name, value]) =>
      !kept.includes(name) && !(name === "tab" && value === "home")
  );
  return hash.length > 1 || into || (landing === "normal" && !home);
}

/**
 * Whether an address (a path or absolute) is just the page of object `id`:
 * its page on the console or on `/open`, a goal's in its project. One that
 * points into it (a tab, one of its surfaces) is not, nor one that opens it for
 * another object (`?subject=`): it opens what it names.
 */
export function isOwnPage(href: string, id: string): boolean {
  let url: URL;
  try {
    url = new URL(href, "http://console.invalid");
  } catch {
    return false;
  }
  if (url.searchParams.has(SUBJECT_PARAM)) return false;
  if (opensNormal(url.searchParams, url.hash)) return false;
  const m = /^\/(?:open\/[^/]+|projects\/[^/]+\/goals|[^/]+)\/([^/]+)\/?$/.exec(
    url.pathname
  );
  return m?.[1]?.toLowerCase() === id.toLowerCase();
}

/** The address of one version, on the same path. */
export function versionHref(
  pathname: string,
  params: Pick<URLSearchParams, "get"> | null,
  to: Landing,
  landing: Landing = "page"
): string {
  const next = new URLSearchParams();
  for (const name of keptParams()) {
    const value = params?.get(name);
    if (value) next.set(name, value);
  }
  if (to === "normal" || landing === "normal") next.set(VERSION_PARAM, to);
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}
