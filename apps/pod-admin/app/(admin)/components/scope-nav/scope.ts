/**
 * Which scope the console's sidebar belongs to, and where its rows lead
 * (plan c3968cb8 S2). Pure: the shell reads the location, these answer.
 *
 * A space's app IS `/workspaces/<id>` and a project's IS `/projects/<id>`:
 * on those pages the side nav is the scope's own (`spaceNav`). A row that
 * opens a console page inside the scope (Data, Interfaces, Engine, and the
 * lists their panels open) carries `?scope=workspace:<id>`, so the sidebar
 * stays the space's there too, and the page reads the same parameter as
 * its filter (decision 573c6a88: Data and Engine filtered to the scope);
 * any other page draws the pod's nav again. A bare `?space=` is a list's
 * FILTER (Processes, Entities, Documents) and never turns the console into
 * that space.
 *
 * Doors to objects (views, documents, goals, chats) open their `/open`
 * pages (decision fca43968): those have their own frame.
 */
import {
  SPACE_NAV_SECTIONS,
  type SpaceNav,
  type SpaceNavRow,
  type SpaceNavScope,
  type SpaceNavSection,
  type SpaceNavTarget,
} from "@synap-core/types/space-nav";
import {
  activeSectionId,
  type NavItem,
  type NavSectionView,
} from "../../../../lib/console-nav";
import { isOwnSpaceUpdatePath } from "../../../../lib/route-policy";
import { blocksLandingHref } from "../../display/_lib/display-tabs";
import { projectGoalHref, projectSpaceHref } from "../../../_lib/lens/hrefs";
import { spaceTabShown } from "../../workspaces/[id]/_lib/space-tabs";

export const SCOPE_PARAM = "scope";

const UUIDISH = /^[0-9a-f-]{8,64}$/i;

