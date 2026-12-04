import { describe, expect, it } from "vitest";
import {
  besideKeyAction,
  focusReturnTarget,
  isTextEntry,
  type BesideKeyPress,
} from "./beside-keys";

function press(over: Partial<BesideKeyPress>): BesideKeyPress {
  return {
    key: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    isComposing: false,
    inTextEntry: false,
    macLike: true,
    ...over,
  };
}

describe("the panel's keys", () => {
  it("Escape closes the panel", () => {
    expect(besideKeyAction(press({ key: "Escape" }))).toBe("close");
    // Also while typing in the panel: Escape is never text.
    expect(besideKeyAction(press({ key: "Escape", inTextEntry: true }))).toBe(
      "close"
    );
  });

  it("one press closes one layer: an Escape a menu or a confirm already answered is not the panel's", () => {
    expect(
      besideKeyAction(press({ key: "Escape", defaultPrevented: true }))
    ).toBeNull();
    expect(
      besideKeyAction(press({ key: "Escape", isComposing: true }))
    ).toBeNull();
    expect(
      besideKeyAction(press({ key: "Escape", shiftKey: true }))
    ).toBeNull();
  });

  it("Mod+Enter opens the object as a page: ⌘ on macOS, Ctrl elsewhere", () => {
    expect(besideKeyAction(press({ key: "Enter", metaKey: true }))).toBe(
      "open-page"
    );
    expect(
      besideKeyAction(press({ key: "Enter", ctrlKey: true, macLike: false }))
    ).toBe("open-page");
    expect(besideKeyAction(press({ key: "Enter", ctrlKey: true }))).toBeNull();
    expect(besideKeyAction(press({ key: "Enter" }))).toBeNull();
  });

  it("a text field keeps its own Mod+Enter (a composer sends)", () => {
    expect(
      besideKeyAction(press({ key: "Enter", metaKey: true, inTextEntry: true }))
    ).toBeNull();
  });

  it("any other key is not the panel's", () => {
    expect(besideKeyAction(press({ key: "k", metaKey: true }))).toBeNull();
    expect(besideKeyAction(press({ key: "ArrowLeft" }))).toBeNull();
  });
});

describe("what takes typed text", () => {
  it("inputs that take text, text areas and editors do; buttons and boxes do not", () => {
    expect(isTextEntry({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isTextEntry({ tagName: "input" })).toBe(true);
    expect(isTextEntry({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTextEntry({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isTextEntry({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isTextEntry({ tagName: "BUTTON" })).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });
});

describe("where focus returns on close", () => {
  it("to what opened the panel while it is on the page, else to the page", () => {
    type El = { isConnected: boolean; name?: string };
    const opener: El = { isConnected: true, name: "opener" };
    const page: El = { isConnected: true, name: "main" };
    expect(focusReturnTarget(opener, page)).toBe(opener);
    expect(focusReturnTarget({ isConnected: false }, page)).toBe(page);
    expect(focusReturnTarget(null, page)).toBe(page);
    expect(focusReturnTarget(null, null)).toBeNull();
  });
});
