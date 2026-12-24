/**
 * The places of the pod's Views and Building blocks pages, and the addresses
 * the old Display page had: ONE list, read by the frame's search box and part
 * switch, every link to a place (`displayTabHref`, `consoleItemHref`), the
 * old addresses' redirects (`legacyDisplayDestination`) and the tripwire
 * `display-tabs.test.ts`.
 *
 * Display is a sidebar section again (founder, 21 Dec 2026) holding Views,
 * Pages and Building blocks; before (19-20 Dec 2026) it was gone: the
 * pod's own sidebar lists Views and Building blocks as plain entries, and
 * Pages is a list of HTML documents (`/pages`, the Documents collection with
 * an html preset), no place of this file. What stays is the code's module
 * name (`display/`) and the two groups of places:
 *
 *   views   `/views`                                 every view of the pod
 *   blocks  `/building-blocks/<cells|in-use|renderers>` the cells, every
 *           look that exists (a kind's, a single object's), the renderers
 *
 * A kind's look is the "Default view" section of the kind's own page
 * (`kindPageHref`); the old Looks addresses redirect (`legacyDisplayDestination`).
 *
 * A tab with one place is its own address; a tab with several has one
 * address per place. The tripwire fails when a place has no route, a route
 * no place, or an old `/display/...` address no destination.
 *
 * Import-free of React so a test and the Pod updates door can read it.
 */
import { navHref } from "../../../../lib/console-nav";
import type { DisplayCopyKey } from "./copy";

export interface DisplayTab {
  /** The tab's key. */
  key: string;
  /** The tab's words in `_lib/copy.ts`. */
  label: DisplayCopyKey;
}

export const DISPLAY_TABS = [
  { key: "views", label: "tab.views" },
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
  /** Where this place lived under `/display` (old addresses, redirected). */
  legacyPaths: readonly string[];
}

/** Every place, in order; the places of one tab are its parts, in order. */
export const DISPLAY_PLACES = [
  {
    key: "views",
    tab: "views",
    layout: true,
    search: "search.views",
    legacyPaths: ["views"],
  },
  {
    key: "cells",
    tab: "blocks",
    label: "part.cells",
    layout: false,
    search: "search.cells",
    legacyPaths: ["blocks/cells"],
  },
  {
    // Every look that exists: the kinds with a look of their own and the
    // objects opened on an attached surface. The one search box reads the
    // kinds; the single objects list is always a list (no switch).
    key: "in-use",
    tab: "blocks",
    label: "part.inUse",
    layout: false,
    search: "search.kinds",
    legacyPaths: [
      "blocks/in-use",
      "looks/kinds",
      "looks/surfaces",
      "kinds",
      "surfaces",
    ],
  },
  {
    key: "renderers",
    tab: "blocks",
    label: "part.renderers",
    layout: false,
    legacyPaths: ["blocks/renderers"],
  },
] as const satisfies readonly DisplayPlace[];

export type DisplayPlaceKey = (typeof DISPLAY_PLACES)[number]["key"];

/**
 * The console (founder-validated design, 6 Dec 2026, proposal e02f38db): the
 * two sections whose list is a gallery of previews and whose items open as
 * their OWN full page (founder, 7 Dec 2026): `/building-blocks/cells/<key>`, canvas and inspector at full
 * width, a trail back to the section. The other places (Views, In use,
 * Renderers) keep their own pages. A kind's look has no page of its own any
 * more: it is a section of the kind's page. Pages are no section either:
 * an HTML page is a document and opens as one.
 */
export const CONSOLE_SECTIONS = [
  { key: "cells", place: "cells", label: "section.cells" },
] as const satisfies readonly {
  key: string;
  place: DisplayPlaceKey;
  label: DisplayCopyKey;
}[];

export type ConsoleSectionKey = (typeof CONSOLE_SECTIONS)[number]["key"];

/**
 * The query that opened an item inside its section's list before item pages
 * (`?open=<key>`): an old address, redirected to the item's page
 * (`useOpenRedirect`), never written any more.
 */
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
 * The ONE spelling of a link to an item of a section: its own page under its
 * place (`/building-blocks/cells/<key>`, the key encoded: a cell key holds
 * colons), with the place's current filters (`query`) so its trail returns
 * to the filtered list. `key` null = the section's list.
 */
export function consoleItemHref(
  place: DisplayPlaceKey,
  key: string | null,
  query?: Record<string, string>
): string {
  const next: Record<string, string> = { ...(query ?? {}) };
  delete next[OPEN_PARAM];
  if (!key) return displayTabHref(place, next);
  const href = `${displayTabHref(place)}/${encodeURIComponent(key)}`;
  const qs = new URLSearchParams(next).toString();
  return qs ? `${href}?${qs}` : href;
}

/**
 * The item a pathname is the page of (`/building-blocks/cells/<key>`), or null: a
 * list, another place, an old address. Only the console's sections have
 * item pages; the key comes back decoded (`displayItemKey`).
 */
