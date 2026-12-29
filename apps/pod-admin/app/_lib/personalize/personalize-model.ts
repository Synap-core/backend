/**
 * The Page panel, as state: pure (no React, no reads), so every state it can
 * draw is a tested input → output.
 *
 *   personalize  type, template, settings, preview (the default state)
 *   making       the pod is making it
 *   failed       it was not made; nothing changed
 *   edited       the page was changed by hand: replace that, or not
 *   made         saved, not shared
 *   share        who can see it, and the ways to share it
 *
 * Each type keeps its own recipe, so looking at Slides never loses the Page
 * being set up. The state outlives the panel (it closes, the page stays).
 */

import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@synap-core/api-types";
import {
  PAGE_TYPES,
  defaultRecipe,
  recipeKey,
  type PageRecipe,
  type PageTemplate,
  type PageType,
} from "../object/content/made-page";
import { NO_PEOPLE, type PeopleCount } from "../object/share/page-people-model";
import type { PublicSectionView } from "../object/share/public-section-model";

type Out = inferRouterOutputs<AppRouter>;

export type PanelStep =
  "personalize" | "making" | "failed" | "edited" | "made" | "share";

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
  /** What the pod was last asked to make: its answer is about this alone. */
  asked: PageRecipe | null;
  /** The last try saved nothing, and the settings moved before it was read. */
  notSaved: boolean;
  sharing: Sharing;
  /** The recipes before each change, the last one nearest; and those undone. */
  past: readonly PageRecipe[];
  future: readonly PageRecipe[];
}

export type PanelMove =
  | { do: "type"; type: PageType }
  | { do: "template"; template: PageTemplate }
  | { do: "setting"; key: string; value: string | boolean }
  /** One of the person's own templates: a whole recipe. */
  | { do: "recipe"; recipe: PageRecipe }
  | { do: "undo" }
  | { do: "redo" }
  | { do: "make"; then: "made" | "share" }
  | { do: "madeIt"; pageId: string; recipe: PageRecipe }
  | { do: "failed" }
  | { do: "edited" }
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
  asked: null,
  notSaved: false,
  sharing: "page",
  past: [],
  future: [],
};

/** Where the panel starts: on `recipe` when the address names one. */
export function panelStart(recipe: PageRecipe | null): PanelState {
  return recipe ? withRecipe(PANEL_START, recipe) : PANEL_START;
}

/** The most changes that can be undone. */
const UNDO_MAX = 50;

/** The recipe on screen. */
export function currentRecipe(state: PanelState): PageRecipe {
  return state.recipes[state.type];
}

/**
 * Another recipe on screen. "Saved", "It wasn't made" and "changed by hand"
 * were said of the one before, so they are over; what is being made, or
 * shared, goes on. Only the full page moves settings over the last two, and it
 * does not show them: that nothing was saved is kept, to be said (`notSaved`).
 */
function withRecipe(state: PanelState, recipe: PageRecipe): PanelState {
  return {
    ...state,
    step: ["making", "share"].includes(state.step) ? state.step : "personalize",
    notSaved: state.notSaved || triedInVain(state),
    type: recipe.type,
    recipes: { ...state.recipes, [recipe.type]: recipe },
  };
}

/** A change the person made: the recipe it replaces can be brought back. */
function changed(state: PanelState, recipe: PageRecipe): PanelState {
  // The type's own recipe, whichever type is on screen.
  const was = state.recipes[recipe.type];
  if (recipeKey(was) === recipeKey(recipe)) return withRecipe(state, recipe);
  return {
    ...withRecipe(state, recipe),
    past: [...state.past, was].slice(-UNDO_MAX),
    future: [],
  };
}

/** The last try saved nothing: it failed, or its page was changed by hand. */
export function triedInVain(state: PanelState): boolean {
  return state.step === "failed" || state.step === "edited";
}

