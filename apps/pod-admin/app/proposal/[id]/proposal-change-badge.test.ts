/**
 * The header badge: what approving does to the object, as one glyph, toned by
 * the pod's ONE destructive predicate (founder, 29 Nov 2026, decision
 * 7d6a2dcf). The tone rows are the inputs where a hand list and the floor
 * would DISAGREE: `retire` archives (glyph) but the floor does not name it
 * (quiet); `merge_branch` is a compound the floor reads by its token.
 */
import { describe, expect, it } from "vitest";
import { changeBadge } from "./proposal-review-model";

describe("changeBadge", () => {
  it.each([
    ["create", "add"],
    ["entity.create", "add"],
    ["update", "edit"],
    ["rename", "edit"],
    ["delete", "remove"],
    ["detach", "remove"],
    ["archive", "archive"],
    ["retire", "archive"],
    ["merge", "merge"],
    ["move", "move"],
    ["run", "run"],
  ])("%s draws the %s glyph", (action, shape) => {
    expect(changeBadge(action).shape).toBe(shape);
  });

  it("warns exactly where the destructive floor does", () => {
    expect(changeBadge("archive").tone).toBe("warning");
    expect(changeBadge("delete").tone).toBe("warning");
    expect(changeBadge("merge_branch").tone).toBe("warning");
    // Soft and reversible: archived glyph, quiet tone.
    expect(changeBadge("retire").tone).toBe("textSecondary");
    expect(changeBadge("create").tone).toBe("textSecondary");
  });
});
