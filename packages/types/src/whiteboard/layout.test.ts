/**
 * The layout code, on plain boxes written out by hand: the layout check is the
 * judge of whole boards (`api/src/services/whiteboards/board-layout.test.ts`),
 * this is the second witness. Each test names the line whose revert fails it.
 * `placementAnchor`, `freeSpot` and `tidyLayout` are also driven by synap-app's
 * own tests (`packages/web/src/whiteboard`).
 */
import { describe, expect, it, vi } from "vitest";
import {
  LINK_COLUMN_GAP,
  fillSection,
  layoutPieces,
  overlaps,
  type PiecesToLayOut,
} from "./layout.js";

const card = { w: 240, h: 160 };
const cards = (n: number) => Array.from({ length: n }, () => card);
const corners = (pieces: PiecesToLayOut) =>
  layoutPieces(pieces).at.map((p) => [p.x, p.y]);

describe("layoutPieces", () => {
  it("three cards: two columns, in order, wider than tall", () => {
    // Revert: `Number(box.w >= box.h)` in `bestGrid` (one column wins).
    expect(layoutPieces({ sizes: cards(3), gap: 32 })).toEqual({
      w: 512,
      h: 352,
      at: [
        { x: 0, y: 0 },
        { x: 272, y: 0 },
        { x: 0, y: 192 },
      ],
    });
  });

  it("a sequence is one row, whatever order its pieces came in", () => {
    // Revert: `layersOf` in `layoutPieces` (to `[group]`).
    const at = corners({
      sizes: cards(3),
      gap: 96,
      links: [
        [2, 0],
        [0, 1],
      ],
    });
    expect(at).toEqual([
      [336, 0],
      [672, 0],
      [0, 0],
    ]);
  });

  it("a sequence too wide to read wraps, its arrow clear of the cards between", () => {
    // Revert: `wrapGap(...)` in `linkedLayers` (to `gap`).
    const at = corners({
      sizes: cards(7),
      gap: 96,
      links: [0, 1, 2, 3, 4, 5].map((i) => [i, i + 1] as const),
    });
    expect(at.slice(0, 4).map(([, y]) => y)).toEqual([0, 0, 0, 0]);
    expect(at[4]).toEqual([0, 160 + 214]);
  });

  it("one piece that points at three has them in a column, centred on it", () => {
    // Revert: `const y = (h - column.h) / 2` in `linkedLayers`.
    const x = 240 + LINK_COLUMN_GAP;
    expect(
      corners({
        sizes: cards(4),
        gap: 96,
        links: [
          [0, 1],
          [0, 2],
          [0, 3],
        ],
      })
    ).toEqual([
      [0, 256],
      [x, 0],
      [x, 256],
      [x, 512],
    ]);
  });

  it("a loop of arrows still has a place for every piece", () => {
    // Revert: `if (reaches(to, from)) continue` in `forwardLinks` (it hangs).
    expect(
      corners({
        sizes: cards(3),
        gap: 96,
        links: [
          [0, 1],
          [1, 2],
          [2, 0],
        ],
      })
    ).toEqual([
      [0, 0],
      [336, 0],
      [672, 0],
    ]);
  });

  it("the main piece is first, the others beside it", () => {
    // Revert: the `order.splice` lines in `layoutPieces`.
    const at = corners({
      sizes: [card, card, { w: 360, h: 240 }],
      gap: 32,
      main: 2,
    });
    expect(at).toEqual([
      [392, 0],
      [664, 0],
      [0, 0],
    ]);
  });

  it("the columns asked for are the columns given", () => {
    // Revert: `columns !== undefined` in `layoutPieces`.
    expect(corners({ sizes: cards(4), gap: 32, columns: 3 })).toEqual([
      [0, 0],
      [272, 0],
      [544, 0],
      [0, 192],
    ]);
  });

  it("nothing covers anything, whatever the mix", () => {
    // Revert: `h += lay.h` in `layoutPieces`.
    const sizes = Array.from({ length: 24 }, (_, i) => ({
      w: 200 + ((i * 97) % 400),
      h: 120 + ((i * 53) % 300),
    }));
    const links = [
      [3, 9],
      [9, 4],
      [12, 13],
      [12, 14],
      [1, 20],
    ] as const;
    const { at, w, h } = layoutPieces({
      sizes,
      links,
      gap: 96,
      main: 7,
      sections: new Set([0, 1, 20]),
    });
    const boxes = sizes.map((s, i) => ({ ...s, ...at[i]! }));
    boxes.forEach((a, i) => {
      expect(a.x + a.w).toBeLessThanOrEqual(w);
      expect(a.y + a.h).toBeLessThanOrEqual(h);
      boxes
        .slice(i + 1)
        .forEach((b) => expect(overlaps(a, b), `${i}`).toBe(false));
    });
  });
});

describe("fillSection: a section the board holds receives pieces", () => {
  const section = { x: 0, y: 0, w: 320, h: 200 };
  const holds = { w: 264, h: 184 };
  const below = { x: 0, y: 240, w: 100, h: 100 };
  const right = { x: 340, y: 0, w: 100, h: 100 };
  const fill = (neighbours: (typeof section)[]) =>
    fillSection({
      section,
      holds,
      pieces: { sizes: [card], gap: 32 },
      neighbours,
    });

  it("grows down, under what it holds", () => {
    expect(fill([])).toEqual({
      at: [{ x: 24, y: 216 }],
      size: { w: 320, h: 400 },
      covers: [],
    });
  });

  it("goes beside what it holds when growing down would cover a neighbour", () => {
    // Revert: the loop over `ways` in `fillSection`.
    expect(fill([below])).toEqual({
      at: [{ x: 296, y: 24 }],
      size: { w: 560, h: 208 },
      covers: [],
    });
  });

  it("says which neighbour it covers when no way clears them", () => {
    // Revert: `covers: neighbours.flatMap(...)` (to `[]`).
    expect(fill([right, below])).toMatchObject({
      size: { w: 320, h: 400 },
      covers: [1],
    });
  });

  it("600 pieces and no way clear: a bounded number of tries, no walk of links", () => {
    // Revert: `slice(0, BOARD_MAX_COLUMNS)` in `fillSection` (1,200 tries), or
    // the early return of `inLinkOrder` (600 steps a try).
    let reads = 0;
    const counted = {
      ...below,
      get y() {
        reads++;
        return 201;
      },
    };
    const steps = vi.spyOn(Set.prototype, "delete");
    const { covers } = fillSection({
      section,
      holds,
      pieces: {
        sizes: Array.from({ length: 600 }, () => card),
        gap: 32,
      },
      neighbours: [counted, { ...right, x: 321 }],
    });
    const walked = steps.mock.calls.length;
    steps.mockRestore();
    expect(covers.length).toBeGreaterThan(0);
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThan(200);
    expect(walked).toBe(0);
  });
});
