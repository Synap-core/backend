/**
 * The HOTKEY DOOR: the one shortcut a frame hands to its host. A keydown
 * inside a sandboxed frame never reaches the host's window, so while the
 * reader works in a document, a cell or the space map, the host's ⌘K
 * (Ctrl+K off macOS) did nothing (founder, 7 Dec 2026: "the command bar can
 * be opened anywhere"). The frame now says so:
 *
 *   frame → host   `synap:hotkey`  { key: "k", mod: true }
 *
 * and the host opens its command bar (pod admin: `useFrameHotkeyDoor`; a
 * module host built on `createCellFrameHost`: `on.hotkey`).
 *
 * Only this ONE chord is forwarded (`FRAME_HOTKEYS`). It is not a key relay:
 * no other key, no text, nothing the reader types ever leaves the frame.
 *
 * The frame half (`CELL_FRAME_HOTKEY_SCRIPT`) is the HOST's own script,
 * written into the srcdoc only when the host asks for it (`hotkeys` on
 * `wrapHtmlForFrame` / `buildCellModuleFrameSrcdoc`), the way the link door
 * is: a host that does not listen keeps its frames as they were. Cell code
 * never sends the message and no bundle can need it, so it does not move
 * `CELL_BRIDGE_CONTRACT_VERSION` (that version is what a bundle REQUIRES of
 * a pod; an older pod's frames simply do not forward the chord).
 */

export const FRAME_HOTKEY_TYPE = "synap:hotkey" as const;

/** A chord a frame may hand to its host. */
export interface FrameHotkey {
  /** The key, lower case. */
  key: "k";
  /** ⌘ on macOS, Ctrl elsewhere. */
  mod: true;
}

/** Frame → host. */
export type FrameHotkeyMessage = {
  type: typeof FRAME_HOTKEY_TYPE;
} & FrameHotkey;

/** The command bar's chord: the only one a frame forwards. */
export const FRAME_HOTKEY_COMMAND_BAR: FrameHotkey = { key: "k", mod: true };

/** Every chord a frame forwards (one). */
export const FRAME_HOTKEYS: readonly FrameHotkey[] = [FRAME_HOTKEY_COMMAND_BAR];

/** The slice of a `KeyboardEvent` the chord is read from. */
export interface HotkeyEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
}

/**
 * Whether a keydown is the command bar's chord: ⌘K or Ctrl+K, either case
 * of K (Shift or Caps Lock). The host's own window listener and the frame
 * script read the same rule.
 */
export function isCommandBarChord(event: HotkeyEventLike): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    typeof event.key === "string" &&
    event.key.toLowerCase() === FRAME_HOTKEY_COMMAND_BAR.key
  );
}

/**
 * A hotkey message, validated, or null: exactly a chord of `FRAME_HOTKEYS`,
 * nothing else. A frame is stored code the host does not trust; any other key
 * or shape is dropped, whatever it claims.
 */
export function parseFrameHotkey(data: unknown): FrameHotkeyMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  if (msg.type !== FRAME_HOTKEY_TYPE) return null;
  const chord = FRAME_HOTKEYS.find(
    (h) => msg.key === h.key && msg.mod === h.mod
  );
  return chord ? { type: FRAME_HOTKEY_TYPE, ...chord } : null;
}

/**
 * The frame half, as a script string a host injects when it handles the
 * door. On the command bar's chord (capture phase, before the frame's own
 * handlers) it tells the host and stops the frame's own default and
 * handlers: the chord belongs to the host. A held key's repeats are not sent.
 *
 * Plain ES5 in a string; it never contains a closing script tag (a test pins
 * that). It reads its globals through `window` so a test can run it against
 * a fake one.
 */
export const CELL_FRAME_HOTKEY_SCRIPT = `(function () {
  "use strict";
  if (window.__synapHotkeys) return;
  var parentWindow = window.parent;
  if (!parentWindow || parentWindow === window) return;
  window.__synapHotkeys = true;
  window.addEventListener("keydown", function (event) {
    if (!(event.metaKey || event.ctrlKey)) return;
    if (typeof event.key !== "string" || event.key.toLowerCase() !== ${JSON.stringify(FRAME_HOTKEY_COMMAND_BAR.key)}) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    try {
      parentWindow.postMessage({ type: ${JSON.stringify(FRAME_HOTKEY_TYPE)}, key: ${JSON.stringify(FRAME_HOTKEY_COMMAND_BAR.key)}, mod: true }, "*");
    } catch (err) {
      /* the host is gone */
    }
  }, true);
})();`;
