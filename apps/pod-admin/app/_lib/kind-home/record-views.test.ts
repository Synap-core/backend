import { describe, expect, it } from "vitest";
import {
  choiceFieldsOf,
  groupedBy,
  pickKindView,
  recordViewFromParam,
  recordViewsFor,
} from "./record-views";

const AREA = { slug: "area", label: "Area" };
const SEVERITY = { slug: "severity", label: "Severity" };

describe("recordViewsFor", () => {
  it("boards a kind with a lifecycle as a pipeline of that kind", () => {
    const v = recordViewsFor({
      slug: "deal",
      hasLifecycle: true,
      choiceFields: [AREA],
    });
    expect(v.options).toEqual(["table", "board", "grid"]);
    expect(v.specs.board).toEqual({
      key: "board",
      type: "pipeline",
      config: { profileSlug: "deal" },
    });
    expect(v.groupBy).toEqual([]);
  });
  it("boards a kind without one as a kanban on its first choice field", () => {
    const v = recordViewsFor({
      slug: "note",
      hasLifecycle: false,
      choiceFields: [AREA, SEVERITY],
    });
    expect(v.specs.board).toEqual({
      key: "board",
      type: "kanban",
      config: { profileSlug: "note", groupByField: "properties.area" },
    });
    expect(v.groupBy).toEqual([AREA, SEVERITY]);
  });
  it("has no Board when the kind has neither", () => {
    const v = recordViewsFor({
      slug: "note",
      hasLifecycle: false,
      choiceFields: [],
    });
    expect(v.options).toEqual(["table", "grid"]);
    expect(v.specs.board).toBeUndefined();
  });
  it("draws Table as a table and Grid as a gallery, always", () => {
    const v = recordViewsFor({
      slug: "note",
      hasLifecycle: false,
      choiceFields: [],
    });
    expect(v.specs.table?.type).toBe("table");
    expect(v.specs.grid?.type).toBe("gallery");
  });
});

describe("choiceFieldsOf", () => {
  const f = (slug: string, type: string, isLifecycle = false) => ({
    slug,
    label: slug,
    type,
    isLifecycle,
  });
  it("keeps only single-choice fields, never the lifecycle", () => {
    expect(
      choiceFieldsOf([
        f("a", "Enum"),
        f("b", "String"),
        f("c", "Select"),
        f("status", "Enum", true),
      ]).map((x) => x.slug)
    ).toEqual(["a", "c"]);
  });
});

describe("pickKindView", () => {
  const views = [
    { id: "other-kind", type: "gallery", config: { profileSlug: "deal" } },
    { id: "wrong-type", type: "kanban", config: { profileSlug: "note" } },
    { id: "mine", type: "gallery", config: { profileSlug: "note" } },
    { id: "bare", type: "gallery", config: null },
  ];
  it("picks the kind's view of the type and ignores other kinds'", () => {
    expect(pickKindView(views, "note", "gallery")?.id).toBe("mine");
    expect(pickKindView(views, "deal", "gallery")?.id).toBe("other-kind");
  });
  it("answers null when the kind has none of that type", () => {
    expect(pickKindView(views, "note", "table")).toBeNull();
  });
});

describe("params", () => {
  it("reads ?view= and defaults to the table", () => {
    expect(recordViewFromParam("grid")).toBe("grid");
    expect(recordViewFromParam("board")).toBe("board");
    expect(recordViewFromParam("x")).toBe("table");
    expect(recordViewFromParam(null)).toBe("table");
  });
  it("reads what a saved kanban groups by", () => {
    expect(
      groupedBy({ id: "1", config: { groupByField: "properties.area" } })
    ).toBe("area");
    expect(groupedBy({ id: "1", config: {} })).toBeNull();
  });
});
