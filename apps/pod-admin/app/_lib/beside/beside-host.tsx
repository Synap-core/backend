"use client";

/**
 * The beside host (decision f742f9cc, slice one c3e3e60b): one per page
 * frame (the console's `AdminShell`, the `/open` page's `OpenSurface`). It
 * holds what the panel needs beyond the address: the person's off switch,
 * and the element that opened the panel, so closing gives focus back to it.
 *
 * WHICH object is beside lives in the address (`?beside=<kind>:<uuid>`,
 * `beside-model.ts`), written with `history.replaceState` (Next keeps
 * `useSearchParams` in step with it, and no server page is fetched again):
 * a copied link reopens the same page with the same object beside it, and
 * a reload keeps it. One slot: a second open replaces the first.
 *
 * Outside a host (`useBeside()` → null) nothing opens beside: a page's
 * "open this" changes the page, as before.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { LG_UP } from "../../../lib/use-media-query";
import {
  BESIDE_PARAM,
  besideTarget,
  opensBeside,
  readBesideOn,
  withBeside,
  writeBesideOn,
  type BesideTarget,
} from "./beside-model";
import { focusReturnTarget } from "./beside-keys";

export interface BesideDoor {
  /** Whether this person lets objects open beside (the off switch). */
  on: boolean;
  setOn: (next: boolean) => boolean;
  /**
   * Open `kind`/`id` beside the page. False when it does not open beside
   * (switched off, a window under 1024 px, a kind that opens as a page): the
   * caller then opens the page.
   */
  open: (kind: string, id: string) => boolean;
  /** Close the panel; focus goes back to what opened it. */
  close: () => void;
  /**
   * True once after the person opened an object beside: the panel then
   * moves focus to it. An address alone (a reload, a copied link) never
   * moves focus.
   */
  consumeFocus: () => boolean;
}

const BesideContext = createContext<BesideDoor | null>(null);

/** The host's door, or null outside one (then nothing opens beside). */
export function useBeside(): BesideDoor | null {
  return useContext(BesideContext);
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function wideWindow(): boolean {
  try {
    return window.matchMedia(LG_UP).matches;
  } catch {
    return false;
  }
}

function besideIsOpen(): boolean {
  return new URL(window.location.href).searchParams.has(BESIDE_PARAM);
}

function replaceAddress(next: string): void {
  window.history.replaceState(window.history.state, "", next);
}

/** The page's own focus target when what opened the panel is gone. */
function pageFallback(): HTMLElement | null {
  const main = document.querySelector<HTMLElement>("main") ?? document.body;
  if (main && main !== document.body && !main.hasAttribute("tabindex")) {
    main.setAttribute("tabindex", "-1");
  }
  return main;
}

export function BesideHost({
  email,
  children,
}: {
  /** The signed-in person: the off switch is remembered per person. */
  email: string | undefined;
  children: ReactNode;
}) {
  // On for the server and the first client paint alike (no hydration
  // mismatch); the remembered choice is read once mounted.
  const [on, setOnState] = useState(true);
  useEffect(() => {
    setOnState(readBesideOn(storage(), email));
  }, [email]);

  const invoker = useRef<HTMLElement | null>(null);
  const focusPending = useRef(false);

  const setOn = useCallback(
    (next: boolean) => {
      setOnState(next);
      return writeBesideOn(storage(), email, next);
    },
    [email]
  );

  const show = useCallback((target: BesideTarget) => {
    // The FIRST opener is kept while the panel stays open: an open from
    // inside the panel replaces its object, and closing still returns to
    // where the person started.
    if (!besideIsOpen()) {
      const active = document.activeElement;
      invoker.current =
        active instanceof HTMLElement && active !== document.body
          ? active
          : null;
    }
    focusPending.current = true;
    replaceAddress(withBeside(window.location.href, target));
  }, []);

  const consumeFocus = useCallback(() => {
    const pending = focusPending.current;
    focusPending.current = false;
    return pending;
  }, []);

  const open = useCallback(
    (kind: string, id: string) => {
      const target = besideTarget(kind, id);
      if (!opensBeside(target, on, wideWindow())) return false;
      show(target);
      return true;
    },
    [on, show]
  );

  const close = useCallback(() => {
    focusPending.current = false;
    replaceAddress(withBeside(window.location.href, null));
    const back = focusReturnTarget(invoker.current, pageFallback());
    invoker.current = null;
    // After the panel leaves the page, so focus is not lost with it.
    requestAnimationFrame(() => back?.focus({ preventScroll: true }));
  }, []);

  const door = useMemo<BesideDoor>(
    () => ({ on, setOn, open, close, consumeFocus }),
    [on, setOn, open, close, consumeFocus]
  );

  return (
    <BesideContext.Provider value={door}>{children}</BesideContext.Provider>
  );
}
