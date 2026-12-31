import { describe, expect, it } from "vitest";
import {
  PAGE_TYPES,
  defaultRecipe,
  recipeOfLook,
  renderPage,
  templatesOf,
} from "@synap-core/markdown-core/made-page";
import { diagnoseHtmlPage } from "../document-patch/document-diagnostics.js";
import { readHtmlPage } from "../document-patch/html-page-check.js";
import {
  MAX_BASES,
  withBase,
  isPageEdited,
  isSourceChanged,
  readMadeFrom,
} from "./make-page.js";

describe("the html page door takes every template", () => {
  const all = PAGE_TYPES.flatMap((type) =>
    templatesOf(type).flatMap((template) =>
      ["paper", "ink"].map((theme) => {
        const base = defaultRecipe(type);
        const settings =
          "theme" in base.settings
            ? { ...base.settings, theme }
            : base.settings;
        return [
          `${type}/${template}/${theme}`,
          { ...base, template, settings },
        ] as const;
      })
    )
  );
  it.each(all)("%s: accepted, with no warnings", (_, recipe) => {
    const html = renderPage({
      title: "Launch plan",
      markdown:
        "Lead\n\n## Goals\n\n- a\n\n## Next\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
      recipe,
      variables: { owner: "Camille Roy", date: "2026-12-26T00:00:00Z" },
    });
    expect(readHtmlPage({ content: html }).ok).toBe(true);
    // No unknown --synap-* token, no network load, no navigation.
    expect(diagnoseHtmlPage(html)).toEqual([]);
  });
});

describe("the stored link", () => {
  const recipe = defaultRecipe("slides");

  it("reads madeFrom, and only a complete one", () => {
    expect(
      readMadeFrom({
        madeFrom: {
          documentId: "d",
          revision: 3,
          bases: [
            { page: 1, document: "v1", recipe },
            { page: 4, document: 7, recipe: { type: "poster" } },
            { document: "v2" },
            null,
          ],
          recipe,
          lang: "fr",
          pageRevision: 2,
        },
      })
    ).toEqual({
      documentId: "d",
      revision: 3,
      bases: [
        { page: 1, document: "v1", recipe },
        { page: 4, document: null, recipe: null },
      ],
      recipe,
      lang: "fr",
      pageRevision: 2,
    });
    expect(
      readMadeFrom({ madeFrom: { documentId: "d", revision: "3", recipe } })
    ).toBeNull();
    expect(
      readMadeFrom({
        madeFrom: {
          documentId: "d",
          revision: 3,
          recipe: { ...recipe, template: "poster" },
        },
      })
    ).toBeNull();
    expect(readMadeFrom({ reads: [] })).toBeNull();
    expect(readMadeFrom(null)).toBeNull();
  });

  it("names a base once, with how it was drawn, and lets the oldest go", () => {
    const wide = {
      ...recipe,
      settings: { ...recipe.settings, theme: "ink" },
    } as typeof recipe;
    const one = withBase([], { page: 1, document: "v1", recipe });
    expect(withBase(one, { page: 2, document: "v1", recipe })).toBe(one);
    // The page came out the same: it is still the version it was.
    expect(withBase(one, { page: 1, document: "v2", recipe })).toBe(one);
    // Another look of the same text reads back another way.
    expect(withBase(one, { page: 2, document: "v1", recipe: wide })).toEqual([
      ...one,
      { page: 2, document: "v1", recipe: wide },
    ]);
    let many = one;
    for (let page = 2; page <= MAX_BASES + 5; page += 1)
      many = withBase(many, { page, document: `v${page}`, recipe });
    expect(many).toHaveLength(MAX_BASES);
    expect(many[0]!.page).toBe(6);
    expect(many.at(-1)!.page).toBe(MAX_BASES + 5);
    expect(JSON.stringify(many).length).toBeLessThan(MAX_BASES * 300);
  });

  it("a page made before recipes reads as the recipe of its look", () => {
    expect(
      readMadeFrom({
        madeFrom: { documentId: "d", revision: 3, look: "report" },
      })
    ).toEqual({
      documentId: "d",
      revision: 3,
      bases: [],
      recipe: recipeOfLook("report"),
      lang: "en",
      pageRevision: null,
    });
    expect(
      readMadeFrom({
        madeFrom: { documentId: "d", revision: 3, look: "poster" },
      })
    ).toBeNull();
  });

  it("source changed = the source revision moved past the stamp", () => {
    expect(isSourceChanged(3, 3)).toBe(false);
    expect(isSourceChanged(3, 4)).toBe(true);
    expect(isSourceChanged(3, 2)).toBe(false);
  });

  it("changed by hand = the page's revision moved past the one it was made at", () => {
    expect(isPageEdited({ pageRevision: 2 }, 2)).toBe(false);
    expect(isPageEdited({ pageRevision: 2 }, 3)).toBe(true);
    // Never recorded: only a page still at its first revision is sure.
    expect(isPageEdited({ pageRevision: null }, 1)).toBe(false);
    expect(isPageEdited({ pageRevision: null }, 2)).toBe(true);
  });
});
