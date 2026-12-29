import { describe, expect, it } from "vitest";
import {
  KIND_TILE_CAP,
  POD_WIDE,
  memberListInput,
  shownKinds,
} from "./member-entities-model";

describe("a member's type tiles", () => {
  const many = Array.from({ length: KIND_TILE_CAP + 3 }, (_, i) => ({
    slug: `k${i}`,
    count: 100 - i,
  }));

  it("are capped, never folding away the chosen one", () => {
    expect(shownKinds(many, false, "")).toHaveLength(KIND_TILE_CAP);
    expect(shownKinds(many, false, "k12").at(-1)?.slug).toBe("k12");
    expect(shownKinds(many, true, "")).toHaveLength(many.length);
  });

  it("keep the chosen type at zero where it holds nothing", () => {
    expect(shownKinds(many, false, "gone").at(-1)).toEqual({
      slug: "gone",
      count: 0,
    });
  });
});

describe("what a member's list asks", () => {
  const base = { search: "", kind: "", space: null, offset: 0 };

  it("narrows nothing with no filter", () => {
    const input = memberListInput(base);
    expect(input.workspaceId).toBeUndefined();
    expect(input.profileSlug).toBeUndefined();
    expect(input.filters).toBeUndefined();
  });

  it("asks for no space as null, a space by its id, the name by title", () => {
    expect(
      memberListInput({ ...base, space: POD_WIDE }).workspaceId
    ).toBeNull();
    const input = memberListInput({
      ...base,
      space: "s1",
      kind: "task",
      search: " demo ",
    });
    expect(input.workspaceId).toBe("s1");
    expect(input.profileSlug).toBe("task");
    expect(input.filters).toEqual([
      { field: "title", operator: "contains", value: "demo" },
    ]);
  });
});
