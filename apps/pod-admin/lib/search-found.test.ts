import { describe, expect, it } from "vitest";
import {
  FOUND_CATEGORIES,
  foundSecondary,
  isFoundCategory,
} from "./search-found";

describe("isFoundCategory", () => {
  it("is true for every found kind and false for the admin categories", () => {
    for (const kind of FOUND_CATEGORIES)
      expect(isFoundCategory(kind)).toBe(true);
    for (const kind of ["workspace", "person", "api-key", "entity", "audit"]) {
      expect(isFoundCategory(kind)).toBe(false);
    }
  });
});

describe("foundSecondary", () => {
  it("names an entity's kind through the vocabulary, then its preview", () => {
    expect(
      foundSecondary({ kind: "entity", why: "Q4 plan", profileSlug: "note" })
    ).toBe("Note · Q4 plan");
    expect(
      foundSecondary({ kind: "entity", why: null, profileSlug: "task" })
    ).toBe("Task");
    expect(foundSecondary({ kind: "entity", why: null })).toBeUndefined();
  });

  it("shows a skill's or rule's description and nothing else's synthesised line", () => {
    expect(foundSecondary({ kind: "rule", why: "Never push to main" })).toBe(
      "Never push to main"
    );
    expect(foundSecondary({ kind: "skill", why: null })).toBeUndefined();
    for (const kind of ["session", "document", "automation", "goal", "view"]) {
      expect(
        foundSecondary({ kind, why: "markdown document" })
      ).toBeUndefined();
    }
  });
});
