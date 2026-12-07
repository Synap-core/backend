import { describe, it, expect } from "vitest";
import { VIEW_TYPE_KEYS } from "../renderables/types.js";
import { VIEW_BY_KEY } from "../renderables/views.js";
import {
  getViewCategory,
  getContentCategoryForViewType,
  type ViewCategory,
} from "./types.js";
import { validateContentCategoryForViewType } from "./schemas.js";

/**
 * A view's category has ONE derivation (`getViewCategory`), read from the
 * catalog. These pins fail if a second table comes back or the catalog and
 * the derivation drift apart.
 */
describe("getViewCategory: one derivation from the catalog", () => {
  const STORED: ViewCategory[] = ["structured", "canvas", "composite"];

  it.each(VIEW_TYPE_KEYS)(
    "%s has a catalog entry and a stored category",
    (key) => {
      expect(VIEW_BY_KEY[key]).toBeDefined();
      expect(STORED).toContain(getViewCategory(key));
    }
  );

  it("follows the catalog category for every key (canvas, special, structured)", () => {
    for (const key of VIEW_TYPE_KEYS) {
      const catalog = VIEW_BY_KEY[key]!.category;
      const expected: ViewCategory =
        catalog === "canvas"
          ? "canvas"
          : catalog === "special"
            ? "composite"
            : "structured";
      expect(getViewCategory(key), key).toBe(expected);
    }
  });

  it("pins the types that disagreed before (pipeline, sheet, matrix, map)", () => {
    expect(getViewCategory("pipeline")).toBe("composite");
    expect(getViewCategory("bento")).toBe("composite");
    expect(getViewCategory("whiteboard")).toBe("canvas");
    expect(getViewCategory("mindmap")).toBe("canvas");
    for (const k of ["sheet", "matrix", "map", "zoom_map", "masonry"]) {
      expect(getViewCategory(k)).toBe("structured");
    }
  });

  it("an unknown type is structured", () => {
    expect(getViewCategory("not-a-view-type")).toBe("structured");
  });

  it("the other readers call the same function", () => {
    for (const key of VIEW_TYPE_KEYS) {
      expect(getContentCategoryForViewType(key)).toBe(getViewCategory(key));
    }
    expect(
      validateContentCategoryForViewType("whiteboard", {
        category: "canvas",
      } as never)
    ).toBe(true);
  });
});
