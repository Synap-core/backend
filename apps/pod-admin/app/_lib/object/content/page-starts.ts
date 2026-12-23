/**
 * The pages this browser does not start by itself on a board
 * (`@synap-core/types/cell-bridge` `page-starts.ts`): one small list in
 * `localStorage`, beside the console's other per-reader choices. Written the
 * moment a board says it starts a page, so it is there when that page stops
 * the board; taken back once the page answered.
 */

import {
  HELD_PAGES_FILTER,
  heldPagesAfter,
  parsePageStart,
  readHeldPages,
} from "@synap-core/types/cell-bridge";

export const PAGE_STARTS_KEY = "pod-console.page-starts";

/** The part of `Storage` this uses; a test passes a fake. */
export interface PageStartStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStorage(): PageStartStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function held(storage: PageStartStorage | null): string[] {
  try {
    return readHeldPages(JSON.parse(storage?.getItem(PAGE_STARTS_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

/** The filter a frame's init carries: absent when no page is held. */
export function heldPagesFilter(storage = browserStorage()): {
  [HELD_PAGES_FILTER]?: string[];
} {
  const pages = held(storage);
  return pages.length > 0 ? { [HELD_PAGES_FILTER]: pages } : {};
}

/** Keep what a frame says of a page's start; any other meta is not for this. */
export function notePageStart(meta: unknown, storage = browserStorage()): void {
  const note = parsePageStart(meta);
  if (!note || !storage) return;
  const next = heldPagesAfter(held(storage), note);
  try {
    if (next.length > 0) storage.setItem(PAGE_STARTS_KEY, JSON.stringify(next));
    else storage.removeItem(PAGE_STARTS_KEY);
  } catch {
    // No room or no storage: the page starts by itself next time, as before.
  }
}
