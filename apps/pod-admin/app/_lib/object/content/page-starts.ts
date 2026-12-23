/**
 * The pages this browser does not start by itself on a board
 * (`@synap-core/types/cell-bridge` `page-starts.ts`): one small record per
 * person in `localStorage`, beside the console's other per-reader choices.
 * Written the moment a board says it starts a page, so it is there when that
 * page stops the board; taken back once the page answered.
 *
 * Only Synap's own board reads or writes it (`keepsPageStarts`): any other
 * frame could forge a note, clear one, or learn the ids of a reader's pages.
 */

import {
  HELD_PAGES_FILTER,
  heldPagesOf,
  pageStartsAfter,
  parsePageStart,
  readPageStarts,
  type PageStartMemory,
} from "@synap-core/types/cell-bridge";

/** Synap's board: the one cell that starts pages. */
export const BOARD_CELL_KEY = "cell:synap-renderers:whiteboard";

/** What a frame's host does with the notes; absent: it has no part in them. */
export interface PageStarts {
  /** The filter its init carries. */
  held: () => { [HELD_PAGES_FILTER]?: string[] };
  /** A `synap:context-update` of the frame. */
  note: (meta: unknown) => void;
}

/**
 * Is this cell Synap's own board, as installed? Its stored row must still be
 * the install's (any other write demotes `trustLevel`, as for `cellMayAct`)
 * and the pod-wide one: a space's own row under this key wins over it, and a
 * space admin can install another cell there. Also not it:
 * a cell in review, or a local pack's, runs code nobody approved.
 */
export function keepsPageStarts(cell: {
  cellKey: string;
  row: unknown;
  review: boolean;
  local: boolean;
}): boolean {
  const row = cell.row as
    { trustLevel?: unknown; workspaceId?: unknown } | null | undefined;
  return (
    cell.cellKey === BOARD_CELL_KEY &&
    !cell.review &&
    !cell.local &&
    row?.trustLevel === "installed" &&
    row.workspaceId === null
  );
}

/** One person's record: two people on one browser never share it. */
export const pageStartsKey = (userId: string) =>
  `pod-console.page-starts:${userId && ""}`;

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

/** The notes of `userId`'s pages in this browser. */
export function pageStartsOf(
  userId: string,
  storage = browserStorage(),
  now: () => number = Date.now
): PageStarts {
  const key = pageStartsKey(userId);
  const memory = (): PageStartMemory => {
    try {
      return readPageStarts(JSON.parse(storage?.getItem(key) ?? "{}"), now());
    } catch {
      return {};
    }
  };
  return {
    held: () => {
      const pages = heldPagesOf(memory());
      return pages.length > 0 ? { [HELD_PAGES_FILTER]: pages } : {};
    },
    note: (meta) => {
      const note = parsePageStart(meta);
      if (!note || !storage) return;
      const next = pageStartsAfter(memory(), note, now());
      try {
        if (Object.keys(next).length > 0)
          storage.setItem(key, JSON.stringify(next));
        else storage.removeItem(key);
      } catch {
        // No room or no storage: the page starts by itself, as before.
      }
    },
  };
}
