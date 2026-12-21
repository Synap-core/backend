/**
 * `leanListRow`'s summary walk, pure: a long text inside an array, and a row
 * whose texts are all short coming back as the same object.
 */
import { describe, it, expect } from "vitest";
import { leanListRow, LIST_SUMMARY_TEXT_MAX } from "./list-lean.js";

const LONG = "x".repeat(LIST_SUMMARY_TEXT_MAX + 1);

describe("leanListRow — summary", () => {
  it("an array item holding a long text becomes null, the array keeps its order", () => {
    const row = { data: { parts: ["short", LONG, "end"] } };
    const out = leanListRow(row, { texts: true });
    expect(out.data).toEqual({ parts: ["short", null, "end"] });
    expect(out.listOmitted).toEqual({ texts: ["data.parts[1]"] });
    // The stored row is never changed.
    expect(row.data.parts[1]).toBe(LONG);
  });

  it("a text at the bound stays; a row with no long text is returned as it was", () => {
    const row = {
      data: { title: "x".repeat(LIST_SUMMARY_TEXT_MAX) },
      review: { changes: [{ field: "title", after: "Short" }] },
    };
    expect(leanListRow(row, { texts: true })).toBe(row);
  });

  it("without texts, a long text stays", () => {
    const row = { data: { content: LONG } };
    expect(leanListRow(row)).toBe(row);
  });
});
