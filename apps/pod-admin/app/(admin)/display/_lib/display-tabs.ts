/**
 * The Display page's sections and the places inside them: ONE list, read by
 * the sidebar, the part switch, the one search box, the `/display` redirect, the old addresses'
 * redirects and every link to a place (`displayTabHref`).
 *
 * Four sections (founder decision 284356a7), drawn as a sidebar since 5 Dec
 * 2026 (they were top tabs; the key is still called a "tab"): Views and
 * boards (`views`), Pages (`pages`), Looks (`looks`: how each kind looks, and
 * the extra screens one object has) and Building blocks (`blocks`: cells and
 * renderers). The routes did not move with the sidebar. A tab with
 * one place is its own route segment (`display/views/page.tsx`); a tab with
 * several has one route per place (`display/looks/kinds/page.tsx`) and a
 * part switch between them. The first tab is where `/display` lands; a tab
 * with parts lands on its first part.
 *
 * A PLACE keeps its old key (`kinds`, `surfaces`, `cells`, `renderers`): the
 * addresses `/display/<key>` the page had before the four tabs redirect to
 * the place's new home (`display/<key>/page.tsx` → `legacyDisplayRedirect`),
 * and a link written as `displayTabHref("renderers")` still lands right.
 * The tripwire `display-tabs.test.ts` fails when a place has no route, a
 * route no place, or an old address no redirect.
 *
 * Import-free of React so a test and the Pod updates door can read it.
 */
import { navHref } from "../../../../lib/console-nav";
import type { DisplayCopyKey } from "./copy";

export interface DisplayTab {
  /** The route segment under `/display`. */
  key: string;
  /** The tab's words in `_lib/copy.ts`. */
  label: DisplayCopyKey;
}

export const DISPLAY_TABS = [
  { key: "views", label: "tab.views" },
  { key: "pages", label: "tab.pages" },
  { key: "looks", label: "tab.looks" },
  { key: "blocks", label: "tab.blocks" },
] as const satisfies readonly DisplayTab[];

export type DisplayTabKey = (typeof DISPLAY_TABS)[number]["key"];

export interface DisplayPlace {
  /** The place's key: its route segment, under its tab when the tab has parts. */
  key: string;
  /** The tab it sits in. */
  tab: DisplayTabKey;
  /** Its words on the part switch (`part.<key>`); none for a tab's only place. */
  label?: DisplayCopyKey;
  /** Its list can be drawn as a gallery or a list (the one switch). */
  layout: boolean;
  /**
   * The words of the page's one search box on this place; none when the
   * place has nothing to search (the box is not drawn there, and what was
   * typed waits for the next place that searches).
   */
  search?: DisplayCopyKey;
}

/** Every place, in order; the places of one tab are its parts, in order. */
export const DISPLAY_PLACES = [
  { key: "views", tab: "views", layout: true, search: "search.views" },
  { key: "pages", tab: "pages", layout: false, search: "search.pages" },
  {
    key: "kinds",
    tab: "looks",
    label: "part.kinds",
    layout: false,
    search: "search.kinds",
  },
  { key: "surfaces", tab: "looks", label: "part.surfaces", layout: true },
  {
    key: "cells",
    tab: "blocks",
    label: "part.cells",
    layout: false,
    search: "search.cells",
  },
  { key: "renderers", tab: "blocks", label: "part.renderers", layout: false },
] as const satisfies readonly DisplayPlace[];

export type DisplayPlaceKey = (typeof DISPLAY_PLACES)[number]["key"];

/**
 * The console (founder-validated design, 6 Dec 2026, proposal e02f38db): the
 * sidebar's three sections, each one place, whose items open in the canvas
 * beside one inspector. Each section's list is a gallery of previews; an
 * item opens with `?open=<key>` on the same place, so the list, the tree and
 * the open item are one address. The other places (Views and boards, Single
 * objects, Renderers) keep their own pages and are listed under the
 * sections, as plain doors.
 */
export const CONSOLE_SECTIONS = [
  { key: "looks", place: "kinds", label: "section.looks" },
  { key: "cells", place: "cells", label: "section.cells" },
  { key: "pages", place: "pages", label: "section.pages" },
] as const satisfies readonly {
  key: string;
  place: DisplayPlaceKey;
  label: DisplayCopyKey;
}[];

export type ConsoleSectionKey = (typeof CONSOLE_SECTIONS)[number]["key"];

/** The places that keep their own page, listed under the sections. */
export const OTHER_PLACES = [
  { place: "views", label: "tab.views" },
  { place: "surfaces", label: "part.surfaces" },
  { place: "renderers", label: "part.renderers" },
] as const satisfies readonly {
  place: DisplayPlaceKey;
  label: DisplayCopyKey;
}[];

