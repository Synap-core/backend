import { describe, expect, it } from "vitest";
import {
  BESIDE_WIDTH_DEFAULT,
  BESIDE_WIDTH_KEY,
  BESIDE_WIDTH_MIN,
  BESIDE_WIDTH_WIDE,
  besideWidthSlot,
  clampWidth,
  maxWidth,
  readWidth,
  toggledWidth,
  widthFromDrag,
  widthFromKey,
  writeWidth,
} from "./beside-width-model";

const SLOT = besideWidthSlot("session");

function memory(initial?: string) {
  const m = new Map<string, string>();
  if (initial !== undefined) m.set(BESIDE_WIDTH_KEY, initial);
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    m,
  };
}

describe("the beside panel's width model", () => {
  it("caps at 60% of the window, and never below the minimum", () => {
    expect(maxWidth(1500)).toBe(900);
    // Rules out a max under MIN on a narrow window (60% of 400 is 240).
    expect(maxWidth(400)).toBe(BESIDE_WIDTH_MIN);
    expect(clampWidth(5000, 1500)).toBe(900);
    expect(clampWidth(10, 1500)).toBe(BESIDE_WIDTH_MIN);
    expect(clampWidth(500, 400)).toBe(BESIDE_WIDTH_MIN);
    expect(clampWidth(Number.NaN, 1500)).toBe(BESIDE_WIDTH_DEFAULT);
  });

  it("widens when dragged left and narrows when dragged right", () => {
    // Rules out the inverted direction (handle is on the LEFT edge).
    expect(widthFromDrag(370, 1000, 900, 1500)).toBe(470);
    expect(widthFromDrag(370, 1000, 1050, 1500)).toBe(320);
    expect(widthFromDrag(370, 1000, 0, 1500)).toBe(900);
  });

  it("steps by key, 64 px with Shift, and jumps with Home and End", () => {
    expect(widthFromKey(370, "ArrowLeft", 1500)).toBe(386);
    expect(widthFromKey(370, "ArrowRight", 1500)).toBe(354);
    expect(widthFromKey(370, "ArrowLeft", 1500, true)).toBe(434);
    expect(widthFromKey(900, "ArrowLeft", 1500)).toBe(900);
    expect(widthFromKey(370, "Home", 1500)).toBe(BESIDE_WIDTH_MIN);
    expect(widthFromKey(370, "End", 1500)).toBe(900);
    // Rules out swallowing keys the handle does not own.
    expect(widthFromKey(370, "Tab", 1500)).toBeNull();
  });

  it("round-trips a stored width and reads anything bad as the default", () => {
    const s = memory();
    expect(readWidth(s, SLOT)).toBe(BESIDE_WIDTH_DEFAULT);
    writeWidth(s, SLOT, 512.4);
    expect(s.m.get(BESIDE_WIDTH_KEY)).toBe("512");
    expect(readWidth(s, SLOT)).toBe(512);
    // Rules out a corrupted value leaking through as NaN, a negative or a tiny width.
    for (const bad of ["abc", "NaN", "-300", "12", "", "370px", "1e3"]) {
      expect(readWidth(memory(bad), SLOT)).toBe(BESIDE_WIDTH_DEFAULT);
    }
    expect(readWidth(null, SLOT)).toBe(BESIDE_WIDTH_DEFAULT);
  });

  it("survives a store that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(readWidth(broken, SLOT)).toBe(BESIDE_WIDTH_DEFAULT);
    expect(() => writeWidth(broken, SLOT, 400)).not.toThrow();
  });

  it("a document's history opens as a rail and remembers its own width", () => {
    const time = besideWidthSlot("time");
    // Rules out a room dragged wide opening the history wide.
    const s = memory("800");
    expect(readWidth(s, time)).toBe(BESIDE_WIDTH_MIN);
    writeWidth(s, time, 520);
    expect(readWidth(s, time)).toBe(520);
    expect(readWidth(s, SLOT)).toBe(800);
  });

  it("Widen opens the rail wide, within the window, and closes it again", () => {
    expect(toggledWidth(BESIDE_WIDTH_MIN, 1500)).toBe(BESIDE_WIDTH_WIDE);
    expect(toggledWidth(BESIDE_WIDTH_WIDE, 1500)).toBe(BESIDE_WIDTH_MIN);
    expect(toggledWidth(700, 1500)).toBe(BESIDE_WIDTH_MIN);
    expect(toggledWidth(BESIDE_WIDTH_MIN, 700)).toBe(420);
  });
});
