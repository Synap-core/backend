import { describe, expect, it } from "vitest";
import {
  PAGE_TYPES,
  defaultRecipe,
  settingsOf,
  templatesOf,
} from "../object/content/made-page";
import { makeHref, recipeAddress, recipeFromAddress } from "./page-address";

describe("a recipe in the address", () => {
  it("comes back as it was: every template, and every value of every setting", () => {
    let read = 0;
    for (const type of PAGE_TYPES) {
      const start = defaultRecipe(type);
      const recipes = [
        ...templatesOf(type).map((template) => ({ ...start, template })),
        ...settingsOf(type).flatMap((f) =>
          (f.type === "boolean" ? [true, false] : f.options).map((value) => ({
            ...start,
            settings: { ...start.settings, [f.key]: value },
          }))
        ),
      ];
      for (const recipe of recipes) {
        // Through a real address, where some characters are written otherwise.
        const url = new URL(makeHref("/open/document/d1", recipe), "http://x");
        expect(recipeFromAddress(url.searchParams.get("make"))).toEqual(recipe);
        read += 1;
      }
    }
    expect(read).toBeGreaterThan(25);
  });

  it("names only what is not the default", () => {
    expect(recipeAddress(defaultRecipe("page"))).toBe("page.report");
  });

  it.each([
    ["poster.report", "page"],
    ["page", "page"],
    ["page.pitch", "page"],
    ["page.update.width_huge", "page"],
    ["slides.recap.colour_red", "slides"],
    ["pdf.poster", "page"],
    ["slides.<script>", "slides"],
  ] as const)("%s cannot be read: the defaults of %s", (raw, type) => {
    expect(recipeFromAddress(raw)).toEqual(defaultRecipe(type));
  });

  it("an address of a PDF of before opens the page of its template", () => {
    expect(recipeFromAddress("pdf.memo.byline_true.paper_letter")).toEqual({
      ...defaultRecipe("page"),
      template: "memo",
      settings: { ...defaultRecipe("page").settings, cover: "byline" },
    });
  });

  it("no address at all opens no full page", () => {
    expect(recipeFromAddress(null)).toBeNull();
    expect(recipeFromAddress("")).toBeNull();
  });

  it("keeps the rest of the address, with it and without it", () => {
    const on = makeHref(
      "/open/document/d1?beside=x#top",
      defaultRecipe("slides")
    );
    expect(on).toBe("/open/document/d1?beside=x&make=slides.pitch#top");
    expect(makeHref(on, null)).toBe("/open/document/d1?beside=x#top");
  });
});
