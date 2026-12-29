/**
 * The Page panel, as state: pure (no React, no reads), so every state it can
 * draw is a tested input → output.
 *
 *   start     the pages this document already has: open, update, or another
 *             (with none, the panel draws `choose`)
 *   choose    type and template
 *   preview   what it will look like, its settings, and Save
 *   document  the document as it is, shared: no page made
 *
 * Saving opens the page, where it is shared: the panel has no step after
 * Save. A save that saved nothing stays on the preview and says why.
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

export type PanelStep = "start" | "choose" | "preview" | "document";

/** Why a save saved nothing: `edited` = its page was changed by hand. */
export type NotSaved = "failed" | "notAllowed" | "gone" | "edited";

/** A save: of what, and over which page (null: a new one). */
interface Attempt {
  recipe: PageRecipe;
  pageId: string | null;
}

export interface PanelState {
  step: PanelStep;
  type: PageType;
  recipes: Readonly<Record<PageType, PageRecipe>>;
  /** The page picked to update; a save renews it while its type and template stay. */
  updating: string | null;
  /** The pod is making this one. */
  saving: Attempt | null;
  /** The last save saved nothing: what it was for, and why. */
  notSaved: (Attempt & { why: NotSaved }) | null;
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
  /** Another step; what was chosen stays. */
  | { do: PanelStep }
  /** The panel is opened again. `pages`: the document has some. */
  | { do: "reopen"; pages: boolean }
  /** A page the document has: its own recipe, to change. */
  | { do: "update"; pageId: string; recipe: PageRecipe }
  | { do: "save"; pageId: string | null }
  | { do: "saved" }
  | { do: "notSaved"; why: NotSaved };

export const PANEL_START: PanelState = {
  step: "start",
  type: "page",
  recipes: Object.fromEntries(
    PAGE_TYPES.map((type) => [type, defaultRecipe(type)])
  ) as Record<PageType, PageRecipe>,
  updating: null,
  saving: null,
  notSaved: null,
  past: [],
  future: [],
};

/**
 * Where the panel starts: on `recipe`'s preview when the address names one.
 * `updating`: the page that was picked to update, before a reload.
 */
export function panelStart(
  recipe: PageRecipe | null,
  updating: string | null = null
): PanelState {
  return recipe
    ? { ...withRecipe(PANEL_START, recipe), step: "preview", updating }
    : PANEL_START;
}

/** The most changes that can be undone. */
const UNDO_MAX = 50;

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

/** What the preview says of the last save, when it saved nothing. */
export type SaveProblem =
  | "failed"
  | "notAllowed"
  /** The page it would update is no longer there. */
  | "gone"
  /** Its page was changed by hand: Save asks, and replaces that page alone. */
  | "replace"
  /** The same, but the settings have moved since: that yes is not on offer. */
  | "moved";

export function saveProblem(
  state: PanelState,
  pages: readonly MadePage[]
): SaveProblem | null {
  if (!state.notSaved) return null;
  const { why, recipe, pageId } = state.notSaved;
  if (why !== "edited") return why;
  // The yes is for that page and those settings, and no other.
  return recipeKey(recipe) === recipeKey(currentRecipe(state)) &&
    pageId === (pageToUpdate(state, pages)?.pageId ?? null)
    ? "replace"
    : "moved";
}

export function panelMove(state: PanelState, move: PanelMove): PanelState {
  const recipe = currentRecipe(state);
  switch (move.do) {
    case "type":
      return { ...state, type: move.type };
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
    case "choose":
      // Another page, not the one picked before: nothing of that one is left.
      return state.step === "start"
        ? { ...state, step: "choose", updating: null, notSaved: null }
        : { ...state, step: "choose" };
    case "start":
    case "preview":
    case "document":
      return { ...state, step: move.do };
    case "reopen":
      // A save that failed meanwhile first, with its reason; then its pages,
      // when it has some; else where the person was.
      if (state.notSaved) return { ...state, step: "preview" };
      return !state.saving && (move.pages || state.step === "document")
        ? { ...state, step: "start" }
        : state;
    case "update":
      // The one already picked, with what was changed since.
      if (
        state.updating === move.pageId &&
        state.recipes[move.recipe.type].template === move.recipe.template
      )
        return { ...state, type: move.recipe.type, step: "preview" };
      return {
        ...changed(state, move.recipe),
        step: "preview",
        updating: move.pageId,
        notSaved: null,
      };
    case "save":
      return {
        ...state,
        saving: { recipe, pageId: move.pageId },
        notSaved: null,
      };
    case "saved":
      return { ...state, saving: null };
    case "notSaved":
      return {
        ...state,
        step: "preview",
        saving: null,
        notSaved: {
          ...(state.saving ?? { recipe, pageId: state.updating }),
          why: move.why,
        },
      };
  }
}

/** A page made from the document, as the pod reads it (`documents.madePages`). */
export type MadePage = Out["documents"]["madePages"]["pages"][number];

/**
 * The page a save would update; null when it makes a new one. The one picked
 * to update, while its type and template are on screen; else the person's own
 * of that type and template (the pod's rule, `make-page.ts`), never one of the
 * PDFs of Dec 2026, which only a pick updates.
 *
 * This is the ONE place that rule is known on this side: every "Update" word,
 * every warning and the page a save names (`pageId`) ask here.
 */
export function pageToUpdate(
  state: PanelState,
  pages: readonly MadePage[]
): MadePage | null {
  const { type, template } = currentRecipe(state);
  const same = pages.filter(
    (p) => p.mine && p.recipe.type === type && p.recipe.template === template
  );
  return (
    same.find((p) => p.pageId === state.updating) ??
    same.find((p) => !p.pdf) ??
    null
  );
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

export type Audience = "space" | "owner" | "anyone";

/**
 * Who can see what is shared, now. `sure: false` = whether a public copy
 * exists, or who it was shared with by name, is not known (still read, the
 * read failed, or this person may not ask): the line then says so, never
 * "only" the people it names.
 */
export function whoSees(input: {
  inSpace: boolean;
  publicCopy: PublicSectionView["kind"] | null;
  /** People it was shared with by name; null = not known. */
  people: PeopleCount | null;
}): { audience: Audience; sure: boolean; people: PeopleCount } {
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
