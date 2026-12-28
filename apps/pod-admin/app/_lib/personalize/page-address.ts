/**
 * The full page's address: the document's own, with `?make=<recipe>`, so a
 * reload, a bookmark and Back all know it. Pure. The recipe is written as its
 * type, its template and each setting that is not the default:
 *
 *   ?make=page.update.width_wide
 *
 * It says what is on screen and nothing more: opening one makes nothing. It
 * is read strictly (`parseRecipe`); an address that is not a recipe opens the
 * document.
 */

import {
  defaultRecipe,
  isPageType,
  parseRecipe,
  settingsOf,
  type PageRecipe,
} from "../object/content/made-page";

export const MAKE_PARAM = "make";

export function recipeAddress(recipe: PageRecipe): string {
  const start = defaultRecipe(recipe.type).settings;
  return [
    recipe.type,
    recipe.template,
    ...settingsOf(recipe.type)
      .filter((f) => recipe.settings[f.key] !== start[f.key])
      .map((f) => `${f.key}_${recipe.settings[f.key]}`),
  ].join(".");
}

export function recipeFromAddress(
  raw: string | null | undefined
): PageRecipe | null {
  const [type, template, ...rest] = (raw ?? "").split(".");
  if (!isPageType(type)) return null;
  const booleans = new Set(
    settingsOf(type)
      .filter((f) => f.type === "boolean")
      .map((f) => f.key)
  );
  const settings = Object.fromEntries(
    rest.map((part) => {
      const at = part.indexOf("_");
      const key = part.slice(0, at);
      const value = part.slice(at + 1);
      return [
        key,
        booleans.has(key) && (value === "true" || value === "false")
          ? value === "true"
          : value,
      ];
    })
  );
  const read = parseRecipe({ type, template, settings });
  return read.ok ? read.recipe : null;
}

/** `href` with the full page on `recipe`, or without it; the rest is kept. */
export function makeHref(href: string, recipe: PageRecipe | null): string {
  const url = new URL(href, "http://local.invalid");
  if (recipe) url.searchParams.set(MAKE_PARAM, recipeAddress(recipe));
  else url.searchParams.delete(MAKE_PARAM);
  return `${url.pathname}${url.search}${url.hash}`;
}
