/**
 * The pure half of the pod console palette's find rows: which wire kinds are
 * "found objects" (they open through `/open/<id>`, no page of their own) and
 * the line under such a row.
 */
import {
  foundObjectProse,
  foundObjectSubtitle,
  type FoundObjectLike,
} from "@synap-core/types/vocabulary";

/**
 * What the find door names (`FoundObjectKind`, minus `entity`, which is also
 * an admin category). They open through `/open/<id>`, never a page of their
 * own, so they carry no `SEARCH_DESTINATION`.
 */
export const FOUND_CATEGORIES = [
  "project",
  "goal",
  "session",
  "document",
  "view",
  "automation",
  "rule",
  "skill",
] as const;
export type FoundCategory = (typeof FOUND_CATEGORIES)[number];

export function isFoundCategory(kind: string): kind is FoundCategory {
  return (FOUND_CATEGORIES as readonly string[]).includes(kind);
}

/**
 * The line under a found row, worded by the ONE found-object door
 * (`@synap-core/types/vocabulary`, shared with the browser palette): an entity
 * says its own kind then its preview; every other row shows only a line a
 * person wrote (a skill's or rule's description), because the group heading
 * already names the kind.
 */
export function foundSecondary(o: FoundObjectLike): string | undefined {
  const line =
    o.kind === "entity" ? foundObjectSubtitle(o) : foundObjectProse(o);
  return line || undefined;
}
