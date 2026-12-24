"use client";

/**
 * The host half of the HOTKEY DOOR (`@synap-core/types/cell-bridge`
 * `frame-hotkeys.ts`) for pod admin's two frames, a stored page
 * (`html-frame`) and a module cell (`module-frame`): the reader pressed ⌘K /
 * Ctrl+K inside the frame, so the console opens its command bar
 * (`_lib/command-bar`), as the same chord does anywhere else on the page.
 *
 * It answers with or without the data bridge (a preview reads nothing but
 * still has the bar), like the link door; and only this frame's own window
 * at the sandbox's opaque origin is heard.
 */

import { useEffect, type RefObject } from "react";
import {
  parseFrameHotkey,
  type CellBridgeTarget,
} from "@synap-core/types/cell-bridge";
import { useCommandBar } from "../../command-bar/command-bar";

/**
 * One window message → the bar opened, or false when it is not the chord
 * from THIS frame's window. Pure of React: tests pass a fake frame.
 */
export function handleFrameHotkey(
  event: { source: unknown; origin: string; data: unknown },
  frameWindow: CellBridgeTarget | null,
  open: () => void
): boolean {
  if (!frameWindow || event.source !== frameWindow) return false;
  if (event.origin !== "null") return false;
  if (!parseFrameHotkey(event.data)) return false;
  open();
  return true;
}

/**
 * Whether this host asks its frames for the chord (`hotkeys` on the srcdoc
 * builders): only where there is a bar to open.
 */
export function useFrameHotkeys(): boolean {
  return useCommandBar() !== null;
}

/** Opens the command bar on this frame's chord while `live`. */
export function useFrameHotkeyDoor(
  frameRef: RefObject<HTMLIFrameElement | null>,
  live: boolean,
  run: number
): void {
  const open = useCommandBar()?.open;
  useEffect(() => {
    if (!live || !open) return;
    const onMessage = (event: MessageEvent) => {
      const frame = (frameRef.current?.contentWindow ??
        null) as CellBridgeTarget | null;
      handleFrameHotkey(event, frame, open);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frameRef, live, run, open]);
}
