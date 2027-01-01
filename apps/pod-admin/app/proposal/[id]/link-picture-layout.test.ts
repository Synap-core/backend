/**
 * The link picture's layout (`link-picture-layout.ts`): pure coordinates.
 */
import { describe, expect, it } from "vitest";
import {
  LINK_PICTURE_GEOMETRY,
  LINK_PICTURE_MAX_LINKS,
  layoutLinkPicture,
  showsLinkPicture,
} from "./link-picture-layout";

const link = (s: string, t: string, extra = {}) => ({
  sourceId: s,
  sourceName: `S ${s}`,
  targetId: t,
  targetName: `T ${t}`,
  doubtful: false,
  ...extra,
});

describe("showsLinkPicture", () => {
  it("draws 1 to the limit and nothing else", () => {
    expect(showsLinkPicture(0)).toBe(false);
    expect(showsLinkPicture(1)).toBe(true);
    expect(showsLinkPicture(LINK_PICTURE_MAX_LINKS)).toBe(true);
    expect(showsLinkPicture(LINK_PICTURE_MAX_LINKS + 1)).toBe(false);
  });
});

describe("layoutLinkPicture", () => {
  it("places each node once, in first-seen order, one edge per link", () => {
    const l = layoutLinkPicture([
      link("a", "x"),
      link("a", "y"),
      link("b", "x"),
    ]);
    expect(l.items.map((n) => n.key)).toEqual(["a", "b"]);
    expect(l.targets.map((n) => n.key)).toEqual(["x", "y"]);
    expect(l.edges).toHaveLength(3);
    expect(l.items[0]!.x).toBe(LINK_PICTURE_GEOMETRY.labelGutter);
    expect(l.targets[0]!.x).toBe(
      LINK_PICTURE_GEOMETRY.width - LINK_PICTURE_GEOMETRY.labelGutter
    );
  });

  it("does not count a left-out link, and keeps its edge faded", () => {
    const l = layoutLinkPicture([
      link("a", "x"),
      link("b", "y", { leftOut: true }),
    ]);
    expect(l.keptItems).toBe(1);
    expect(l.keptTargets).toBe(1);
    expect(l.edges.map((e) => e.leftOut)).toEqual([false, true]);
  });
});
