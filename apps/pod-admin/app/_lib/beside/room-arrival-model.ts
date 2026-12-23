/**
 * A room opens as the SIDE PANEL, always (founder, 20 Dec 2026, the third
 * time of asking): whatever link led to it. Two guards sit behind the doors
 * (`beside-door.tsx`) so a link that skips them still ends beside:
 *
 *   A. ARRIVAL. The room's full page (`ChannelView` in `OPEN_FRAME`, also
 *      what a kind-less `/open/<id>` resolves to) replaces itself with the
 *      page the person came from plus the room beside it, unless they asked
 *      for full screen (the panel's Full screen sets a one-shot flag just
 *      before it navigates) or the panel cannot show (switched off, under
 *      640 px, no beside host, a reader without the console).
 *   B. CLICK. In the beside host, a plain click on any link to a room
 *      address opens it beside and stays on the page.
 *
 * The decisions here are pure (tested without a browser); the hooks
 * (`room-arrival.ts`, `room-host-hooks.ts`) only hand them the browser.
 */

import { consolePathOf, sidePanelHref } from "../object/views/page-window";
import { opensBesideOnClick, roomOfPath, type DoorClick } from "./beside-model";

/** The part of `Storage` these use; a test passes a fake. */
export interface ArrivalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const FULL_SCREEN_PREFIX = "pod-console.full-screen:";
const LAST_PAGE_KEY = "pod-console.last-page";

function fullScreenKey(kind: string, id: string): string {
  return `${FULL_SCREEN_PREFIX}${kind}:${id}`;
}

/** The person asked for full screen: the next arrival there stays. */
export function markFullScreen(
  storage: ArrivalStorage | null,
  kind: string,
  id: string
): void {
  try {
    storage?.setItem(fullScreenKey(kind, id), "1");
  } catch {
    // No storage: the full page may open beside again, never worse.
  }
}

/** True once per mark: reading it clears it. */
export function consumeFullScreen(
  storage: ArrivalStorage | null,
  kind: string,
  id: string
): boolean {
  try {
    const key = fullScreenKey(kind, id);
    const asked = storage?.getItem(key) === "1";
    if (asked) storage?.removeItem(key);
    return asked;
  } catch {
    return false;
  }
}

/**
 * An address that is not a room's page, for "the page I came from": a room
 * (`/open/channel/<id>`) or a kind-less `/open/<id>` (which may resolve to
 * one) is never remembered, or Back and Side panel would loop on it.
 */
function isRememberable(path: string): boolean {
  const pathname = new URL(path, "http://console.invalid").pathname;
  return roomOfPath(path) === null && !/^\/open\/[^/]+\/?$/.test(pathname);
}

/** Remember the console page the person is on (this tab). */
export function rememberLastPage(
  storage: ArrivalStorage | null,
  href: string
): void {
  // A path of this console only: `consolePathOf` drops another site's
  // origin and keeps its path, which is not a page of this console.
  const path = href.startsWith("/") ? consolePathOf(href) : null;
  if (!storage || !path || !isRememberable(path)) return;
  try {
    storage.setItem(LAST_PAGE_KEY, path);
  } catch {
    // Nothing to remember it in: Home is the fallback.
  }
}

/** The last console page that was not a room, or null. */
export function lastPage(storage: ArrivalStorage | null): string | null {
  try {
    const path = consolePathOf(storage?.getItem(LAST_PAGE_KEY) ?? null);
    return path && isRememberable(path) ? path : null;
  } catch {
    return null;
  }
}

/**
 * Where the room's full page goes on arrival: the previous console page (or
 * `home`) with the room beside it, or null when the full page stays (asked
 * for full screen, switched off, a window under 640 px). Consumes the
 * full-screen flag whatever the answer, so it is one-shot.
 */
export function roomArrivalHref(input: {
  storage: ArrivalStorage | null;
  id: string;
  on: boolean;
  wide: boolean;
  home: string;
}): string | null {
  const askedFullScreen = consumeFullScreen(input.storage, "channel", input.id);
  if (askedFullScreen || !input.on || !input.wide) return null;
  return sidePanelHref(
    input.storage,
    "channel",
    input.id,
    lastPage(input.storage) ?? input.home
  );
}

export function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** The anchor a click landed on, if any (the nearest `<a href>`). */
export interface ClickedLink {
  href: string | null;
  target: string | null;
  download: boolean;
  /** The link asks for the page itself (the panel's "Open as a page"). */
  asPage?: boolean;
}

/**
 * B's decision: a plain primary click on a link to a room address of this
 * origin, opening in this tab. Returns the room's id, or null (the link
 * keeps its normal behaviour).
 */
export function roomOfClick(
  click: DoorClick,
  link: ClickedLink | null,
  origin: string
): string | null {
  if (!link?.href || !opensBesideOnClick(click)) return null;
  if (link.asPage || link.download) return null;
  if (link.target && link.target !== "_self") return null;
  try {
    const url = new URL(link.href, origin);
    if (url.origin !== origin) return null;
  } catch {
    return null;
  }
  return roomOfPath(link.href)?.id ?? null;
}
