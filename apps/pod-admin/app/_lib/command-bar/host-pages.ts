/**
 * Pod admin's command pack: its own pages, as the bar's cell is told them on
 * each show (`synap:command-bar` `pages`, frame contract 41). Pure; the hook
 * `useHostPages` (`use-host-pages.ts`) gives it the viewer and the words.
 *
 * ONE source, never a second list: the pod's pages are the sidebar's own
 * (`navFor`, `lib/console-nav.ts`: each section's row and the pages its
 * arrow lists, for this viewer), so a page added to the nav is a page the
 * bar finds. Inside a space or a project, that scope's own pages come first,
 * from the scope's sidebar derivation (`spaceNav` with no reads: its Home,
 * its Settings, and Interfaces, Data and Engine opened inside it,
 * `scopedSectionView`). Its chats, goals and spaces are objects the cell
 * finds itself, not pages.
 *
 * Then Settings' pages for this viewer (`settingsFor`), said as Settings, and
 * last what neither lists: the rest of the nav table (`NAV_ITEMS`), a page
 * folded into another (History, Who can do what, Limits), a part of a
 * Settings page (Storage), a page a member keeps but whose row is not in
 * their menu (Automations). So "every page" is the tables and never a second
 * list.
 *
 * Who sees a page is decided as the sidebar decides it (`role`, the console
 * the viewer is shown), and the route policy is asked again for every path
 * (`routeAccess`): a member is never handed a page that bounces them. A scope's Home is a member's
 * `/open/<kind>/<id>` (`objectHrefFor`), as every member list links it.
 */

import type { CommandBarPage } from "@synap-core/types/cell-bridge";
import {
  spaceNav,
  type SpaceNavRow,
  type SpaceNavScope,
} from "@synap-core/types/space-nav";
import {
  NAV_ITEMS,
  NAV_SECTIONS,
  activeSettingsPage,
  navFor,
  navSection,
  navVisibleTo,
  objectHrefFor,
  sectionFor,
  sectionPagesFor,
  settingsFor,
  type NavAudience,
  type NavGroupView,
  type NavItem,
  type NavSection,
  type NavSectionView,
  type SettingsGroup,
  type SettingsPage,
} from "../../../lib/console-nav";
import { routeAccess, type ViewAs } from "../../../lib/route-policy";
import {
  scopeHref,
  scopedSectionView,
} from "../../(admin)/components/scope-nav/scope";

/** The words of the pages, in the viewer's language (the nav's own words). */
export interface HostPageWords {
  /** A section's name (`useNavWords().section`). */
  section: (section: NavSection) => string;
  /** A page's name (`useNavWords().page`). */
  page: (item: NavItem) => string;
  /** Settings, its groups and its pages (`useNavWords`). */
  settings: string;
  settingsGroup: (group: SettingsGroup) => string;
  settingsPage: (page: SettingsPage) => string;
  /** A scope's own row: its Home, its Settings (the scope sidebar's words). */
  scopeRow: (row: "home" | "settings") => string;
  /** The scope's noun, "Space" or "Project" (the vocabulary door). */
  scope: (kind: SpaceNavScope["kind"]) => string;
}

export interface HostPagesInput {
  /** The console the viewer is shown. */
  role: NavAudience;
  /** The level they view it as (`useViewAs`): an owner's Settings pages. */
  viewAs: ViewAs["viewAs"];
  /** The space or project the page is in; null on a pod-wide page. */
  scope: SpaceNavScope | null;
  words: HostPageWords;
  /** The pod's nav for this viewer; `navFor` (a seam for the tests). */
  nav?: (role: NavAudience) => NavGroupView[];
  /** Every page the nav table names; `NAV_ITEMS` (a seam for the tests). */
  table?: readonly NavItem[];
}