export function panelMove(state: PanelState, move: PanelMove): PanelState {
  const recipe = currentRecipe(state);
  switch (move.do) {
    case "type":
      return withRecipe(state, state.recipes[move.type]);
    case "template":
      return changed(state, { ...recipe, template: move.template });
    case "setting":
      return changed(state, {
        ...recipe,
        settings: { ...recipe.settings, [move.key]: move.value },
      });
    case "recipe":
      return changed(state, move.recipe);
    case "undo": {
      const back = state.past.at(-1);
      if (!back) return state;
      return {
        ...withRecipe(state, back),
        past: state.past.slice(0, -1),
        future: [state.recipes[back.type], ...state.future],
      };
    }
    case "redo": {
      const [next, ...rest] = state.future;
      if (!next) return state;
      return {
        ...withRecipe(state, next),
        past: [...state.past, state.recipes[next.type]],
        future: rest,
      };
    }
    case "make":
      return {
        ...state,
        step: "making",
        then: move.then,
        asked: recipe,
        notSaved: false,
      };
    case "madeIt":
      return {
        ...state,
        // The full page may have moved the settings while it was made: they
        // are not saved. Share says that itself.
        step:
          state.then === "made" && recipeKey(move.recipe) !== recipeKey(recipe)
            ? "personalize"
            : state.then,
        made: { pageId: move.pageId, recipe: move.recipe },
      };
    case "failed":
      return { ...state, step: "failed" };
    case "edited":
      // The yes this asks for replaces ONE page: never asked over another recipe.
      return state.asked && recipeKey(state.asked) === recipeKey(recipe)
        ? { ...state, step: "edited" }
        : { ...state, step: "personalize", notSaved: true };
    case "personalize":
      // From the full page, opened again while a page is being made: it still is.
      return state.step === "making"
        ? state
        : { ...state, step: "personalize" };
    case "share":
      return state.step === "making"
        ? { ...state, then: "share" }
        : { ...state, step: "share" };
    case "sharing":
      return { ...state, sharing: move.sharing };
  }
}

/** A page made from the document, as the pod reads it (`documents.madePages`). */
export type MadePage = Out["documents"]["madePages"]["pages"][number];

/**
 * The page the recipe on screen makes or renews: the one made here, else the
 * person's own of the same type and template, made any day. Its settings may
 * be older than the ones on screen (`isAsShown`); it is still the page people
 * open, public or not.
 */
export function pageOnScreen(
  state: PanelState,
  pages: readonly MadePage[] | null
): { pageId: string; recipe: PageRecipe } | null {
  const { type, template } = currentRecipe(state);
  const same = (p: { recipe: PageRecipe }) =>
    p.recipe.type === type && p.recipe.template === template;
  if (state.made && same(state.made)) return state.made;
  return pages?.find((p) => p.mine && same(p)) ?? null;
}

/** The page is drawn with exactly the settings on screen. */
export function isAsShown(
  page: { recipe: PageRecipe },
  state: PanelState
): boolean {
  return recipeKey(page.recipe) === recipeKey(currentRecipe(state));
}

/** One of the person's own templates, as the pod keeps it. */
export type MyTemplate =
  Out["preferences"]["pageTemplates"]["templates"][number];

/** The person's own template the recipe on screen IS, if any. */
export function myTemplateShown(
  mine: readonly MyTemplate[],
  recipe: PageRecipe
): MyTemplate | null {
  const key = recipeKey(recipe);
  return mine.find((m) => recipeKey(m.recipe) === key) ?? null;
}

export type Audience = "unread" | "nobody" | "space" | "owner" | "anyone";

/**
 * Who can see it now. "Nobody" only once the pod said no such page exists: a
 * read that is not back, or failed, is `unread`. `sure: false` = whether a
 * public copy exists, or who it was shared with by name, is not known (still
 * read, the read failed, or this person may not ask): the line then says so, never "only" the people it names.
 */
export function whoSees(input: {
  /** What is shared exists; `null` = not known yet. */
  exists: boolean | null;
  inSpace: boolean;
  publicCopy: PublicSectionView["kind"] | null;
  /** People it was shared with by name; null = not known. */
  people: PeopleCount | null;
}): { audience: Audience; sure: boolean; people: PeopleCount } {
  if (input.exists === null)
    return { audience: "unread", sure: true, people: NO_PEOPLE };
  if (!input.exists)
    return { audience: "nobody", sure: true, people: NO_PEOPLE };
  const live =
    input.publicCopy === "live" || input.publicCopy === "confirmStop";
  if (live) return { audience: "anyone", sure: true, people: NO_PEOPLE };
  return {
    audience: input.inSpace ? "space" : "owner",
    people: input.people ?? NO_PEOPLE,
    sure:
      input.people !== null &&
      input.publicCopy !== null &&
      !["checking", "unread", "notAllowed"].includes(input.publicCopy),
  };
}
