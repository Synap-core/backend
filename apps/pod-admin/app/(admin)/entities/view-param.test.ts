import { describe, expect, it } from "vitest";
import { entitiesViewFrom } from "./view-param";

const p = (q: string) => new URLSearchParams(q);

describe("which view of the Entities page a link opens", () => {
  it("the whole graph by default", () => {
    expect(entitiesViewFrom(null)).toBe("map");
    expect(entitiesViewFrom(p(""))).toBe("map");
  });

  it("the list for a link made for it: a kind, a space or an entity to focus", () => {
    expect(entitiesViewFrom(p("kind=note"))).toBe("list");
    expect(entitiesViewFrom(p("space=abc12345"))).toBe("list");
    expect(entitiesViewFrom(p("focus=abc"))).toBe("list");
  });

  it("the list when the pod's bundle does not draw the graph", () => {
    expect(entitiesViewFrom(p(""), "list")).toBe("list");
    expect(entitiesViewFrom(p("view=map"), "list")).toBe("map");
  });

  it("?view= wins, anything else is ignored", () => {
    expect(entitiesViewFrom(p("view=list"))).toBe("list");
    expect(entitiesViewFrom(p("view=map&kind=note"))).toBe("map");
    expect(entitiesViewFrom(p("view=graph"))).toBe("map");
  });
});