/** Whether the route policy lets the reader of the `role` console open this path. */
export function mayOpenPath(path: string, role: NavAudience): boolean {
  if (role === "admin") return true;
  const pathname = path.split(/[?#]/, 1)[0] ?? path;
  return routeAccess(pathname) !== "admin";
}

/** A section's row and the pages its arrow lists, as pages. */
function sectionPages(
  view: NavSectionView,
  words: HostPageWords,
  prefix: string,
  where: string | null
): CommandBarPage[] {
  const name = words.section(view.section);
  // A section with no page of its own opens one of its pages (Team opens
  // People): the page's entry, which already carries the section's name as
  // its subtitle and keyword, stands for both. Kept apart, the bar's one
  // entry per path would hide "People" behind "Team".
  const opensAPage = view.pages.some((p) => p.href === view.href);
  return [
    ...(opensAPage
      ? []
      : [
          {
            id: `${prefix}section:${view.section.id}`,
            title: name,
            path: view.href,
            ...(where ? { subtitle: where, keywords: [where] } : {}),
          },
        ]),
    ...view.pages.map((item) => ({
      id: `${prefix}page:${item.id}`,
      title: words.page(item),
      path: item.href,
      subtitle: where ? `${where} · ${name}` : name,
      keywords: where ? [name, where] : [name],
    })),
  ];
}

/** The scope's own pages: its Home, its Data, Interfaces and Engine, its Settings. */
function scopePages(
  scope: SpaceNavScope,
  role: NavAudience,
  words: HostPageWords
): CommandBarPage[] {
  // The scope sidebar's rows with no reads: the rows that are pages.
  const nav = spaceNav({ scope, chats: [], goals: [], spaces: [] });
  const where = words.scope(scope.kind);
  const own = (row: SpaceNavRow, kind: "home" | "settings"): CommandBarPage => {
    const href = scopeHref(scope, row.target);
    return {
      id: `scope:${kind}`,
      title: words.scopeRow(kind),
      path:
        kind === "home"
          ? objectHrefFor(role, href, scope.kind, scope.id)
          : href,
      subtitle: where,
      keywords: [where],
    };
  };
  const sections = nav.sections
    .map((r) => (r.target.kind === "section" ? r.target.section : null))
    .filter((id): id is NonNullable<typeof id> => id !== null)
    .map((id) => sectionFor(navSection(id), role))
    .filter((v): v is NavSectionView => v !== null)
    .map((v) => scopedSectionView(scope, v));
  return [
    own(nav.home, "home"),
    ...sections.flatMap((v) => sectionPages(v, words, "scope:", where)),
    ...(nav.settings ? [own(nav.settings, "settings")] : []),
  ];
}

/** Settings' pages for this viewer, each said as a page of Settings. */
function settingsPages(
  role: NavAudience,
  viewAs: ViewAs["viewAs"],
  words: HostPageWords
): CommandBarPage[] {
  return settingsFor(role, viewAs).flatMap((group) =>
    group.pages.map((page) => ({
      id: `settings:${page.id}`,
      title: words.settingsPage(page),
      path: page.href,
      subtitle: words.settings,
      keywords: [words.settings, words.settingsGroup(group)],
    }))
  );
}

/** The section a page belongs to, through the page it is folded into. */
function sectionOfPage(
  item: NavItem,
  role: NavAudience,
  table: readonly NavItem[]
): NavSection | null {
  const own = NAV_SECTIONS.find(
    (s) =>
      sectionFor(s, role) !== null &&
      (s.landing === item.id ||
        sectionPagesFor(s, role).some((p) => p.id === item.id))
  );
  if (own || !item.within) return own ?? null;
  const parent = table.find((i) => i.id === item.within);
  return parent ? sectionOfPage(parent, role, table) : null;
}

/**
 * The nav table's pages this viewer may see that nothing above listed
 * (`listed`: the paths). Each says where it belongs: Settings for a part of
 * one of its pages, else its section in the menu when it has one.
 */
function unlistedPages(
  role: NavAudience,
  viewAs: ViewAs["viewAs"],
  words: HostPageWords,
  table: readonly NavItem[],
  listed: ReadonlySet<string>
): CommandBarPage[] {
  const settings = settingsFor(role, viewAs).flatMap((g) => g.pages);
  return table.flatMap((item) => {
    if (listed.has(item.href) || !navVisibleTo(item, role)) return [];
    const inSettings = activeSettingsPage(item.href);
    const page = settings.find((p) => p.id === inSettings);
    const section = page ? null : sectionOfPage(item, role, table);
    const place = page
      ? {
          subtitle: words.settings,
          keywords: [words.settings, words.settingsPage(page)],
        }
      : section
        ? {
            subtitle: words.section(section),
            keywords: [words.section(section)],
          }
        : {};
    return [
      {
        id: `page:${item.id}`,
        title: words.page(item),
        path: item.href,
        ...place,
      },
    ];
  });
}

/**
 * The pages this viewer may open from here, in order: the scope's first,
 * then the sidebar's, Settings', and the rest of the nav table, each path
 * once.
 */
export function hostPages({
  role,
  viewAs,
  scope,
  words,
  nav = navFor,
  table = NAV_ITEMS,
}: HostPagesInput): CommandBarPage[] {
  const listed = [
    ...nav(role).flatMap((g) =>
      g.sections.flatMap((v) => sectionPages(v, words, "", null))
    ),
    ...settingsPages(role, viewAs, words),
  ];
  const all = [
    ...(scope ? scopePages(scope, role, words) : []),
    ...listed,
    ...unlistedPages(
      role,
      viewAs,
      words,
      table,
      new Set(listed.map((p) => p.path))
    ),
  ];
  const seen = new Set<string>();
  return all.filter((p) => {
    if (seen.has(p.path) || !mayOpenPath(p.path, role)) return false;
    seen.add(p.path);
    return true;
  });
}

/** The scope of the bar's page: its project, else its space, else none. */
export function hostPagesScope(page: {
  workspaceId: string | null;
  projectId: string | null;
}): SpaceNavScope | null {
  if (page.projectId) return { kind: "project", id: page.projectId };
  if (page.workspaceId) return { kind: "workspace", id: page.workspaceId };
  return null;
}
