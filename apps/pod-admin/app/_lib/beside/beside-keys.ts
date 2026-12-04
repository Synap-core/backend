/**
 * What a key pressed inside the beside panel does: one pure decision, like
 * the browser's escape ladder (`keyboard-and-focus.md` §3). The panel answers
 * only keys pressed while focus is inside it (its own `onKeyDown`, the
 * "focused control owns its keys" form), never a window listener.
 *
 * - Escape closes the panel; focus goes back to what opened it (the host
 *   keeps it). An overlay opened from the panel (a menu, a confirm) answers
 *   its own Escape first and marks the press handled (`defaultPrevented`):
 *   the panel then stands down, so one press closes one layer.
 * - Escape while focus is in a text field does NOT close the panel: an
 *   inline edit or a composer may take Escape as "cancel my edit" without
 *   marking the press handled, and closing would throw the edit away. The
 *   person leaves the field (Tab) and presses Escape again, or uses Close.
 * - Mod+Enter opens the object as a page (⌘ on macOS, Ctrl elsewhere),
 *   except while the person types: a text field keeps its own Mod+Enter.
 *
 * Escape pressed inside a sandboxed frame never reaches the console (the
 * frame is another document): a known limit of slice one, decision c3e3e60b
 * keeps the frame contract as it is. The Close button and Escape anywhere
 * else in the panel still close it.
 */

export type BesideKeyAction = "close" | "open-page" | null;

export interface BesideKeyPress {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** Already answered by a layer above the panel. */
  defaultPrevented: boolean;
  /** An input method is composing (Escape cancels the composition). */
  isComposing: boolean;
  /** Focus is in a text field, a text area or an editable element. */
  inTextEntry: boolean;
  /** The platform's Mod is ⌘ (macOS), else Ctrl. */
  macLike: boolean;
}

export function besideKeyAction(press: BesideKeyPress): BesideKeyAction {
  if (press.defaultPrevented || press.isComposing) return null;
  if (press.key === "Escape") {
    const plain =
      !press.metaKey && !press.ctrlKey && !press.altKey && !press.shiftKey;
    if (!plain || press.inTextEntry) return null;
    return "close";
  }
  if (press.key === "Enter") {
    const mod = press.macLike
      ? press.metaKey && !press.ctrlKey
      : press.ctrlKey && !press.metaKey;
    if (!mod || press.altKey || press.shiftKey) return null;
    return press.inTextEntry ? null : "open-page";
  }
  return null;
}

/** Whether `target` takes typed text (an input, a text area, an editor). */
export function isTextEntry(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    type?: string;
  };
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  const type = (el.type ?? "text").toLowerCase();
  return !NON_TEXT_INPUTS.has(type);
}

const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "radio",
  "submit",
  "reset",
  "range",
  "color",
  "file",
  "image",
]);

/**
 * Where focus goes when the panel closes: what opened it (a button, a row,
 * or the frame a page asked from), if it is still on the page; otherwise the
 * page itself (`fallback`, the `<main>`), asked for only then.
 */
export function focusReturnTarget<T extends { isConnected?: boolean }>(
  invoker: T | null | undefined,
  fallback: () => T | null | undefined
): T | null {
  if (invoker && invoker.isConnected !== false) return invoker;
  return fallback() ?? null;
}
