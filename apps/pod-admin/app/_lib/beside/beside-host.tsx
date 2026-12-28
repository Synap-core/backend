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
 *
 * What it does on open and close is `createBesideActions` (pure, tested
 * without a browser); this file only hands it the browser.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { SM_UP } from "../../../lib/use-media-query";
import { readBesideOn, writeBesideOn } from "./beside-model";
import { createBesideActions, type BesideWindow } from "./beside-actions";
import { useRecordLastPage, useRoomLinksOpenBeside } from "./room-host-hooks";

export interface BesideDoor {
  /** Whether this person lets objects open beside (the off switch). */
  on: boolean;
  setOn: (next: boolean) => boolean;
  /**
   * Whether this page may offer turning the switch OFF: only where the
   * person also has a way to turn it back on (the console's side nav).
   */
  canSwitchOff: boolean;
  /**
   * Open `kind`/`id` beside the page. False when it does not open beside
   * (switched off, a window under 640 px, a kind that opens as a page): the
   * caller then opens the page. A document or a view opens beside only when
   * the person `asked` for that (`PAGE_FIRST_KINDS`).
   */
  open: (kind: string, id: string, asked?: boolean) => boolean;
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

/**
 * UI drawn ABOVE every page frame (the command bar, mounted once in the
 * root `Providers`) is outside the page's host, so `useBeside()` there is
 * null and a room it opened went to its page (founder, 19 Dec 2026). The
 * host reports its door up while it is mounted (`BesideReport`), and that
 * UI is drawn inside `BesideDoorProvider` with it.
 */
const BesideReportContext = createContext<Dispatch<
  SetStateAction<BesideDoor | null>
> | null>(null);

/** Where a host mounted below reports its door (null when none is). */
export const BesideReport = BesideReportContext.Provider;

/** Hands a reported door to UI drawn outside the host. */
export const BesideDoorProvider = BesideContext.Provider;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The browser's own window, for `createBesideActions`. */
export const BROWSER: BesideWindow = {
  href: () => window.location.href,
  // `null`, never the entry's own state: Next's state carries `__NA`, and
  // Next takes a `replaceState` with `__NA` as its OWN call and skips the
  // sync, so `useSearchParams` never saw `?beside=` and History (or any
  // door) opened nothing until a reload (dogfood, 18 Dec 2026). Next copies
  // its internal state onto the entry itself (`copyNextJsInternalHistoryState`),
  // as `useVersionAddress` relies on.
  replace: (href) => window.history.replaceState(null, "", href),
  activeElement: () => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active !== document.body
      ? active
      : null;
  },
  wide: () => {
    try {
      return window.matchMedia(SM_UP).matches;
    } catch {
      return false;
    }
  },
  // Asked only when what opened the panel is gone: the page's `<main>`,
  // made focusable for this one move.
  pageFallback: () => {
    const main = document.querySelector<HTMLElement>("main");
    if (!main) return null;
    if (!main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
    return main;
  },
  later: (run) => {
    requestAnimationFrame(run);
  },
};

export function BesideHost({
  email,
  canSwitchOff,
  initialOn = true,
  win = BROWSER,
  children,
}: {
  /** The signed-in person: the off switch is remembered per person. */
  email: string | undefined;
  /**
   * The page has a way to turn the switch back on. The console has its side
   * nav. An `/open` page offers turning it off only to a reader who has the
   * console (a member or an admin): the same choice, remembered per person
   * in this browser, comes back on from the console's side nav.
   */
  canSwitchOff: boolean;
  /** For a test drawn on the server: the switch's first state. */
  initialOn?: boolean;
  /** For a test: the window the host acts on. */
  win?: BesideWindow;
  children: ReactNode;
}) {
  // On for the server and the first client paint alike (no hydration
  // mismatch); the remembered choice is read once mounted.
  const [on, setOnState] = useState(initialOn);
  useEffect(() => {
    setOnState(readBesideOn(storage(), email));
  }, [email]);

  // Read at the moment of an open, so the actions stay one stable object.
  const onRef = useRef(on);
  useEffect(() => {
    onRef.current = on;
  }, [on]);
  const actions = useMemo(
    () => createBesideActions(win, () => onRef.current),
    [win]
  );

  const setOn = useCallback(
    (next: boolean) => {
      onRef.current = next;
      setOnState(next);
      return writeBesideOn(storage(), email, next);
    },
    [email]
  );

  const door = useMemo<BesideDoor>(
    () => ({
      on,
      setOn,
      canSwitchOff,
      open: actions.open,
      close: actions.close,
      consumeFocus: actions.consumeFocus,
    }),
    [on, setOn, canSwitchOff, actions]
  );

  // A room opens beside from any link, and the page it left is remembered
  // for the room's full page (`room-arrival.ts`).
  useRoomLinksOpenBeside(door);
  useRecordLastPage();

  // Told to UI drawn above the page frame (`BesideReport`), while mounted.
  const report = useContext(BesideReportContext);
  useEffect(() => {
    if (!report) return;
    report(door);
    return () => report((current) => (current === door ? null : current));
  }, [report, door]);

  return (
    <BesideContext.Provider value={door}>{children}</BesideContext.Provider>
  );
}
