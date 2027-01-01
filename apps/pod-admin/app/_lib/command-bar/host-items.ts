/**
 * Pod admin's own places and actions for the bar's cell (frame contract 59,
 * `synap:command-bar` `items`), beside its pages (`host-pages.ts`: every page
 * of the nav travels there, so none is repeated here). Pure; the hook
 * `useHostItems` (`use-host-items.ts`) gives it the reads and runs a pick.
 *
 *   - Light, dark or the device's own: the modes the person is not on.
 *   - Their apps (`preferences.yourApps`, founder S4: the apps they connected
 *     and the websites they keep as tools) and what they pinned that has a
 *     page of its own (a saved view, a document). Listed with nothing typed,
 *     their pins first, at most `COMMAND_BAR_HOST_REST_MAX`. A person with
 *     none gets no section: nothing is made up for them.
 *   - The cells kept on the pod, by name; each opens on its own page.
 *   - On `/desktop/palette`, what the computer offers (its open windows, tile,
 *     settings), first, and at rest in part of the same room.
 *   - In the desktop app, on a session's or a goal's page: open it as a whole
 *     desktop, at rest and first. Never what Enter on a found row does: that
 *     opens one window.
 */

import {
  COMMAND_BAR_HOST_ITEM_LIMITS,
  COMMAND_BAR_HOST_ITEMS_MAX,
  COMMAND_BAR_HOST_REST_MAX,
  type CommandBarHostItem,
} from "@synap-core/types/cell-bridge";
import { isBuiltinRenderableKey } from "@synap-core/types/renderables";
import type { DesktopSubject } from "../../../lib/desktop-app";

export type ThemeMode = "light" | "dark" | "system";
const THEME_MODES: readonly ThemeMode[] = ["light", "dark", "system"];
const THEME_ICONS: Record<ThemeMode, string> = {
  light: "sun",
  dark: "moon",
  system: "monitor",
};

/** What picking an item does; kept by the host, never sent to the cell. */
export type HostItemTarget =
  | { kind: "theme"; theme: ThemeMode }
  | { kind: "page"; href: string }
  | { kind: "external"; url: string }
  /** An act of the desktop app, by the app's own id. */
  | { kind: "desktop"; id: string }
  | { kind: "as-desktop"; subject: DesktopSubject };

export interface HostItemsWords {
  theme: Record<ThemeMode, string>;
  themeGroup: string;
  themeKeywords: string[];
  apps: string;
  pinned: string;
  cells: string;
  asDesktop: string;
}

/** The fields of a `preferences.yourApps` row read here. */
export interface PinnedRow {
  key: string;
  kind: string;
  name: string;
  documentId?: string;
  viewId?: string | null;
}
export interface ExternalRow {
  key: string;
  kind: "app" | "website";
  name: string;
  url: string;
}

/** A `widgetDefinitions.listMeta` row; no space: usable in every space. */
export interface CellMeta {
  typeKey: string;
  name: string;
  workspaceId: string | null;
}

/**
 * A cell nobody here made: a built-in, or a renderer a package put in every
 * space (`cell:<package>:<key>`). It draws other objects, so it is no place
 * to go. A cell a person or an agent made for every space is one.
 */
function cameWithThePod(cell: CellMeta): boolean {
  if (cell.workspaceId) return false;
  return (
    cell.typeKey.startsWith("cell:") || isBuiltinRenderableKey(cell.typeKey)
  );
}

export interface HostItems {
  items: CommandBarHostItem[];
  targets: ReadonlyMap<string, HostItemTarget>;
}

/** What the page's object opens as; a goal's page is `/open/track/<id>`. */
export function desktopSubjectOf(
  anchor: { kind: string; id: string } | null
): DesktopSubject | null {
  if (anchor?.kind === "session") return { kind: "session", id: anchor.id };
  if (anchor?.kind === "track") return { kind: "goal", id: anchor.id };
  return null;
}

/** Most of the at-rest rows the computer's own items take. */
const DESKTOP_REST_MAX = 4;

const L = COMMAND_BAR_HOST_ITEM_LIMITS;
const cut = (text: string, max: number) => text.slice(0, max);

