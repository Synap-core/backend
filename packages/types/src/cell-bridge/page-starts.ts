/**
 * A page that stopped its board last time does not start by itself (frame
 * contract 57). A board and the pages on it run on one thread, so a page in an
 * endless loop stops the board, and would again on every opening.
 *
 * The board says which page it starts and, once that page answered, that it
 * did (`synap:context-update` meta, no new message). The host keeps the ones
 * that never answered in the reader's own browser, and hands them to the next
 * run as its filter `heldPages`: the board shows those as a still card.
 *
 * A note only ever keeps a page from starting by itself: it gives no access
 * and reads nothing. Pure.
 */

/** The host filter that carries the pages not to start (document ids). */
export const HELD_PAGES_FILTER = "heldPages" as const;
/** The most pages a reader's browser remembers; the oldest is forgotten first. */
export const HELD_PAGES_MAX = 50;

/** What a board says of one page's start. */
export type PageStartNote =
  { page: string; state: "starting" } | { page: string; state: "answered" };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The meta a board posts for one page. */
export function pageStartMeta(note: PageStartNote): {
  pageStart: PageStartNote;
} {
  return { pageStart: note };
}

/** The note in a frame's meta, or null: a page's id and a known state, nothing else. */
export function parsePageStart(meta: unknown): PageStartNote | null {
  const note = (meta as { pageStart?: unknown } | null | undefined)?.pageStart;
  if (!note || typeof note !== "object") return null;
  const { page, state } = note as Record<string, unknown>;
  if (typeof page !== "string" || !UUID.test(page)) return null;
  return state === "starting" || state === "answered"
    ? { page: page.toLowerCase(), state }
    : null;
}

/** The held pages after one note, newest last. */
export function heldPagesAfter(
  held: readonly string[],
  note: PageStartNote
): string[] {
  const rest = held.filter((id) => id !== note.page);
  return note.state === "answered"
    ? rest
    : [...rest, note.page].slice(-HELD_PAGES_MAX);
}

/** A list of page ids from storage or a filter; anything else is no page. */
export function readHeldPages(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .filter((id): id is string => typeof id === "string" && UUID.test(id))
        .slice(-HELD_PAGES_MAX)
    : [];
}
