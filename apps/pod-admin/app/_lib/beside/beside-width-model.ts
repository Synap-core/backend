/**
 * The beside panel's width: what the person may drag it to, and what is
 * remembered. Pure: no DOM besides the storage handed in.
 *
 * A document's history is a rail: it opens at the narrowest width and
 * remembers its own choice (`besideWidthSlot`), so a room dragged wide never
 * makes the history wide.
 *
 * The handle sits on the panel's LEFT edge, so dragging left widens.
 */

import type { BesideKind } from "./beside-model";

export const BESIDE_WIDTH_DEFAULT = 370;
export const BESIDE_WIDTH_MIN = 320;
/** The widest the panel may be, as a share of the window. */
export const BESIDE_WIDTH_MAX_SHARE = 0.6;
export const BESIDE_WIDTH_KEY = "synap.beside.width";
/** What the history panel's Widen button opens it to. */
export const BESIDE_WIDTH_WIDE = 520;
const STEP = 16;
const STEP_BIG = 64;

/** Where a panel's width is remembered, and what it opens at before that. */
export interface BesideWidthSlot {
  key: string;
  start: number;
}

export function besideWidthSlot(kind: BesideKind): BesideWidthSlot {
  return kind === "time"
    ? { key: `${BESIDE_WIDTH_KEY}.time`, start: BESIDE_WIDTH_MIN }
    : { key: BESIDE_WIDTH_KEY, start: BESIDE_WIDTH_DEFAULT };
}

/** The Widen button: a rail opens wide, anything wider goes back to a rail. */
export function toggledWidth(width: number, windowWidth: number): number {
  return width > BESIDE_WIDTH_MIN
    ? BESIDE_WIDTH_MIN
    : clampWidth(BESIDE_WIDTH_WIDE, windowWidth);
}

/** The widest allowed for this window; never below the minimum. */
export function maxWidth(windowWidth: number): number {
  const share = Math.floor(windowWidth * BESIDE_WIDTH_MAX_SHARE);
  return Number.isFinite(share)
    ? Math.max(BESIDE_WIDTH_MIN, share)
    : BESIDE_WIDTH_MIN;
}

export function clampWidth(px: number, windowWidth: number): number {
  if (!Number.isFinite(px)) return BESIDE_WIDTH_DEFAULT;
  return Math.round(
    Math.min(maxWidth(windowWidth), Math.max(BESIDE_WIDTH_MIN, px))
  );
}

/** Dragging left (x below startX) widens the panel. */
export function widthFromDrag(
  startWidth: number,
  startX: number,
  x: number,
  windowWidth: number
): number {
  return clampWidth(startWidth + (startX - x), windowWidth);
}

/** The new width for a key on the handle, or null for a key it ignores. */
export function widthFromKey(
  width: number,
  key: string,
  windowWidth: number,
  shiftKey = false
): number | null {
  const step = shiftKey ? STEP_BIG : STEP;
  switch (key) {
    case "ArrowLeft":
      return clampWidth(width + step, windowWidth);
    case "ArrowRight":
      return clampWidth(width - step, windowWidth);
    case "Home":
      return BESIDE_WIDTH_MIN;
    case "End":
      return maxWidth(windowWidth);
    default:
      return null;
  }
}

type Store = Pick<Storage, "getItem" | "setItem">;

/**
 * The remembered width. A missing, non-numeric or unreadable value reads as
 * the default: a width is a preference, so an unreadable store is not an
 * error worth showing; the panel simply opens at its usual size.
 */
export function readWidth(
  store: Store | null | undefined,
  slot: BesideWidthSlot
): number {
  try {
    const raw = store?.getItem(slot.key);
    if (raw == null || !/^\d+$/.test(raw)) return slot.start;
    const n = Number(raw);
    return n >= BESIDE_WIDTH_MIN ? n : slot.start;
  } catch {
    return slot.start;
  }
}

/** Remember a width. A store that refuses (private mode, full) loses it only. */
export function writeWidth(
  store: Store | null | undefined,
  slot: BesideWidthSlot,
  px: number
): void {
  try {
    store?.setItem(slot.key, String(Math.round(px)));
  } catch {
    // The width is a preference: not remembered, still applied.
  }
}
