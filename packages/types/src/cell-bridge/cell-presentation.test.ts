import { describe, expect, it } from "vitest";
import {
  CELL_PRESENTATIONS,
  CELL_PRESENTATION_CONFIG_KEY,
  cellPresentation,
  parseCellPresentation,
} from "./cell-presentation.js";

describe("parseCellPresentation", () => {
  it("reads a known presentation", () => {
    for (const p of CELL_PRESENTATIONS)
      expect(parseCellPresentation(p)).toEqual({ ok: true, value: p });
  });
  it("refuses anything else", () => {
    for (const v of ["card", "", 1, null, undefined, ["control"]])
      expect(parseCellPresentation(v).ok).toBe(false);
  });
});

describe("cellPresentation: the installed cell's own declaration", () => {
  const def = (config: unknown) => ({ defaultConfig: config });

  it("reads control from the cell's config", () => {
    expect(CELL_PRESENTATION_CONFIG_KEY).toBe("presentation");
    expect(cellPresentation(def({ presentation: "control" }))).toBe("control");
  });
  it("reads page: the cell IS the object's page (channel wave, 16 Dec 2026)", () => {
    expect(CELL_PRESENTATIONS).toEqual(["content", "control", "page"]);
    expect(cellPresentation(def({ presentation: "page" }))).toBe("page");
    // Only the exact word: a host never drops its object page on a guess.
    for (const v of ["Page", "page ", "full", ["page"]])
      expect(cellPresentation(def({ presentation: v }))).toBe("content");
  });
  it("is content when undeclared, unreadable or unknown: never a guess", () => {
    for (const d of [
      def({}),
      def({ presentation: "card" }),
      def({ presentation: ["control"] }),
      def(null),
      def("control"),
      { presentation: "control" },
      null,
      undefined,
      "control",
    ])
      expect(cellPresentation(d)).toBe("content");
  });
});