/** The query that opens one item of a section in the canvas. */
export const OPEN_PARAM = "open";

/** The query that filters a section by where its items live (shared). */
export const SPACE_PARAM = "space";

/** The console section a place is, or null (a place with its own page). */
export function consoleSectionOf(
  place: DisplayPlaceKey | null
): ConsoleSectionKey | null {
  return CONSOLE_SECTIONS.find((s) => s.place === place)?.key ?? null;
}

/**
 * The ONE spelling of a link to an item of a section: its place, the place's
 * current filters (`query`), and the item. `key` null = the section's list.
 */
export function consoleItemHref(
  place: DisplayPlaceKey,
  key: string | null,
  query?: Record<string, string>
): string {
  const next: Record<string, string> = { ...(query ?? {}) };
  delete next[OPEN_PARAM];
  if (key) next[OPEN_PARAM] = key;
  return displayTabHref(place, next);
}

/** The places of a tab, in order (one for a tab with no parts). */
export function displayParts(tab: DisplayTabKey): readonly DisplayPlace[] {
  return DISPLAY_PLACES.filter((p) => p.tab === tab);
}

/** Whether a tab has a part switch (more than one place). */
export function hasParts(tab: DisplayTabKey): boolean {
  return displayParts(tab).length > 1;
}

function placeOf(key: DisplayPlaceKey): DisplayPlace {
  return DISPLAY_PLACES.find((p) => p.key === key)!;
}

/** Whether a place draws a list (and so offers the gallery / list switch). */
export function placeDrawsList(key: DisplayPlaceKey): boolean {
  return placeOf(key).layout;
}

/** The words of the search box on a place, or null: it has nothing to search. */
export function placeSearch(key: DisplayPlaceKey): DisplayCopyKey | null {
  const place: DisplayPlace = placeOf(key);
  return place.search ?? null;
}

/** A place's path under `/display`: `views`, or `looks/kinds` in a tab with parts. */
export function displayPlacePath(key: DisplayPlaceKey): string {
  const place = placeOf(key);
  return hasParts(place.tab) ? `${place.tab}/${place.key}` : place.key;
}

/**
 * The ONE spelling of a link to a Display place (a tab's only place, or a
 * part of a tab), with the place's own query (`?drawn=no`), encoded here so
 * no caller hand-builds a query string.
 */
export function displayTabHref(
  key: DisplayPlaceKey,
  query?: Record<string, string>
): string {
  const href = `${navHref("display")}/${displayPlacePath(key)}`;
  const qs = new URLSearchParams(query).toString();
  return qs ? `${href}?${qs}` : href;
}

/** Where a tab's link lands: its first place. */
export function displayTabLanding(tab: DisplayTabKey): string {
  return displayTabHref(displayParts(tab)[0].key as DisplayPlaceKey);
}

/**
 * Where `/display` lands: the console's first section (Looks), the page's
 * subject since the console (Views and boards keep their own page).
 */
export function defaultDisplayTabHref(): string {
  return displayTabHref(CONSOLE_SECTIONS[0].place);
}

function segments(pathname: string): string[] {
  const base = `${navHref("display")}/`;
  if (!pathname.startsWith(base)) return [];
  return pathname.slice(base.length).split(/[?#]/)[0].split("/");
}

/** The tab a pathname is on (its first segment under `/display`), or null. */
export function activeDisplayTab(pathname: string): DisplayTabKey | null {
  const [first] = segments(pathname);
  return DISPLAY_TABS.find((t) => t.key === first)?.key ?? null;
}

/** The place a pathname is on, or null (a tab's bare address, an old one). */
export function activeDisplayPlace(pathname: string): DisplayPlaceKey | null {
  const tab = activeDisplayTab(pathname);
  if (!tab) return null;
  const [, second] = segments(pathname);
  const parts = displayParts(tab);
  if (parts.length === 1) return parts[0].key as DisplayPlaceKey;
  return (parts.find((p) => p.key === second)?.key as DisplayPlaceKey) ?? null;
}

/**
 * The old addresses (`/display/<key>` before the four tabs) that now live
 * inside a tab: each keeps a route that redirects here.
 */
export const LEGACY_DISPLAY_PLACES = DISPLAY_PLACES.filter((p) =>
  hasParts(p.tab)
).map((p) => p.key as DisplayPlaceKey);

/**
 * Where an old address goes: the place's new home, with the query it was
 * opened with (a filter, `?drawn=no`). A query value given twice keeps the
 * first, as `useSearchParams().get` reads it.
 */
export function legacyDisplayRedirect(
  key: DisplayPlaceKey,
  searchParams: Record<string, string | string[] | undefined>
): string {
  const query: Record<string, string> = {};
  for (const [name, value] of Object.entries(searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) query[name] = first;
  }
  return displayTabHref(key, query);
}
