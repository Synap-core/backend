/**
 * `alternativesAsOptions`: one option per list line, its "(recommended)" mark
 * dropped, each line read in one pass.
 */
import { describe, expect, it } from "vitest";
import { alternativesAsOptions } from "../decision-ask-reactor.js";

describe("alternativesAsOptions", () => {
  it("a long run of spaces inside a line is read in one pass", () => {
    const start = performance.now();
    alternativesAsOptions("- a" + " ".repeat(40_000) + "x");
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("drops the trailing mark, whatever its case and spacing", () => {
    expect(
      alternativesAsOptions(
        [
          "- Keep (recommended)",
          "- Drop(Recommended)   ",
          "1. Move  (RECOMMENDED)\t",
          "- Split (recommended) later",
          "- Wait — see (recommended)",
          "- (recommended)",
        ].join("\n")
      )
    ).toEqual([
      { label: "Keep" },
      { label: "Drop" },
      { label: "Move" },
      { label: "Split (recommended) later" },
      { label: "Wait", description: "see" },
    ]);
  });
});
