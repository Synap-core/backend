/**
 * The space page's tabs, in order. The FIRST is the default (`UrlTabs`
 * encodes it by omitting `?tab=`): the space's home (design dddd1207: its
 * start page, or the main thing its contract derives, over the map when it
 * has neither), so `/workspaces/<id>` and a pod admin's
 * `/open/workspace/<id>` open on it. The map (plan d6587451, wave 3) is the
 * second tab, and every tab the page had before stays reachable.
 */
export const SPACE_TABS = [
  "home",
  "map",
  "overview",
  "members",
  "api-keys",
  "connections",
  "governance",
] as const;
export type SpaceTab = (typeof SPACE_TABS)[number];

/**
 * The tab `?tab=` shows, as `UrlTabs` reads it: a known key, else the first
 * (no param, or one no tab has).
 */
export function spaceTabShown(raw: string | null | undefined): SpaceTab {
  return (SPACE_TABS as readonly string[]).includes(raw ?? "")
    ? (raw as SpaceTab)
    : SPACE_TABS[0];
}

/**
 * The page's column: the home and the map read at the project page's width
 * (`wide`), every other tab keeps the console's.
 */
export function spacePageWidth(
  raw: string | null | undefined
): "wide" | "console" {
  const tab = spaceTabShown(raw);
  return tab === "home" || tab === "map" ? "wide" : "console";
}

/** A link to one tab of a space's page; the first tab (home) omits `?tab=`. */
export function spaceTabHref(id: string, tab: SpaceTab): string {
  const page = `/workspaces/${encodeURIComponent(id)}`;
  return tab === SPACE_TABS[0] ? page : `${page}?tab=${tab}`;
}

/**
 * A space read that brought no space: not found (it answered NOT_FOUND, or
 * nothing) or failed (any other error, which gets Retry). Never one for the
 * other.
 */
export function spaceReadMissing(
  error: { data?: { code?: string | null } | null } | null | undefined
): boolean {
  return !error || error.data?.code === "NOT_FOUND";
}
