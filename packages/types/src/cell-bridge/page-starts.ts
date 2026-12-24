/**
 * A page that stopped its board last time does not start by itself (frame
 * contract 60). A board and the pages on it run on one thread, so a page in an
 * endless loop stops the board, and would again on every opening.
 *
 * The board says which page it starts and, once that page answered, that it
 * did (`synap:context-update` meta, no new message). The host counts the
 * starts that were never answered, per person, in the reader's own browser.
 * One is not a freeze: the tab may have been closed or reloaded meanwhile. Two
 * in a row hold the page: the next run is handed it as the filter `heldPages`
 * and the board shows it as a still card. One answer forgets it, and so do 30
 * days.
 *
 * A note only ever keeps a page from starting by itself: it gives no access
 * and reads nothing. Pure.
 */
import { DAY_MS } from "../time/zone.js";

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

/** Starts never answered, in a row, before a page is held. */
export const PAGE_HELD_AFTER = 2;
/** How long a start that was never answered is remembered. */
export const PAGE_STARTS_KEEP_MS = 30 * DAY_MS;

/** Per page: its starts never answered in a row, and when the last one was. */
export type PageStartMemory = Record<
  string,
  { unanswered: number; at: number }
>;

/** What storage holds, checked: anything malformed or too old is dropped. */
export function readPageStarts(value: unknown, now: number): PageStartMemory {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, Record<string, unknown> | null>)
      .flatMap(([page, entry]) => {
        const unanswered = entry?.unanswered;
        const at = entry?.at;
        return UUID.test(page) &&
          typeof unanswered === "number" &&
          typeof at === "number" &&
          now - at < PAGE_STARTS_KEEP_MS
          ? [[page, { unanswered, at }] as const]
          : [];
      })
      .sort((a, b) => a[1].at - b[1].at)
      .slice(-HELD_PAGES_MAX)
  );
}

/** The memory after one note. */
export function pageStartsAfter(
  memory: PageStartMemory,
  note: PageStartNote,
  now: number
): PageStartMemory {
  const { [note.page]: before, ...rest } = memory;
  if (note.state === "answered") return rest;
  return readPageStarts(
    {
      ...rest,
      [note.page]: { unanswered: (before?.unanswered ?? 0) + 1, at: now },
    },
    now
  );
}

/** The pages not to start by themselves. */
export function heldPagesOf(memory: PageStartMemory): string[] {
  return Object.keys(memory).filter(
    (page) => memory[page]!.unanswered >= PAGE_HELD_AFTER
  );
}

/** The filter's list of page ids; anything else is no page. */
export function readHeldPages(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .filter((id): id is string => typeof id === "string" && UUID.test(id))
        .slice(-HELD_PAGES_MAX)
    : [];
}
