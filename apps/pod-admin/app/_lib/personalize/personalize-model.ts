/**
 * The Page panel, as state: pure (no React, no reads), so every state it can
 * draw is a tested input → output.
 *
 *   personalize  type, template, settings, preview (the default state)
 *   making       the pod is making it
 *   failed       it was not made; nothing changed
 *   made         saved, not shared
 *   share        who can see it, and the ways to share it
 *
 * Each type keeps its own recipe, so looking at Slides never loses the Page
 * being set up. The state outlives the panel (it closes, the page stays).
 */

import {
  PAGE_TYPES,
  defaultRecipe,
  recipeKey,
  type PageRecipe,
  type PageTemplate,
  type PageType,
} from "../object/content/made-page";
import type { PublicSectionView } from "../object/share/public-section-model";

export type PanelStep = "personalize" | "making" | "failed" | "made" | "share";

/** What the person shares: the page made here, or the document as it is. */
export type Sharing = "page" | "document";

export interface PanelState {
  step: PanelStep;
  type: PageType;
  recipes: Readonly<Record<PageType, PageRecipe>>;
  /** The page last made here, and the recipe it was made with. */
  made: { pageId: string; recipe: PageRecipe } | null;
  /** Where a page that was just made leads. */
  then: "made" | "share";
  sharing: Sharing;
}

export type PanelMove =
  | { do: "type"; type: PageType }
  | { do: "template"; template: PageTemplate }
  | { do: "setting"; key: string; value: string | boolean }
  /** One of the person's own templates: a whole recipe. */
  | { do: "recipe"; recipe: PageRecipe }
  | { do: "make"; then: "made" | "share" }
  | { do: "madeIt"; pageId: string; recipe: PageRecipe }
  | { do: "failed" }
  | { do: "personalize" }
  | { do: "share" }
  | { do: "sharing"; sharing: Sharing };

export const PANEL_START: PanelState = {
  step: "personalize",
  type: "page",
  recipes: Object.fromEntries(
    PAGE_TYPES.map((type) => [type, defaultRecipe(type)])
  ) as Record<PageType, PageRecipe>,
  made: null,
  then: "made",
  sharing: "page",
};

/** The recipe on screen. */
export function currentRecipe(state: PanelState): PageRecipe {
  return state.recipes[state.type];
}

function withRecipe(state: PanelState, recipe: PageRecipe): PanelState {
  return {
    ...state,
    type: recipe.type,
    recipes: { ...state.recipes, [recipe.type]: recipe },
  };
}

export function panelMove(state: PanelState, move: PanelMove): PanelState {
  const recipe = currentRecipe(state);
  switch (move.do) {
    case "type":
      return { ...state, type: move.type };
    case "template":
      return withRecipe(state, { ...recipe, template: move.template });
    case "setting":
      return withRecipe(state, {
        ...recipe,
        settings: { ...recipe.settings, [move.key]: move.value },
      });
    case "recipe":
      return withRecipe(state, move.recipe);
    case "make":
      return { ...state, step: "making", then: move.then };
    case "madeIt":
      return {
        ...state,
        step: state.then,
        made: { pageId: move.pageId, recipe: move.recipe },
      };
    case "failed":
      return { ...state, step: "failed" };
    case "personalize":
      return { ...state, step: "personalize" };
    case "share":
      return { ...state, step: "share" };
    case "sharing":
      return { ...state, sharing: move.sharing };
  }
}

/** The made page the recipe on screen draws; null when it is not made (yet, or as it is set now). */
export function madeAsShown(state: PanelState): { pageId: string } | null {
  const { made } = state;
  return made && recipeKey(made.recipe) === recipeKey(currentRecipe(state))
    ? made
    : null;
}

export interface MyTemplate {
  id: string;
  name: string;
  recipe: PageRecipe;
}

/** The person's own template the recipe on screen IS, if any. */
export function myTemplateShown(
  mine: readonly MyTemplate[],
  recipe: PageRecipe
): MyTemplate | null {
  const key = recipeKey(recipe);
  return mine.find((m) => recipeKey(m.recipe) === key) ?? null;
}

export type Audience = "nobody" | "space" | "owner" | "anyone";

/**
 * Who can see it now. `sure: false` = whether a public copy exists is not
 * known (still read, or the read failed, or this person may not ask): the
 * line then says so, never "only" the people it names.
 */
export function whoSees(input: {
  /** What is shared exists (a page not made yet is seen by nobody). */
  exists: boolean;
  inSpace: boolean;
  publicCopy: PublicSectionView["kind"] | null;
}): { audience: Audience; sure: boolean } {
  if (!input.exists) return { audience: "nobody", sure: true };
  const live =
    input.publicCopy === "live" || input.publicCopy === "confirmStop";
  if (live) return { audience: "anyone", sure: true };
  return {
    audience: input.inSpace ? "space" : "owner",
    sure:
      input.publicCopy !== null &&
      !["checking", "unread", "notAllowed"].includes(input.publicCopy),
  };
}
