import { describe, expect, it } from "vitest";
import {
  OBJECT_KINDS,
  OBJECT_NOUNS,
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "./index";

describe("the sub-project noun", () => {
  it("has a row and shadows no registry kind", () => {
    expect(OBJECT_NOUNS.sub_project).toBe("Sub-project");
    expect(OBJECT_KINDS.sub_project).toBeUndefined();
  });
  it("resolves in English and French, singular and plural", () => {
    expect(resolveObjectNoun("sub_project", "en")).toBe("Sub-project");
    expect(resolveObjectNounPlural("sub_project", "en")).toBe("Sub-projects");
    expect(resolveObjectNoun("sub_project", "fr")).toBe("Sous-projet");
    expect(resolveObjectNounPlural("sub_project", "fr")).toBe("Sous-projets");
  });
});
