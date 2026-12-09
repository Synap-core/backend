/**
 * The space map's layer list is a MIRROR: pod admin reads it from here, and
 * the `space-map` cell (app-bases
 * `packages/web/src/renderer-bundle/cells/space-map/types.ts`) holds a copy
 * until it imports it. This pins the list, so a layer added, removed or
 * reordered here turns red until the cell's copy is changed with it
 * (rules out "a host asks for a focus the cell does not draw", and "the
 * scene's plane order moves on one side only").
 */
import { describe, expect, it } from "vitest";
import {
  parseSpaceMapFocus,
  SPACE_MAP_FOCUSES,
  SPACE_MAP_LAYERS,
} from "./index.js";

describe("the space map's layers", () => {
  it("are the four layers the cell draws, in its plane order: change the cell's copy with them", () => {
    expect(SPACE_MAP_LAYERS).toEqual([
      "surfaces",
      "data",
      "machinery",
      "outside",
    ]);
    expect(SPACE_MAP_FOCUSES).toEqual([
      "all",
      "surfaces",
      "data",
      "machinery",
      "outside",
    ]);
  });

  it("a focus is one of them, anything else is none", () => {
    expect(parseSpaceMapFocus("machinery")).toBe("machinery");
    expect(parseSpaceMapFocus(["outside", "data"])).toBe("outside");
    expect(parseSpaceMapFocus("all")).toBe("all");
    expect(parseSpaceMapFocus("Machinery")).toBeNull();
    expect(parseSpaceMapFocus("toString")).toBeNull();
    expect(parseSpaceMapFocus(undefined)).toBeNull();
  });
});