function hostName(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** A pin with a page of its own; a space is found by the bar itself. */
function pinnedHref(row: PinnedRow): { href: string; icon: string } | null {
  if (row.kind === "document" && row.documentId)
    return {
      href: `/open/document/${encodeURIComponent(row.documentId)}`,
      icon: "file-text",
    };
  if (row.kind === "surface" && row.viewId)
    return {
      href: `/open/view/${encodeURIComponent(row.viewId)}`,
      icon: "layout-dashboard",
    };
  return null;
}

export function hostItems({
  desktop = [],
  theme,
  pinned,
  external,
  cells = [],
  asDesktop = null,
  words,
}: {
  /** What the desktop app offers (`lib/desktop-app.ts`); none in a browser. */
  desktop?: readonly CommandBarHostItem[];
  /** The person's saved choice (next-themes); unknown: the device's own. */
  theme: string | undefined;
  pinned: readonly PinnedRow[];
  external: readonly ExternalRow[];
  cells?: readonly CellMeta[];
  /** The page's session or goal, where the app can open it as a desktop. */
  asDesktop?: DesktopSubject | null;
  words: HostItemsWords;
}): HostItems {
  const items: CommandBarHostItem[] = [];
  const targets = new Map<string, HostItemTarget>();
  const add = (item: CommandBarHostItem, target: HostItemTarget) => {
    if (items.length >= COMMAND_BAR_HOST_ITEMS_MAX) return;
    // An id the contract would drop is never offered.
    if (item.id.length > L.id || targets.has(item.id) || !item.label.trim())
      return;
    items.push(item);
    targets.set(item.id, target);
  };

  let atRest = 0;
  if (asDesktop) {
    atRest++;
    add(
      {
        id: "as-desktop",
        kind: "action",
        label: cut(words.asDesktop, L.label),
        icon: "layout-grid",
        atRest: true,
      },
      { kind: "as-desktop", subject: asDesktop }
    );
  }
  let computerRest = 0;
  for (const { atRest: resting, ...item } of desktop) {
    const rests = resting === true && computerRest < DESKTOP_REST_MAX;
    if (rests) {
      computerRest++;
      atRest++;
    }
    // Its ids are the app's: apart from the pod's, whatever it calls them.
    add(
      {
        ...item,
        id: `desktop:${item.id}`,
        ...(rests ? { atRest: true } : {}),
      },
      { kind: "desktop", id: item.id }
    );
  }

  const current = THEME_MODES.find((m) => m === theme) ?? "system";
  for (const mode of THEME_MODES) {
    if (mode === current) continue;
    add(
      {
        id: `theme:${mode}`,
        kind: "action",
        label: cut(words.theme[mode], L.label),
        group: cut(words.themeGroup, L.group),
        icon: THEME_ICONS[mode],
        keywords: words.themeKeywords,
      },
      { kind: "theme", theme: mode }
    );
  }

  const rest = () =>
    atRest++ < COMMAND_BAR_HOST_REST_MAX
      ? { atRest: true, section: cut(words.apps, L.section) }
      : {};
  for (const row of pinned) {
    const at = pinnedHref(row);
    if (!at) continue;
    add(
      {
        id: `pin:${row.key}`,
        kind: "place",
        label: cut(row.name, L.label),
        group: cut(words.pinned, L.group),
        icon: at.icon,
        ...rest(),
      },
      { kind: "page", href: at.href }
    );
  }
  for (const row of external) {
    const host = hostName(row.url);
    add(
      {
        id: row.key,
        kind: "place",
        label: cut(row.name, L.label),
        group: cut(words.apps, L.group),
        icon: row.kind === "app" ? "app-window" : "globe",
        hint: cut(host, L.hint),
        keywords: [cut(host, L.keyword)],
        ...rest(),
      },
      { kind: "external", url: row.url }
    );
  }
  // Last: what does not fit is the end of this list, never a row above.
  for (const cell of cells) {
    if (cameWithThePod(cell)) continue;
    add(
      {
        id: `cell:${cell.typeKey}`,
        kind: "place",
        label: cut(cell.name, L.label),
        group: cut(words.cells, L.group),
        icon: "box",
      },
      {
        kind: "page",
        href: `/open/cell/${encodeURIComponent(cell.typeKey)}`,
      }
    );
  }
  return { items, targets };
}

/** The doors a pick runs through: the theme switch's own setter among them. */
export interface HostItemDoors {
  setTheme: (theme: ThemeMode) => void;
  push: (href: string) => void;
  openExternal: (url: string) => void;
  /** Absent where there is no desktop app to run it. */
  desktop?: (id: string) => void;
  asDesktop?: (subject: DesktopSubject) => void;
}

/** Runs what an id stands for; an id that stands for nothing does nothing. */
export function runHostItem(
  targets: ReadonlyMap<string, HostItemTarget>,
  id: string,
  doors: HostItemDoors
): void {
  const target = targets.get(id);
  if (!target) return;
  if (target.kind === "theme") doors.setTheme(target.theme);
  else if (target.kind === "page") doors.push(target.href);
  else if (target.kind === "desktop") doors.desktop?.(target.id);
  else if (target.kind === "as-desktop") doors.asDesktop?.(target.subject);
  else doors.openExternal(target.url);
}
