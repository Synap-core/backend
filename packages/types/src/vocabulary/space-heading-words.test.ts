/**
 * Space heading words: one word per heading id, French for each, never the
 * raw token.
 */
import { describe, expect, it } from "vitest";
import {
  SPACE_HEADINGS,
  isSpaceHeading,
  resolveSpaceHeadingLabel,
} from "./index.js";

describe("space heading words", () => {
  it("names each heading in English", () => {
    expect(
      SPACE_HEADINGS.map((h) => resolveSpaceHeadingLabel(h, "en"))
    ).toEqual([
      "Get clients",
      "Make",
      "Deliver",
      "Run",
      "Learn",
      "For you",
      "Crafts",
    ]);
  });

  it("names each heading in French, none equal to its id", () => {
    expect(
      SPACE_HEADINGS.map((h) => resolveSpaceHeadingLabel(h, "fr"))
    ).toEqual([
      "Trouver des clients",
      "Fabriquer",
      "Livrer",
      "Piloter",
      "Apprendre",
      "Pour vous",
      "Savoir-faire",
    ]);
  });

  it("humanizes an unknown id, never leaks it raw", () => {
    expect(resolveSpaceHeadingLabel("side-quests", "en")).toBe("Side quests");
    expect(isSpaceHeading("side-quests")).toBe(false);
    expect(isSpaceHeading("for-you")).toBe(true);
  });
});