function segmentScope(pathname: string): SpaceNavScope | null {
  // Its reader is the space's owner, who may not read the admin's space app.
  if (isOwnSpaceUpdatePath(pathname)) return null;
  const match = /^\/(workspaces|projects)\/([^/?#]+)/.exec(pathname);
  if (!match) return null;
  const id = decodeURIComponent(match[2]);
  if (!UUIDISH.test(id)) return null;
  return { kind: match[1] === "workspaces" ? "workspace" : "project", id };
}

function paramScope(raw: string | null): SpaceNavScope | null {
  if (!raw) return null;
  const at = raw.indexOf(":");
  if (at < 0) return null;
  const kind = raw.slice(0, at);
  const id = raw.slice(at + 1);
  if ((kind !== "workspace" && kind !== "project") || !UUIDISH.test(id))
    return null;
  return { kind, id };
}

/** The scope the sidebar draws, or null for the pod's own nav. */
export function scopeOf(
  pathname: string,
  search: URLSearchParams | null
): SpaceNavScope | null {
  return segmentScope(pathname) ?? paramScope(search?.get(SCOPE_PARAM) ?? null);
}

/**
 * The place the TOP BAR names (the lens header, design note 39964291): the
 * project and the space you are in, which `scopeOf` (one scope, for the
 * sidebar) cannot say at once. A space seen through a project is BOTH; a goal
 * is its project only (the goal is the page's own object, never the bar's);
 * a console page opened inside a scope (`?scope=`) reads as that scope. Null
 * is the pod. Pure.
 */
export interface Lens {
  projectId: string | null;
  spaceId: string | null;
}

const PAIR = /^\/projects\/([^/?#]+)\/spaces\/([^/?#]+)/;

export function lensOf(
  pathname: string,
  search: URLSearchParams | null = null
): Lens | null {
  const pair = PAIR.exec(pathname);
  if (pair) {
    const projectId = decodeURIComponent(pair[1]);
    const spaceId = decodeURIComponent(pair[2]);
    if (UUIDISH.test(projectId) && UUIDISH.test(spaceId))
      return { projectId, spaceId };
  }
  const scope = scopeOf(pathname, search);
  if (!scope) return null;
  return scope.kind === "project"
    ? { projectId: scope.id, spaceId: null }
    : { projectId: null, spaceId: scope.id };
}

/** `?scope=` value for a scope. */
export function scopeParam(scope: SpaceNavScope): string {
  return `${scope.kind}:${scope.id}`;
}

function withScope(
  path: string,
  scope: SpaceNavScope,
  params: Record<string, string> = {}
): string {
  const q = new URLSearchParams(params);
  q.set(SCOPE_PARAM, scopeParam(scope));
  return `${path}?${q.toString()}`;
}

const enc = encodeURIComponent;

/**
 * The section a console path belongs to, or null: the pod sidebar's own
 * answer (`activeSectionId`, console-nav), kept to the sections a scope
 * opens. Never a second list of paths: a page moved in the console's table
 * lights the same section here.
 */
export function sectionOfPath(pathname: string): SpaceNavSection | null {
  const id = activeSectionId(pathname);
  return (SPACE_NAV_SECTIONS as readonly string[]).includes(id ?? "")
    ? (id as SpaceNavSection)
    : null;
}

/**
 * A section's page inside a scope. Data, Engine and Interfaces read the scope
 * itself (`?scope=`; Views and Building blocks through `display-where.ts`,
 * for a space and a project alike). A space also sets their Space chip
 * (`?space=`), so a link written before the scope was read lands filtered
 * too.
 */
export function sectionHref(
  scope: SpaceNavScope,
  section: SpaceNavSection
): string {
  if (section === "interfaces") {
    // Inside a scope it opens on Views, filtered to it: the section's own
    // page is the whole pod's.
    return withScope("/views", scope, spaceParam(scope));
  }
  return withScope(`/${section}`, scope);
}

const spaceParam = (scope: SpaceNavScope): Record<string, string> =>
  scope.kind === "workspace" ? { space: scope.id } : {};

/**
 * One page of the pod sidebar's list (console-nav `NavItem`), opened inside
 * the scope: the scope rides along (`?scope=`, so the scope's sidebar
 * stays), and a page whose list filters by space (`spaceFilter`) opens
 * filtered to a space. Views and Building blocks read the scope itself, a
 * project's included (`display-where.ts`), and Views also takes the space
 * chip; another list a project cannot filter opens whole with the project's
 * sidebar kept. Building blocks opens its first part directly:
 * `/building-blocks` redirects and would drop the query.
 */
export function scopedPageHref(scope: SpaceNavScope, page: NavItem): string {
  const path = page.id === "buildingBlocks" ? blocksLandingHref() : page.href;
  return withScope(
    path,
    scope,
    page.spaceFilter || page.id === "views" ? spaceParam(scope) : {}
  );
}

/**
 * The pod sidebar's section (`sectionFor` in console-nav: its row, the
 * pages its arrow lists, who sees them) with every door opened inside the
 * scope. The SAME view the pod's sidebar draws, so both list the same
 * pages in the same order; only where they lead changes.
 */
export function scopedSectionView(
  scope: SpaceNavScope,
  view: NavSectionView
): NavSectionView {
  const section = view.section.id as SpaceNavSection;
  // The section's own page (Data, Engine, Interfaces' Views) reads the
  // scope itself; a viewer sent to a page of the list instead goes there.
  const ownPage = view.href === view.section.href;
  const landing = view.pages.find((p) => p.href === view.href);
  return {
    section: view.section,
    href: ownPage
      ? sectionHref(scope, section)
      : landing
        ? scopedPageHref(scope, landing)
        : withScope(view.href, scope),
    pages: view.pages.map((p) => ({ ...p, href: scopedPageHref(scope, p) })),
  };
}

/** Where a row of the scope's nav leads, in pod admin. */
export function scopeHref(
  scope: SpaceNavScope,
  target: SpaceNavTarget
): string {
  const home =
    scope.kind === "workspace"
      ? `/workspaces/${enc(scope.id)}`
      : `/projects/${enc(scope.id)}`;
  switch (target.kind) {
    case "home":
      return home;
    case "settings":
      return `${home}?tab=overview`;
    case "section":
      return sectionHref(scope, target.section);
    case "goal":
      // Inside a project a goal opens in the project (design note 94361622
      // §6); a space has no goals of its own, its row keeps the outside page.
      return scope.kind === "project"
        ? projectGoalHref(scope.id, target.id)
        : `/open/track/${enc(target.id)}`;
    case "map":
      return `${home}/map`;
    case "history":
      return `${home}/history`;
    case "chat":
      return `/open/channel/${enc(target.id)}`;
    case "space":
      // A space opened from a project stays in the project (founder, 21 Dec
      // 2026): the project's part of that space. A plain /workspaces/<id>
      // stays the whole space.
      return scope.kind === "project"
        ? projectSpaceHref(scope.id, target.id)
        : `/workspaces/${enc(target.id)}`;
  }
}

/**
 * The object a row of the scope's nav opens BESIDE the page first (side
 * panel first, founder 16 Dec 2026): a chat is a conversation; every other
 * row leads to its page (`scopeHref`).
 */
export function scopeBesideObject(
  target: SpaceNavTarget
): { kind: "channel"; id: string } | null {
  return target.kind === "chat" ? { kind: "channel", id: target.id } : null;
}

/**
 * A project's goals as a map (`/projects/<id>/goals`, the work map): where
 * the Goals heading of its sidebar leads. A space has no such page: null.
 */
export function scopeGoalsHref(scope: SpaceNavScope): string | null {
  return scope.kind === "project" ? `/projects/${enc(scope.id)}/goals` : null;
}

/** Every row the nav draws. */
export function navRows(nav: SpaceNav): SpaceNavRow[] {
  const rows: SpaceNavRow[] = [nav.home, ...(nav.underHome ?? [])];
  for (const g of nav.before) rows.push(...g.rows);
  rows.push(...nav.sections);
  for (const g of nav.after) rows.push(...g.rows);
  if (nav.settings) rows.push(nav.settings);
  return rows;
}

/**
 * The ONE row that marks where you are. On the scope's page Home is its
 * Home tab and Settings any other tab (Overview, Extensions; the old
 * Members, API keys and Governance tabs are doors now); inside the scope, a
 * console page lights its section (the Processes list lights Engine,
 * Entities lights Data).
 */
export function activeRowKey(
  nav: SpaceNav,
  pathname: string,
  search: URLSearchParams | null
): string | null {
  const home = scopeHref(nav.scope, { kind: "home" });
  if (pathname === home) {
    // A settings tab the page has: an old `?tab=map` (or any tab no one
    // has) shows the Home, so Home is the row lit.
    const onSettingsTab = spaceTabShown(search?.get("tab")) !== "home";
    return onSettingsTab && nav.settings ? nav.settings.key : nav.home.key;
  }
  const section = sectionOfPath(pathname);
  if (section) {
    return (
      nav.sections.find(
        (r) => r.target.kind === "section" && r.target.section === section
      )?.key ?? null
    );
  }
  for (const row of navRows(nav)) {
    if (scopeHref(nav.scope, row.target).split("?")[0] === pathname)
      return row.key;
  }
  return null;
}
