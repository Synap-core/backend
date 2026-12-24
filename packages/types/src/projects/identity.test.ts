import { describe, it, expect } from "vitest";
import { readVisualIdentity } from "./identity.js";

describe("readVisualIdentity", () => {
  it("keeps a valid slot and icon", () => {
    expect(readVisualIdentity({ colorSlot: 4, icon: "🚀" })).toEqual({
      colorSlot: 4,
      icon: "🚀",
    });
    expect(readVisualIdentity({ icon: "glyph:rocket" })).toEqual({
      icon: "glyph:rocket",
    });
  });

  it("drops each malformed value on its own, never the valid one beside it", () => {
    expect(readVisualIdentity({ colorSlot: 13, icon: "glyph:rocket" })).toEqual(
      { icon: "glyph:rocket" }
    );
    expect(readVisualIdentity({ colorSlot: 2, icon: "rocket" })).toEqual({
      colorSlot: 2,
    });
    expect(readVisualIdentity({ colorSlot: "2", extra: true })).toEqual({});
  });

  it("reads anything that is not an object as nothing chosen", () => {
    for (const value of [null, undefined, "blue", 3, [1, 2]]) {
      expect(readVisualIdentity(value)).toEqual({});
    }
  });
});
