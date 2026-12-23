import { describe, expect, it } from "vitest";
import { goalHomeAct, goalTabs } from "./goal-tabs-model";

const at = (
  home: Parameters<typeof goalTabs>[0]["home"],
  over: Partial<Parameters<typeof goalTabs>[0]> = {}
) => goalTabs({ home, closed: false, asked: null, ...over });

describe("goalHomeAct — what ⋯ offers", () => {
  it("gives a Home only to a goal known to have none", () => {
    expect(goalHomeAct("unbound")).toBe("give");
    expect(goalHomeAct("surface")).toBe("change");
    expect(goalHomeAct("cell")).toBe("change");
    for (const unknown of [
      "failed",
      "loading",
      "undrawable",
      "hidden",
    ] as const) {
      expect(goalHomeAct(unknown)).toBeNull();
    }
  });
});

describe("goalTabs — a goal opens on its Home, with Progress one tab away", () => {
  it("no Home: Progress and no tabs, whatever the address asks", () => {
    for (const asked of [null, "home", "progress"]) {
      expect(at("unbound", { asked })).toEqual({
        tabs: false,
        shown: "progress",
      });
    }
  });

  it("a Home: opens on it; the address names the other tab", () => {
    for (const home of ["cell", "surface", "undrawable", "hidden"] as const) {
      expect(at(home)).toEqual({ tabs: true, shown: "home" });
      expect(at(home, { asked: "progress" }).shown).toBe("progress");
      expect(at(home, { asked: "map" }).shown).toBe("home");
    }
  });

  it("a closed goal opens on Progress; its Home is the other tab", () => {
    expect(at("surface", { closed: true })).toEqual({
      tabs: true,
      shown: "progress",
    });
    expect(at("surface", { closed: true, asked: "home" }).shown).toBe("home");
  });

  it("a failed read is not 'no Home': the tabs stay", () => {
    expect(at("failed")).toEqual({ tabs: true, shown: "home" });
    expect(at("failed", { asked: "progress" }).shown).toBe("progress");
  });

  it("while the Home is read, only a page that needs the answer waits", () => {
    expect(at("loading")).toEqual({ tabs: false, shown: "wait" });
    expect(at("loading", { asked: "progress" }).shown).toBe("progress");
    expect(at("loading", { closed: true }).shown).toBe("progress");
  });
});
