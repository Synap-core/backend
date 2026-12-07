/**
 * A filling frame's height (`fill-height.ts`). Founder, 7 Dec 2026: an
 * approved HTML page on its own page was cut short at the frame's minimum,
 * empty page under it: the frame had been measured once, under a request
 * drawn above it that then read again and folded to one line. The frame is
 * measured again whenever the box or a box around it changes size, and its
 * height never depends on how far its page is scrolled.
 */
import { describe, expect, it } from "vitest";
import {
  FILL_MIN_HEIGHT,
  fillAncestors,
  fillHeightOf,
  scrolledAround,
  type FillNode,
} from "./fill-height";

/** A chain of boxes, outermost first, each scrolled by the given amount. */
function chain(...scrolls: number[]): FillNode[] {
  const nodes: FillNode[] = [];
  let parent: FillNode | null = null;
  for (const scrollTop of scrolls) {
    const node: FillNode = { parentElement: parent, scrollTop };
    nodes.push(node);
    parent = node;
  }
  return nodes;
}

describe("fillHeightOf: the window under where the frame sits", () => {
  it("takes the window's height left under its top, less the gap", () => {
    expect(
      fillHeightOf({ top: 200, scrolled: 0, viewport: 1067, gap: 12 })
    ).toBe(855);
  });

  it("the same height however far its page is scrolled", () => {
    const at = (scrolled: number) =>
      fillHeightOf({ top: 200 - scrolled, scrolled, viewport: 1067, gap: 12 });
    expect(at(0)).toBe(855);
    expect(at(150)).toBe(855);
    expect(at(600)).toBe(855);
  });

  it("follows what sits above it: grown, it shrinks; folded again, it fills again", () => {
    const under = (top: number) =>
      fillHeightOf({ top, scrolled: 0, viewport: 1067, gap: 12 });
    // Under a tall request still drawn as waiting: the minimum…
    expect(under(1100)).toBe(FILL_MIN_HEIGHT);
    // …and once that request folds to its one line, the window again.
    expect(under(140)).toBe(915);
  });

  it("never shorter than the minimum", () => {
    expect(
      fillHeightOf({ top: 2000, scrolled: 0, viewport: 800, gap: 96 })
    ).toBe(FILL_MIN_HEIGHT);
  });
});

describe("what the frame watches and how far it is scrolled", () => {
  it("watches the box and every box around it, nearest first", () => {
    const nodes = chain(0, 0, 0, 0);
    const box = nodes[nodes.length - 1]!;
    expect(fillAncestors(box)).toEqual([...nodes].reverse());
  });

  it("sums the scroll of every box around it (the reader's body, the window), never its own", () => {
    const nodes = chain(30, 0, 250, 7);
    const box = nodes[nodes.length - 1]!;
    expect(scrolledAround(box)).toBe(280);
  });
});
