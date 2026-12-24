import { navHref } from "../../../../../lib/console-nav";

/**
 * The space page's tabs, in order. The FIRST is the default (`UrlTabs`
 * encodes it by omitting `?tab=`): the space's Home (wave eb60e1fd lane H:
 * what is bound, else the invitation to make one), so `/workspaces/<id>` and
 * a pod admin's `/open/workspace/<id>` open on it. The space map is drawn on
 * the Home (founder, 9 Dec 2026), so there is no Map tab: an old `?tab=map`
 * link is a tab no one has and shows the Home (`spaceTabShown`). Every
 * other tab the page had stays reachable.
 */
export const SPACE_TABS = [
  "home",
  // What happened in the space over a range: the Home's Happened "Show all"
  // (time plan 298c8e20 slice 10).
  "history",
  "overview",
  // The templates added onto the space, each switched off or on.
  "extensions",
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
 * The page's column: the Home reads at the project page's width (`wide`),
 * every other tab keeps the console's.
 */
export function spacePageWidth(
  raw: string | null | undefined
): "wide" | "console" {
  const tab = spaceTabShown(raw);
  return tab === "home" ? "wide" : "console";
}

/**
 * The space's History tab on one range: the Home's Happened "Show all". The
 * default range is encoded by omitting `?range=` (the chip's own rule).
 */
export function spaceHistoryHref(
  id: string,
  range: string,
  defaultRange: string
): string {
  const tab = spaceTabHref(id, "history");
  return range === defaultRange
    ? tab
    : `${tab}&range=${encodeURIComponent(range)}`;
}

/** A link to one tab of a space's page; the first tab omits `?tab=`. */
export function spaceTabHref(id: string, tab: SpaceTab): string {
  const page = `/workspaces/${encodeURIComponent(id)}`;
  return tab === SPACE_TABS[0] ? page : `${page}?tab=${tab}`;
}

/** A space's map on its own page (the default Home shows only its picture). */
export function spaceMapHref(id: string): string {
  return `/workspaces/${encodeURIComponent(id)}/map`;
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

/**
 * The space's doors (founder, 22 Dec 2026): its people, keys and exceptions
 * have one home each, so the space page has no tab of its own for them, only
 * a door to that page filtered to this space.
 */
export function spacePeopleHref(id: string): string {
  return navHref("members", { space: id });
}

export function spaceKeysHref(id: string, focus?: string): string {
  return navHref("keys", { space: id, focus });
}

export function spaceExceptionsHref(id: string): string {
  return navHref("approvals", { space: id });
}

/** The Sources page, filtered to one space (a space's Sources door). */
export function spaceSourcesHref(id: string): string {
  return `/sources?space=${encodeURIComponent(id)}`;
}

/**
 * Where an old `?tab=` link goes: the tab is gone, its content's home is
 * another page, filtered to this space (`?focus=` kept, so a key's link still
 * lands on the key). Any other tab value: null (the page stays).
 */
export function movedTabRedirect(
  raw: string | null | undefined,
  id: string,
  focus?: string | null
): string | null {
  switch (raw) {
    case "connections":
      return spaceSourcesHref(id);
    case "members":
      return spacePeopleHref(id);
    case "api-keys":
      return spaceKeysHref(id, focus ?? undefined);
    case "governance":
      return spaceExceptionsHref(id);
    default:
      return null;
  }
}
