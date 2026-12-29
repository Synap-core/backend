import { describe, it, expect } from "vitest";
import {
  REVERSIBILITY_DOOR_CLASS,
  REVERSIBLE_CLASS_PATTERN,
  REVERSIBLE_EVENT_KEYS,
  isReversibleWrite,
  matchesActionPattern,
} from "./index.js";

/**
 * Replacing a board's whole content (`view/updateContent`) removes the pieces
 * a person kept and records nothing to restore them, so it is classed with
 * changing and removing shapes: a proposal by default, not an easily-reversible
 * write the `@reversible` pod default applies at once. An agent's new shapes
 * (`whiteboard/place`) stay direct. The line whose revert fails this file:
 * `"view/updateContent": "disruptive"` in REVERSIBILITY_DOOR_CLASS.
 */
describe("replacing a board's content is a proposal by default", () => {
  it("is not an easily-reversible write, like changing shapes", () => {
    expect(REVERSIBILITY_DOOR_CLASS["view/updateContent"]).toBe("disruptive");
    expect(REVERSIBILITY_DOOR_CLASS["whiteboard/update_shapes"]).toBe(
      "disruptive"
    );
    expect(isReversibleWrite("view.updateContent")).toBe(false);
    expect(REVERSIBLE_EVENT_KEYS).not.toContain("view.updateContent");
    expect(
      matchesActionPattern("view.updateContent", [REVERSIBLE_CLASS_PATTERN])
    ).toBe(false);
  });

  it("CONTROL: an agent's new shapes and a new view stay reversible", () => {
    expect(isReversibleWrite("whiteboard.place")).toBe(true);
    expect(isReversibleWrite("view.create")).toBe(true);
  });

  it("a rule naming the write still matches it", () => {
    expect(
      matchesActionPattern("view.updateContent", ["view.updateContent"])
    ).toBe(true);
  });
});
