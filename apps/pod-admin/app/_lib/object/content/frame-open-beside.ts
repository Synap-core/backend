/**
 * "Open beside": when a frame (a space map, a dashboard, any page or cell)
 * asks to open an object (`synap:surface:open`), the console opens it in a
 * drawer next to the frame instead of leaving the page (founder, 3 Dec 2026;
 * field report fcf19316 §11 #23). WHERE it opens is the host's placement
 * policy: the frame's message names the object only and carries no
 * placement (`parseFrameOpen`, `@synap-core/types/cell-bridge`).
 *
 * This file is the policy and the door, kept apart from the drawer that
 * draws it (`app/open/_views/object-beside.tsx`), so the frame's link door
 * (`frame-link-door.tsx`) reads the door without importing the object views
 * that may themselves hold a frame.
 *
 *   - Which kinds open beside: those whose object page draws in any frame
 *     (`ObjectFrame`): an entity, a session, a playbook, a goal. A document
 *     or a saved view reads in the whole window, a proposal is reviewed on
 *     its own page, a space is a place: those still navigate.
 *   - With no door above it (a page that mounts no drawer), a frame's open
 *     navigates, as before.
 *   - Closing the drawer (its ✕, Esc, the backdrop) gives the focus back to
 *     the frame that asked, so the reader carries on where they were.
 */

import { createContext, useContext } from "react";
import type { FrameOpenKind } from "@synap-core/types/cell-bridge";

/** The kinds a frame's open draws in the drawer beside it. */
export const BESIDE_KINDS = [
  "entity",
  "session",
  "playbook",
  "track",
] as const satisfies readonly FrameOpenKind[];
export type BesideKind = (typeof BESIDE_KINDS)[number];

export function opensBeside(kind: string): kind is BesideKind {
  return (BESIDE_KINDS as readonly string[]).includes(kind);
}

/** The object the drawer shows. */
export interface BesideTarget {
  kind: BesideKind;
  id: string;
}

/** What gets the focus back when the drawer closes: the frame that asked. */
export interface BesideReturn {
  focus: () => void;
}

/** The drawer's door: open an object beside the frame, close it. */
export interface BesideDoor {
  open: (target: BesideTarget, from: BesideReturn | null) => void;
  close: () => void;
}

/**
 * The door, pure of React: `onChange` is the drawer's state setter. A second
 * open (a door inside the drawer, another one in the map) replaces the
 * object shown and keeps the FIRST frame to return to: the reader goes back
 * to the map, not to a frame inside a drawer that is gone.
 */
export function createBesideDoor(
  onChange: (target: BesideTarget | null) => void
): BesideDoor {
  let shown = false;
  let back: BesideReturn | null = null;
  return {
    open(target, from) {
      if (!shown) back = from;
      shown = true;
      onChange(target);
    },
    close() {
      if (!shown) return;
      shown = false;
      onChange(null);
      const to = back;
      back = null;
      to?.focus();
    },
  };
}

export const BesideDoorContext = createContext<BesideDoor | null>(null);

/** The drawer door above this frame, or null when none is mounted. */
export function useBesideDoor(): BesideDoor | null {
  return useContext(BesideDoorContext);
}
