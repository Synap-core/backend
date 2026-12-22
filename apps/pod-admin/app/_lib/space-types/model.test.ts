/**
 * The types fold's one rule (`model.ts`). The page that draws it is
 * `kinds-page.dom.test.tsx`.
 */
import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { SPACE_TYPES_CATALOGS } from "./copy";
import { foldTypes, typeRelevances } from "./model";

const items = ["deal", "note", "recipe", "told-nothing", "elsewhere"];
const relevances = typeRelevances([
  { id: "deal", relevance: "own" },
  { id: "note", relevance: "used" },
  { id: "recipe", relevance: "other" },
  { id: "told-nothing" },
]);
const fold = (over: Partial<Parameters<typeof foldTypes<string>>[1]> = {}) =>
  foldTypes(items, {
    relevances,
    searching: false,
    idOf: (id) => id,
    ...over,
  });

describe("foldTypes", () => {
  it("shows own, used and cannot-tell; folds other and what lives elsewhere", () => {
    expect(fold()).toEqual({
      shown: ["deal", "note", "told-nothing"],
      folded: ["recipe", "elsewhere"],
    });
  });

  it("shows the selected type even when it is other, and folds it nowhere", () => {
    const { shown, folded } = fold({ selectedId: "recipe" });
    expect(shown).toContain("recipe");
    expect(folded).toEqual(["elsewhere"]);
  });

  it("folds nothing while searching: a search covers every type", () => {
    expect(fold({ searching: true })).toEqual({ shown: items, folded: [] });
  });

  it("folds nothing with no space, or an answer not known", () => {
    expect(fold({ relevances: null })).toEqual({ shown: items, folded: [] });
  });

  it("folds nothing when no row carries the label", () => {
    const unlabelled = typeRelevances([{ id: "deal" }, { id: "note" }]);
    expect(fold({ relevances: unlabelled })).toEqual({
      shown: items,
      folded: [],
    });
  });

  it("folds nothing when the space uses none of them, a selection included", () => {
    const none = typeRelevances(
      items.map((id) => ({ id, relevance: "other" as const }))
    );
    expect(fold({ relevances: none, selectedId: "deal" })).toEqual({
      shown: items,
      folded: [],
    });
  });
});

describe("the words", () => {
  it("are whole in both languages", () => {
    expect(catalogProblems(SPACE_TYPES_CATALOGS)).toEqual([]);
  });
});
