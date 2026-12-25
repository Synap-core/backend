/**
 * The catalog's version, chosen by a person over another one the space has
 * (`package-updates/catalog-choice.ts`): how the choice is carried, and when
 * the space follows the catalog again. Pure.
 */
import type { TemplateState } from "@synap/database";

/**
 * What `slug` was given, once an apply brought `version` whole: the space
 * follows the catalog again. For the write that records that apply's end,
 * and only there: until then whatever holds the catalog back stays.
 */
export function givenWhole(
  given: TemplateState["given"],
  slug: string | null | undefined,
  version: string
): TemplateState["given"] {
  return slug && given?.[slug] && given[slug].version !== version
    ? { ...given, [slug]: { version } }
    : given;
}

/**
 * Was the body read from the catalog? `chosen`: a person who may accept this
 * space's updates chose THIS version of it over what the space has, knowing
 * that it may be older (`package-updates/catalog-choice.ts`).
 */
export type FromCatalog = boolean | { chosen: string };

/** Is the version offered the one a person chose for this space? */
export const isChosen = (
  from: FromCatalog | undefined,
  offered: string | null | undefined
): boolean => typeof from === "object" && !!offered && from.chosen === offered;
