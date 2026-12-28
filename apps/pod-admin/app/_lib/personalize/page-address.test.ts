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
    expect(read).toBeGreaterThan(30);
  });

  it("names only what is not the default", () => {
    expect(recipeAddress(defaultRecipe("page"))).toBe("page.report");
  });

  it.each([
    null,
    "",
    "page",
    "poster.report",
    "page.pitch",
    "page.report.width_huge",
    "page.report.colour_red",
    "page.report.contents_yes",
  ])("%s is no recipe", (raw) => {
    expect(recipeFromAddress(raw)).toBeNull();
  });

  it("keeps the rest of the address, with it and without it", () => {
    const on = makeHref("/open/document/d1?beside=x#top", defaultRecipe("pdf"));
    expect(on).toBe("/open/document/d1?beside=x&make=pdf.report#top");
    expect(makeHref(on, null)).toBe("/open/document/d1?beside=x#top");
  });
});
