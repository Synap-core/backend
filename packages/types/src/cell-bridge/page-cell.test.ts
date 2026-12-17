/**
 * What a host tells a PAGE cell (frame contract 37, `page-cell.ts`): where it
 * placed it and how much of the top row its window controls take, only for
 * a cell that declared `presentation: page`.
 */
import { describe, expect, it } from "vitest";
import {
  CELL_FRAME_HOST_INSET_MAX_PX,
  CELL_FRAME_PLACEMENTS,
  pageCellInitFields,
  parseCellFrameHostInset,
  parseCellFramePlacement,
} from "./index.js";

describe("pageCellInitFields: only a page cell is told", () => {
  const input = { placement: "side", hostInset: { start: 0, end: 72 } };

  it("a page cell gets its placement and the host's inset", () => {
    expect(pageCellInitFields("page", input)).toEqual({
      placement: "side",
      hostInset: { start: 0, end: 72 },
    });
  });

  it("a content or control cell gets nothing: it sits inside the host's own page", () => {
    expect(pageCellInitFields("content", input)).toEqual({});
    expect(pageCellInitFields("control", input)).toEqual({});
  });

  it("an invalid field is left out, never guessed", () => {
    expect(
      pageCellInitFields("page", {
        placement: "float",
        hostInset: { start: 1 },
      })
    ).toEqual({});
    expect(pageCellInitFields("page", { placement: "page" })).toEqual({
      placement: "page",
    });
  });
});

describe("the parts, checked", () => {
  it("a placement is side or page", () => {
    expect(CELL_FRAME_PLACEMENTS).toEqual(["side", "page"]);
    expect(parseCellFramePlacement("page")).toBe("page");
    for (const v of ["Side", "full", "", null, 1])
      expect(parseCellFramePlacement(v)).toBeNull();
  });

  it("an inset is two whole, non-negative pixel counts, held under the cap", () => {
    expect(parseCellFrameHostInset({ start: 12.4, end: 80.6 })).toEqual({
      start: 12,
      end: 81,
    });
    expect(parseCellFrameHostInset({ start: 0, end: 10_000 })).toEqual({
      start: 0,
      end: CELL_FRAME_HOST_INSET_MAX_PX,
    });
    for (const v of [
      null,
      [],
      { start: -1, end: 0 },
      { start: 0 },
      { start: "8", end: 8 },
      { start: Number.NaN, end: 0 },
      { start: 0, end: Number.POSITIVE_INFINITY },
    ])
      expect(parseCellFrameHostInset(v)).toBeNull();
  });
});
