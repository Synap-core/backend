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
 * its Settings, and Views, Building blocks, Data and Engine opened inside it,
 * `scopedSectionView`). Its chats, goals and spaces are objects the cell
 * finds itself, not pages.
 *
 * The sidebar does not list every page of the nav table (`NAV_ITEMS`): a
 * page folded into another (History, Who can do what, Limits) and the
 * person's Settings have no row. The bar finds those too, after the
 * sidebar's, from the same table (`unlistedPages`), so "every page" is the
 * table and never a second list.
 *
 * Who sees a page is decided as the sidebar decides it (`role`: the console
 * the viewer is shown, `opens`: what the route policy lets them open), and
 * the route policy is asked again for every path (`routeAccess`): a member
 * is never handed a page that bounces them. A scope's Home is a member's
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
  navFor,
  navSection,
  navVisibleTo,
  objectHrefFor,
  sectionFor,
  type NavAudience,
  type NavGroupView,
  type NavItem,
  type NavSection,
  type NavSectionView,
} from "../../../lib/console-nav";
import { routeAccess } from "../../../lib/route-policy";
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
  /** A scope's own row: its Home, its Settings (the scope sidebar's words). */
  scopeRow: (row: "home" | "settings") => string;
  /** The scope's noun, "Space" or "Project" (the vocabulary door). */
  scope: (kind: SpaceNavScope["kind"]) => string;
}

export interface HostPagesInput {
  /** The console the viewer is shown. */
  role: NavAudience;
  /** What the route policy lets them open (`useConsoleGate`). */
  opens: NavAudience;
  /** The space or project the page is in; null on a pod-wide page. */
  scope: SpaceNavScope | null;
  words: HostPageWords;
  /** The pod's nav for this viewer; `navFor` (a seam for the tests). */
  nav?: (role: NavAudience, opens: NavAudience) => NavGroupView[];
  /** Every page the nav table names; `NAV_ITEMS` (a seam for the tests). */
  table?: readonly NavItem[];
}

/** Whether the route policy lets a viewer who opens `opens` open this path. */
export function mayOpenPath(path: string, opens: NavAudience): boolean {
  if (opens === "admin") return true;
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
  // A section with no page of its own opens its first page (Display opens
  // Views): the page's entry, which already carries the section's name as
  // its subtitle and keyword, stands for both. Kept apart, the bar's one
  // entry per path would hide "Views" behind "Display".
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

/** The scope's own pages: its Home, its Views, Building blocks, Data and Engine, its Settings. */
function scopePages(
  scope: SpaceNavScope,
  role: NavAudience,
  opens: NavAudience,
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
          ? objectHrefFor(opens, href, scope.kind, scope.id)
          : href,
      subtitle: where,
      keywords: [where],
    };
  };
  const sections = nav.sections
    .map((r) => (r.target.kind === "section" ? r.target.section : null))
    .filter((id): id is NonNullable<typeof id> => id !== null)
    .map((id) => sectionFor(navSection(id), role, opens))
    .filter((v): v is NavSectionView => v !== null)
    .map((v) => scopedSectionView(scope, v));
  return [
    own(nav.home, "home"),
    ...sections.flatMap((v) => sectionPages(v, words, "scope:", where)),
    ...(nav.settings ? [own(nav.settings, "settings")] : []),
  ];
}

/** The section a page belongs to, through the page it is folded into. */
function sectionOfPage(
  item: NavItem,
  table: readonly NavItem[]
): NavSection | null {
  const own = NAV_SECTIONS.find(
    (s) => s.landing === item.id || (s.pages as string[]).includes(item.id)
  );
  if (own || !item.within) return own ?? null;
  const parent = table.find((i) => i.id === item.within);
  return parent ? sectionOfPage(parent, table) : null;
}

/**
 * The nav table's pages this viewer may see and the sidebar has no row for
 * (`listed`: its paths). Only those are named: a section's own page (Home) is
 * named by its section and has no page word. A member's console hides whole sections
 * (`memberMenu: false`): their folded pages stay hidden with them.
 */
function unlistedPages(
  role: NavAudience,
  opens: NavAudience,
  words: HostPageWords,
  table: readonly NavItem[],
  listed: ReadonlySet<string>
): CommandBarPage[] {
  return table.flatMap((item) => {
    if (listed.has(item.href) || !navVisibleTo(item, opens)) return [];
    const section = sectionOfPage(item, table);
    if (role === "member" && section?.memberMenu === false) return [];
    const name = section ? words.section(section) : null;
    return [
      {
        id: `page:${item.id}`,
        title: words.page(item),
        path: item.href,
        ...(name ? { subtitle: name, keywords: [name] } : {}),
      },
    ];
  });
}

/**
 * The pages this viewer may open from here, in order: the scope's first,
 * then the sidebar's, then the nav table's pages with no row, each path once.
 */
export function hostPages({
  role,
  opens,
  scope,
  words,
  nav = navFor,
  table = NAV_ITEMS,
}: HostPagesInput): CommandBarPage[] {
  const pod = nav(role, opens).flatMap((g) =>
    g.sections.flatMap((v) => sectionPages(v, words, "", null))
  );
  const all = [
    ...(scope ? scopePages(scope, role, opens, words) : []),
    ...pod,
    ...unlistedPages(
      role,
      opens,
      words,
      table,
      new Set(pod.map((p) => p.path))
    ),
  ];
  const seen = new Set<string>();
  return all.filter((p) => {
    if (seen.has(p.path) || !mayOpenPath(p.path, opens)) return false;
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
