/**
 * The WINDOW controls a host keeps around a PAGE cell (frame contract 37;
 * founder, 16 Dec 2026, the channel wave, plan b70cb81c): a cell that
 * declares `presentation: page` IS the object's page, so pod admin draws no
 * object page around it, only the controls that belong to the window, never
 * to the object, overlaid on the cell's top row:
 *
 *   side panel            top-right: More (the person's switch, where it
 *                         can be undone), Full screen, Close
 *   full screen (1024+)   top-left: the Synap mark (Home, for a member);
 *                         top-right: Side panel and More (a member, a kind
 *                         that opens beside), Share
 *   full screen (< 1024)  top-left: Back; top-right: Side panel and More
 *                         where a panel fits (640 px and up, the panel then
 *                         lies over the page), Share
 *
 * More holds the switch ("Always open in this tab", and back): reachable
 * where it bites, beside and in full screen, not only in the console's side
 * nav (founder, 18 Dec 2026: a room opens in the side panel by default).
 *
 * and tells the frame how many CSS px they take at each end of the top row
 * (`hostInset`), so the cell pads its header and the person sees ONE header.
 * The controls are icon buttons of a fixed size: the inset is computed, never
 * measured, so it is known before the frame starts (the init is read once).
 *
 * Pure: the frames (`beside-frame.tsx`, `open-page.tsx`) and the tests read it.
 */

import type {
  CellFrameHostInset,
  CellFramePlacement,
} from "@synap-core/types/cell-bridge";
import { besideTarget, withBeside } from "../../beside/beside-model";

/** One window control at the start (left) of the cell's top row. */
export type PageWindowStart = "home" | "mark" | "back";
/** One window control at the end (right) of the cell's top row. */
export type PageWindowEnd =
  "more" | "full-screen" | "close" | "side-panel" | "comment" | "share";

export interface PageWindowControls {
  start: readonly PageWindowStart[];
  end: readonly PageWindowEnd[];
}

/** An icon button (HeroUI `size="sm"` `isIconOnly`: 32 px square). */
export const WINDOW_BUTTON_PX = 32;
/** Between two controls of one end (`gap-1`). */
export const WINDOW_GAP_PX = 4;
/** From the frame's edge to the first control, and from the last to the cell's own header (`p-2`). */
export const WINDOW_EDGE_PX = 8;

/** Which controls the host draws, by where the cell is placed. */
export function pageWindowControls(o: {
  placement: CellFramePlacement;
  /** The window is at least 1024 px wide (`LG_UP`). */
  wide: boolean;
  /**
   * A side panel fits the window (640 px and up, `SM_UP`): under 1024 px it
   * lies over the page. Absent: as `wide`.
   */
  fits?: boolean;
  /**
   * The reader is a member or an admin: the mark leads Home, and the switch
   * can be undone here (More). The side panel never draws More (the cell's
   * own ⋯ is the one).
   */
  canGoHome: boolean;
  /** The object opens beside a page (`besideTarget`): Side panel is offered. */
  besideable: boolean;
  /**
   * Full screen: a beside host holds the person's switch here, so More can
   * turn it. Absent: true.
   */
  switchable?: boolean;
  /** The object takes comments from its page (a saved view). */
  commentable?: boolean;
}): PageWindowControls {
  if (o.placement === "side")
    return { start: [], end: ["full-screen", "close"] };
  const fits = o.fits ?? o.wide;
  const last: PageWindowEnd[] = o.commentable
    ? ["comment", "share"]
    : ["share"];
  const end: PageWindowEnd[] =
    fits && o.canGoHome && o.besideable
      ? o.switchable === false
        ? ["side-panel", ...last]
        : ["side-panel", "more", ...last]
      : last;
  if (!o.wide) return { start: ["back"], end };
  return { start: [o.canGoHome ? "home" : "mark"], end };
}

function endInset(count: number): number {
  if (count === 0) return 0;
  return (
    WINDOW_EDGE_PX +
    count * WINDOW_BUTTON_PX +
    (count - 1) * WINDOW_GAP_PX +
    WINDOW_EDGE_PX
  );
}

/** The room the controls take at each end of the cell's top row, in px. */
export function windowControlsInset(
  controls: PageWindowControls
): CellFrameHostInset {
  return {
    start: endInset(controls.start.length),
    end: endInset(controls.end.length),
  };
}

/** Where a page cell is placed and how much of its top row the host takes. */
export interface PageCellPlace {
  placement: CellFramePlacement;
  hostInset: CellFrameHostInset;
}

/**
 * A place as a key: another placement or inset is another frame start (the
 * init is read once), so a page cell is keyed on it.
 */
export function pageCellPlaceKey(place: PageCellPlace): string {
  return `${place.placement}:${place.hostInset.start}:${place.hostInset.end}`;
}

// ─── Side panel ⇄ full screen ───────────────────────────────────────

const RETURN_PREFIX = "pod-console.beside-return:";

/** The part of `Storage` the return uses; a test passes a fake. */
export interface ReturnStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function returnKey(kind: string, id: string): string {
  return `${RETURN_PREFIX}${kind}:${id}`;
}

/**
 * A page of this console to go back to: a path of this origin (`/x?y`),
 * never an address of another site (`//host`, `https:`), or null.
 */
export function consolePathOf(href: string | null | undefined): string | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, "http://console.invalid");
  } catch {
    return null;
  }
  const relative = href.startsWith("/") && !href.startsWith("//");
  if (!relative && !/^https?:/i.test(href)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Full screen from the side panel: remember the page the panel was open on
 * (its address, the panel in it), for this tab. False when it could not be
 * remembered (then Side panel opens it beside the console's Home).
 */
export function rememberBesideReturn(
  storage: ReturnStorage | null,
  kind: string,
  id: string,
  href: string
): boolean {
  const path = consolePathOf(href);
  if (!storage || !path) return false;
  try {
    storage.setItem(returnKey(kind, id), path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Side panel from full screen: the page the person came from with the object
 * beside it, or, when the full screen was opened directly (a link, a reload
 * in another tab), `home` with the object beside. Null: the kind does not
 * open beside.
 */
export function sidePanelHref(
  storage: ReturnStorage | null,
  kind: string,
  id: string,
  home: string
): string | null {
  const target = besideTarget(kind, id);
  if (!target) return null;
  let stored: string | null = null;
  try {
    stored = consolePathOf(storage?.getItem(returnKey(kind, id)) ?? null);
  } catch {
    stored = null;
  }
  // A return to this full screen itself would loop: Home instead.
  const self = `/open/${target.kind}/${encodeURIComponent(target.id)}`;
  const back =
    stored && new URL(stored, "http://console.invalid").pathname !== self
      ? stored
      : home;
  return withBeside(back, target);
}
