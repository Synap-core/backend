import { describe, expect, it } from "vitest";
import {
  FRAME_UNSAVED_STATES,
  FRAME_UNSAVED_TYPE,
  parseFrameUnsaved,
} from "./frame-unsaved.js";

describe("parseFrameUnsaved", () => {
  it("reads the three states, and nothing else", () => {
    for (const state of FRAME_UNSAVED_STATES)
      expect(parseFrameUnsaved({ type: FRAME_UNSAVED_TYPE, state })).toBe(
        state
      );
    for (const other of [
      null,
      "synap:unsaved",
      [FRAME_UNSAVED_TYPE, "saved"],
      { type: FRAME_UNSAVED_TYPE },
      { type: FRAME_UNSAVED_TYPE, state: "lost" },
      { type: "synap:ready", state: "saved" },
    ])
      expect(parseFrameUnsaved(other)).toBeNull();
  });
});
