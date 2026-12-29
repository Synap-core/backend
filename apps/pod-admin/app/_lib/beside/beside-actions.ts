/**
 * What the beside host DOES, apart from React and from `window`, so it can
 * be checked without a browser (`beside-actions.test.ts`): open an object
 * beside the page (write the address, remember what opened it, ask the
 * panel to take focus), close it (clear the address, give focus back), and
 * the switch's on/off read at the moment of the open.
 *
 * The host (`beside-host.tsx`) passes the browser's own `BesideWindow`.
 */

import {
  BESIDE_PARAM,
  besideTarget,
  opensBeside,
  withBeside,
} from "./beside-model";
import { focusReturnTarget } from "./beside-keys";

/** Something focus can go back to (an element). */
export interface FocusTarget {
  isConnected?: boolean;
  focus: (options?: { preventScroll?: boolean }) => void;
}

/** The browser, as the host needs it; tests pass a fake. */
export interface BesideWindow {
  /** The page's current address. */
  href: () => string;
  /** Replace the address in place (no new history entry, no server fetch). */
  replace: (href: string) => void;
  /** What has focus now, or null when nothing in particular does. */
  activeElement: () => FocusTarget | null;
  /**
   * A panel fits the window (640 px): beside the page from 1024 px, over it
   * below (`beside-panel.tsx`); a phone gets the page.
   */
  wide: () => boolean;
  /** The page itself, made focusable: asked only when the opener is gone. */
  pageFallback: () => FocusTarget | null;
  /** Run after the panel has left the page. */
  later: (run: () => void) => void;
}

export interface BesideActions {
  /** `asked`: the person asked for it beside (`PAGE_FIRST_KINDS`). */
  open: (kind: string, id: string, asked?: boolean) => boolean;
  close: () => void;
  consumeFocus: () => boolean;
}

export function createBesideActions(
  win: BesideWindow,
  isOn: () => boolean
): BesideActions {
  let opener: FocusTarget | null = null;
  let focusPending = false;

  const isOpen = () =>
    new URL(win.href(), "http://console.invalid").searchParams.has(
      BESIDE_PARAM
    );

  return {
    open(kind, id, asked = false) {
      const target = besideTarget(kind, id);
      if (!opensBeside(target, isOn(), win.wide(), asked)) return false;
      // The FIRST opener is kept while the panel stays open: an open from
      // inside the panel replaces its object, and closing still returns to
      // where the person started.
      if (!isOpen()) opener = win.activeElement();
      focusPending = true;
      win.replace(withBeside(win.href(), target));
      return true;
    },
    close() {
      focusPending = false;
      win.replace(withBeside(win.href(), null));
      const back = focusReturnTarget(opener, win.pageFallback);
      opener = null;
      win.later(() => back?.focus({ preventScroll: true }));
    },
    consumeFocus() {
      const pending = focusPending;
      focusPending = false;
      return pending;
    },
  };
}
