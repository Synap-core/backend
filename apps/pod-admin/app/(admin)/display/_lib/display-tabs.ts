/**
 * The Display page's tabs: ONE list, read by the tab strip, the `/display`
 * redirect and every link to a tab (`displayTabHref`). Each tab is its own
 * route segment, `app/(admin)/display/<key>/page.tsx`; the tripwire
 * `display-tabs.test.ts` fails when a tab has no folder or a folder no tab.
 *
 * To add a tab: create `display/<key>/page.tsx`, add `{ key, label }` here
 * at its place, and its label `tab.<key>` to `_lib/copy.ts` (en and fr).
 * The page's order (plan ed393d79 W2): Views and boards (`views`), Pages
 * (`pages`), How kinds look (`kinds`), Attached surfaces (`surfaces`),
 * Cells (`cells`), Renderers (`renderers`). The first tab is where
 * `/display` lands.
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
  { key: "kinds", label: "tab.kinds" },
  { key: "surfaces", label: "tab.surfaces" },
  { key: "cells", label: "tab.cells" },
  { key: "renderers", label: "tab.renderers" },
] as const satisfies readonly DisplayTab[];

export type DisplayTabKey = (typeof DISPLAY_TABS)[number]["key"];

/**
 * The ONE spelling of a link to a Display tab, with the tab's own query
 * (`?drawn=no`), encoded here so no caller hand-builds a query string.
 */
export function displayTabHref(
  key: DisplayTabKey,
  query?: Record<string, string>
): string {
  const href = `${navHref("display")}/${key}`;
  const qs = new URLSearchParams(query).toString();
  return qs ? `${href}?${qs}` : href;
}

/** Where `/display` lands: the first tab of the list. */
export function defaultDisplayTabHref(): string {
  return displayTabHref(DISPLAY_TABS[0].key);
}

/** The tab a pathname is on (its first segment under `/display`), or null. */
export function activeDisplayTab(pathname: string): DisplayTabKey | null {
  const base = `${navHref("display")}/`;
  if (!pathname.startsWith(base)) return null;
  const segment = pathname.slice(base.length).split(/[/?#]/)[0];
  return DISPLAY_TABS.find((t) => t.key === segment)?.key ?? null;
}
