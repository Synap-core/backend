import { describe, expect, it } from "vitest";
import { goalHomeAct } from "./goal-home-model";

describe("goalHomeAct: what ⋯ offers about a goal's Home", () => {
  it("gives one only to a goal known to have none, and nothing while unread", () => {
    expect(goalHomeAct("unbound")).toBe("give");
    for (const unread of ["failed", "loading"] as const)
      expect(goalHomeAct(unread)).toBeNull();
  });
  it("changes the one it has, also one nobody can see here", () => {
    for (const set of ["cell", "surface", "undrawable", "hidden"] as const)
      expect(goalHomeAct(set)).toBe("change");
  });
});
