/**
 * The hotkey door (`frame-hotkeys.ts`): the ONE chord a frame hands to its
 * host, the message's validation, and the frame half run against a fake
 * window.
 */
import { describe, expect, it } from "vitest";
import {
  buildCellModuleFrameSrcdoc,
  CELL_FRAME_HOTKEY_SCRIPT,
  FRAME_HOTKEY_TYPE,
  FRAME_HOTKEYS,
  isCommandBarChord,
  parseFrameHotkey,
  wrapHtmlForFrame,
} from "./index.js";

describe("the hotkey message", () => {
  it("is exactly the command bar's chord", () => {
    expect(
      parseFrameHotkey({ type: FRAME_HOTKEY_TYPE, key: "k", mod: true })
    ).toEqual({ type: "synap:hotkey", key: "k", mod: true });
    expect(FRAME_HOTKEYS).toEqual([{ key: "k", mod: true }]);
  });

  it("drops every other key or shape: it is not a key relay", () => {
    for (const data of [
      { type: FRAME_HOTKEY_TYPE, key: "K", mod: true },
      { type: FRAME_HOTKEY_TYPE, key: "p", mod: true },
      { type: FRAME_HOTKEY_TYPE, key: "k", mod: false },
      { type: FRAME_HOTKEY_TYPE, key: "k", mod: "true" },
      { type: FRAME_HOTKEY_TYPE, key: "k" },
      { type: FRAME_HOTKEY_TYPE, key: "Enter", mod: true },
      { type: "synap:navigate", key: "k", mod: true },
      [FRAME_HOTKEY_TYPE, "k"],
      "synap:hotkey",
      null,
      undefined,
    ]) {
      expect(parseFrameHotkey(data), JSON.stringify(data)).toBeNull();
    }
  });

  it("keeps only its own fields", () => {
    expect(
      parseFrameHotkey({
        type: FRAME_HOTKEY_TYPE,
        key: "k",
        mod: true,
        text: "what the reader typed",
      })
    ).toEqual({ type: "synap:hotkey", key: "k", mod: true });
  });
});

describe("the chord", () => {
  it.each([
    [{ key: "k", metaKey: true, ctrlKey: false }, true],
    [{ key: "K", metaKey: true, ctrlKey: false }, true],
    [{ key: "k", metaKey: false, ctrlKey: true }, true],
    [{ key: "k", metaKey: false, ctrlKey: false }, false],
    [{ key: "j", metaKey: true, ctrlKey: false }, false],
  ])("%o → %s", (event, chord) => {
    expect(isCommandBarChord(event)).toBe(chord);
  });
});

type KeyListener = (event: Record<string, unknown>) => void;

/** Runs the frame half against a fake frame window whose parent records posts. */
function runFrame() {
  const posted: Array<{ message: unknown; target: string }> = [];
  const listeners: Array<{ type: string; fn: KeyListener; capture: unknown }> =
    [];
  const parent = {
    postMessage: (message: unknown, target: string) =>
      posted.push({ message, target }),
  };
  const win: Record<string, unknown> = {
    parent,
    addEventListener: (type: string, fn: KeyListener, capture: unknown) =>
      listeners.push({ type, fn, capture }),
  };
  new Function("window", CELL_FRAME_HOTKEY_SCRIPT)(win);
  const press = (init: Record<string, unknown>) => {
    const state = { prevented: false, stopped: false };
    const event = {
      metaKey: false,
      ctrlKey: false,
      repeat: false,
      ...init,
      preventDefault: () => (state.prevented = true),
      stopPropagation: () => (state.stopped = true),
    };
    for (const l of listeners) if (l.type === "keydown") l.fn(event);
    return state;
  };
  return { win, posted, listeners, press };
}

describe("the frame half", () => {
  it("listens on keydown in the capture phase, before the frame's own handlers", () => {
    const { listeners } = runFrame();
    expect(listeners).toHaveLength(1);
    expect(listeners[0]).toMatchObject({ type: "keydown", capture: true });
  });

  it("on ⌘K / Ctrl+K tells the host and keeps the chord from the frame", () => {
    const { posted, press } = runFrame();
    expect(press({ key: "k", metaKey: true })).toEqual({
      prevented: true,
      stopped: true,
    });
    press({ key: "K", ctrlKey: true });
    expect(posted).toEqual([
      { message: { type: "synap:hotkey", key: "k", mod: true }, target: "*" },
      { message: { type: "synap:hotkey", key: "k", mod: true }, target: "*" },
    ]);
    // What it posts is what the host accepts.
    for (const p of posted) expect(parseFrameHotkey(p.message)).not.toBeNull();
  });

  it("leaves every other key to the frame, and sends no repeat", () => {
    const { posted, press } = runFrame();
    expect(press({ key: "k" })).toEqual({ prevented: false, stopped: false });
    expect(press({ key: "p", metaKey: true })).toEqual({
      prevented: false,
      stopped: false,
    });
    expect(press({ key: "k", metaKey: true, repeat: true }).prevented).toBe(
      true
    );
    expect(posted).toEqual([]);
  });

  it("installs once, and not in a top-level window", () => {
    const { win, listeners } = runFrame();
    new Function("window", CELL_FRAME_HOTKEY_SCRIPT)(win);
    expect(listeners).toHaveLength(1);
    const top: Record<string, unknown> = { addEventListener: () => {} };
    top.parent = top;
    new Function("window", CELL_FRAME_HOTKEY_SCRIPT)(top);
    expect(top.__synapHotkeys).toBeUndefined();
  });

  it("never contains a closing script tag", () => {
    expect(CELL_FRAME_HOTKEY_SCRIPT).not.toMatch(/<\/script/i);
  });
});

describe("a host asks for it (off by default, like the link door)", () => {
  const MODULE = {
    code: "export default function C() { return null; }",
    language: "module" as const,
    theme: "dark" as const,
    hostModules: { tokensCss: "" },
  };

  it("a page frame carries the script only when asked", () => {
    expect(wrapHtmlForFrame("<p>x</p>")).not.toContain("__synapHotkeys");
    expect(wrapHtmlForFrame("<p>x</p>", { hotkeys: true })).toContain(
      CELL_FRAME_HOTKEY_SCRIPT
    );
  });

  it("a module frame carries the script only when asked, before the SDKs", () => {
    expect(buildCellModuleFrameSrcdoc(MODULE)).not.toContain("__synapHotkeys");
    const doc = buildCellModuleFrameSrcdoc({ ...MODULE, hotkeys: true });
    expect(doc).toContain(CELL_FRAME_HOTKEY_SCRIPT);
    expect(doc.indexOf(CELL_FRAME_HOTKEY_SCRIPT)).toBeLessThan(
      doc.indexOf("window.SynapWidget = api")
    );
  });
});
