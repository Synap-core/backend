import { describe, expect, it } from "vitest";
import {
  KIND_TILE_CAP,
  POD_WIDE,
  memberKinds,
  memberListInput,
  shownKinds,
} from "./member-entities-model";

describe("a member's types", () => {
  const profiles = [{ slug: "task" }, { slug: "note" }, { slug: "person" }];

  it("are the kinds with records, offered to a person, fullest first", () => {
    const kinds = memberKinds(profiles, [
      { kind: "note", count: 2 },
      // Plumbing: `creatableOnly` left it out of the profiles.
      { kind: "anchor", count: 90 },
      { kind: "task", count: 7 },
      { kind: "person", count: 0 },
    ]);
    expect(kinds.map((k) => k.slug)).toEqual(["task", "note"]);
  });

  it("caps the tiles, never folding away the chosen one", () => {
    const many = Array.from({ length: KIND_TILE_CAP + 3 }, (_, i) => ({
      slug: `k${i}`,
      weight: 100 - i,
    }));
    expect(shownKinds(many, false, "")).toHaveLength(KIND_TILE_CAP);
    expect(shownKinds(many, false, "k12").at(-1)?.slug).toBe("k12");
    expect(shownKinds(many, true, "")).toHaveLength(many.length);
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