export function displayItemOf(
  pathname: string
): { place: DisplayPlaceKey; section: ConsoleSectionKey; key: string } | null {
  const place = activeDisplayPlace(pathname);
  const section = consoleSectionOf(place);
  if (!place || !section) return null;
  const rest = pathname
    .slice(displayPlaceHref(place).length)
    .split(/[?#]/)[0]
    .split("/")
    .slice(1);
  if (rest.length !== 1 || !rest[0]) return null;
  return { place, section, key: displayItemKey(rest[0]) };
}

/**
 * An item's key as its route segment gives it, decoded once (a segment
 * that is not valid encoding is kept as it came).
 */
export function displayItemKey(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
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

/** The address a tab's places live under. */
function tabBase(tab: DisplayTabKey): string {
  switch (tab) {
    case "views":
      return navHref("views");
    case "blocks":
      return navHref("buildingBlocks");
  }
}

/** A kind's own page, `/kinds/<slug>`: where its "Default view" lives. */
export function kindPageHref(slug: string): string {
  return `${navHref("kinds")}/${encodeURIComponent(slug)}`;
}

/** A place's address, without a query: `/views`, or `/building-blocks/cells`. */
export function displayPlaceHref(key: DisplayPlaceKey): string {
  const place = placeOf(key);
  return hasParts(place.tab)
    ? `${tabBase(place.tab)}/${place.key}`
    : tabBase(place.tab);
}

/**
 * The ONE spelling of a link to a place (a tab's only place, or a part of
 * one), with the place's own query (`?drawn=no`), encoded here so no caller
 * hand-builds a query string.
 */
export function displayTabHref(
  key: DisplayPlaceKey,
  query?: Record<string, string>
): string {
  const href = displayPlaceHref(key);
  const qs = new URLSearchParams(query).toString();
  return qs ? `${href}?${qs}` : href;
}

/** Where a tab's link lands: its first place. */
export function displayTabLanding(tab: DisplayTabKey): string {
  return displayTabHref(displayParts(tab)[0].key as DisplayPlaceKey);
}

/** Where Building blocks lands: its first part (Cells). */
export function blocksLandingHref(): string {
  return displayTabLanding("blocks");
}

/** The tab a pathname is on, or null. */
export function activeDisplayTab(pathname: string): DisplayTabKey | null {
  return activeDisplayPlaceOf(pathname)?.tab ?? null;
}

/** The place a pathname is on (an item's page too), or null. */
export function activeDisplayPlace(pathname: string): DisplayPlaceKey | null {
  return (activeDisplayPlaceOf(pathname)?.key as DisplayPlaceKey) ?? null;
}

function activeDisplayPlaceOf(pathname: string): DisplayPlace | null {
  const path = pathname.split(/[?#]/)[0];
  // The longest address wins.
  const hit = [...DISPLAY_PLACES]
    .map((p) => ({ p, href: displayPlaceHref(p.key as DisplayPlaceKey) }))
    .filter(({ href }) => path === href || path.startsWith(`${href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
  return hit?.p ?? null;
}

/**
 * Where an old `/display/...` address goes now. `path` is what followed
 * `/display` (the catch-all route's segments), `searchParams` the query it
 * was opened with (a filter, `?drawn=no`: a value given twice keeps the
 * first, as `useSearchParams().get` reads it). Every old address lands
 * somewhere real:
 *
 *   - a place's old path (`blocks/cells`, `views`) or its pre-tab key
 *     (`cells`, `renderers`): the place's new home, and its item
 *     (`<path>/<key>`) the item's page;
 *   - the old Looks places (`looks`, `looks/kinds`, `looks/surfaces`): In use;
 *     one kind's old look page (`looks/kinds/<slug>`, `kinds/<slug>`): the
 *     kind's own page, where its Default view is;
 *   - a tab's bare address (`blocks`): the tab's landing;
 *   - `pages`: the Pages list; `pages/<id>`: the page as a document
 *     (`/open/document/<id>`), which is what it is;
 *   - `/display` itself and anything unknown: Views.
 */
export function legacyDisplayDestination(
  path: readonly string[] | undefined,
  searchParams: Record<string, string | string[] | undefined>
): string {
  const query: Record<string, string> = {};
  for (const [name, value] of Object.entries(searchParams)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) query[name] = first;
  }
  const withQuery = (href: string) => {
    const qs = new URLSearchParams(query).toString();
    return qs ? `${href}?${qs}` : href;
  };
  const segs = (path ?? []).filter(Boolean);
  const joined = segs.join("/");
  // A place's item (`<path>/<key>`), else the place's list (a deeper address
  // was never a page: the list is the nearest real one).
  const item = (key: DisplayPlaceKey, rest: readonly string[]) =>
    rest.length === 1 && consoleSectionOf(key)
      ? consoleItemHref(key, displayItemKey(rest[0]), query)
      : displayTabHref(key, query);

  // A kind's old look page is now the kind's own page.
  const kindLook =
    segs[0] === "looks" && segs[1] === "kinds"
      ? segs.slice(2)
      : segs[0] === "kinds"
        ? segs.slice(1)
        : null;
  if (kindLook && kindLook.length === 1) {
    return kindPageHref(displayItemKey(kindLook[0]));
  }
  if (segs.length === 1 && segs[0] === "looks") {
    return withQuery(displayTabHref("in-use"));
  }
  if (segs[0] === "pages") {
    if (segs.length === 1) return withQuery(navHref("pages"));
    if (segs.length === 2)
      return `/open/document/${encodeURIComponent(displayItemKey(segs[1]))}`;
  }
  for (const place of DISPLAY_PLACES) {
    const prefixes = [
      ...place.legacyPaths.map((p) => p.split("/")),
      [place.key],
    ];
    for (const prefix of prefixes) {
      if (prefix.every((s, i) => segs[i] === s)) {
        return item(place.key, segs.slice(prefix.length));
      }
    }
  }
  const tab = DISPLAY_TABS.find((t) => t.key === joined);
  if (tab) return withQuery(displayTabLanding(tab.key));
  return withQuery(displayTabHref("views"));
}

/**
 * The old addresses that were a place before the four tabs
 * (`/display/<key>`): each still has a destination above.
 */
export const LEGACY_DISPLAY_PLACES = DISPLAY_PLACES.filter((p) =>
  hasParts(p.tab)
).map((p) => p.key as DisplayPlaceKey);
