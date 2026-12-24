import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { CellBridgeTarget } from "@synap-core/types/cell-bridge";
import { handleFrameHotkey } from "./frame-hotkey-door";

const frame: CellBridgeTarget = { postMessage: () => {} };
const CHORD = { type: "synap:hotkey", key: "k", mod: true };

describe("the hotkey door: ⌘K inside a frame opens the console's bar", () => {
  it("opens the bar on the chord from this frame", () => {
    const open = vi.fn();
    expect(
      handleFrameHotkey(
        { source: frame, origin: "null", data: CHORD },
        frame,
        open
      )
    ).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("hears no other window, no real origin, and no other key", () => {
    const open = vi.fn();
    const other: CellBridgeTarget = { postMessage: () => {} };
    handleFrameHotkey(
      { source: other, origin: "null", data: CHORD },
      frame,
      open
    );
    handleFrameHotkey(
      { source: frame, origin: "https://evil.example", data: CHORD },
      frame,
      open
    );
    handleFrameHotkey(
      { source: frame, origin: "null", data: { ...CHORD, key: "p" } },
      frame,
      open
    );
    handleFrameHotkey(
      { source: frame, origin: "null", data: CHORD },
      null,
      open
    );
    expect(open).not.toHaveBeenCalled();
  });

  it("both of pod admin's frames ask for the chord and run the door", () => {
    for (const file of ["html-frame.tsx", "module-frame.tsx"]) {
      const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(text, file).toMatch(/\bhotkeys,/);
      expect(text, file).toMatch(/useFrameHotkeyDoor\(frameRef,/);
    }
  });
});
