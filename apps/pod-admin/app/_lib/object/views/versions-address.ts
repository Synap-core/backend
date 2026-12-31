/**
 * Which of an object's two versions an address opens (`object-versions.tsx`),
 * and the address of each. PURE: the page and the server's redirect read it.
 */
import { BESIDE_PARAM, BESIDE_TAB_PARAM } from "../../beside/beside-model";

/** `?version=normal`: the normal version's address. */
export const VERSION_PARAM = "version";
export const NORMAL_VERSION = "normal";

/** What an address may say without pointing INTO the object: an object open beside, a run's kind. */
const keptParams = (): readonly string[] => [
  // Read when asked: `beside-model` imports the address parser that imports
  // this file, so its names may not exist yet while this one loads.
  BESIDE_PARAM,
  BESIDE_TAB_PARAM,
  "flowType",
];

/**
 * Whether an address opens the normal version: it says so, or it points at a
 * part of it (a tab, a waiting change, an anchor). Any other name counts, so
 * a link made for the normal version tomorrow opens it too.
 */
export function opensNormal(names: Iterable<string>, hash = ""): boolean {
  const kept = keptParams();
  return hash.length > 1 || [...names].some((name) => !kept.includes(name));
}

/** The address of one version, on the same path. */
export function versionHref(
  pathname: string,
  params: Pick<URLSearchParams, "get"> | null,
  to: "page" | "normal"
): string {
  const next = new URLSearchParams();
  for (const name of keptParams()) {
    const value = params?.get(name);
    if (value) next.set(name, value);
  }
  if (to === "normal") next.set(VERSION_PARAM, NORMAL_VERSION);
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}
