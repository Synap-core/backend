/**
 * Which scope the console's sidebar belongs to, and where its rows lead
 * (plan c3968cb8 S2). Pure: the shell reads the location, these answer.
 *
 * A space's app IS `/workspaces/<id>` and a project's IS `/projects/<id>`:
 * on those pages the side nav is the scope's own (`spaceNav`). A row that
 * opens a console page inside the scope (Display, Data, Engine, and the
 * lists their panels open) carries `?scope=workspace:<id>`, so the sidebar
 * stays the space's there too, and the page reads the same parameter as
 * its filter (decision 573c6a88: Data and Engine filtered to the scope);
 * any other page draws the pod's nav again. A bare `?space=` is a list's
 * FILTER (Processes, Entities, Display) and never turns the console into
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
import { defaultDisplayTabHref } from "../../display/_lib/display-tabs";

export const SCOPE_PARAM = "scope";

const UUIDISH = /^[0-9a-f-]{8,64}$/i;

function segmentScope(pathname: string): SpaceNavScope | null {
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

/** The pod section each console page belongs to, for the scope's sidebar. */
const SECTION_PATHS: Readonly<Record<SpaceNavSection, readonly string[]>> = {
  display: ["/display"],
  data: ["/data", "/entities", "/kinds"],
  engine: ["/engine", "/processes", "/automations", "/tools"],
};

/** The section a console path belongs to, or null. */
export function sectionOfPath(pathname: string): SpaceNavSection | null {
  for (const section of SPACE_NAV_SECTIONS) {
    if (
      SECTION_PATHS[section].some(
        (p) => pathname === p || pathname.startsWith(`${p}/`)
      )
    )
      return section;
  }
  return null;
}

/**
 * A section's page inside a scope. Data and Engine read the scope itself
 * (`?scope=`). Display filters its lists by space (`?space=`, its shared
 * filter): a space opens it filtered; a project, which Display cannot
 * filter by yet, opens it whole with the project's sidebar kept.
 */
export function sectionHref(
  scope: SpaceNavScope,
  section: SpaceNavSection
): string {
  if (section === "display") {
    // Display's first section, directly: `/display` redirects and would
    // drop the query.
    return withScope(
      defaultDisplayTabHref(),
      scope,
      scope.kind === "workspace" ? { space: scope.id } : {}
    );
  }
  return withScope(`/${section}`, scope);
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
      return `/open/track/${enc(target.id)}`;
    case "chat":
      return `/open/channel/${enc(target.id)}`;
    case "space":
      return `/workspaces/${enc(target.id)}`;
  }
}

/** Every row the nav draws. */
export function navRows(nav: SpaceNav): SpaceNavRow[] {
  const rows: SpaceNavRow[] = [nav.home];
  for (const g of nav.before) rows.push(...g.rows);
  rows.push(...nav.sections);
  for (const g of nav.after) rows.push(...g.rows);
  if (nav.settings) rows.push(nav.settings);
  return rows;
}

/**
 * The ONE row that marks where you are. On the scope's page Home is its
 * Home tab and Settings any other tab (Members, API keys, Connections,
 * Governance); inside the scope, a console page lights its section (the
 * Processes list lights Engine, Entities lights Data).
 */
export function activeRowKey(
  nav: SpaceNav,
  pathname: string,
  search: URLSearchParams | null
): string | null {
  const home = scopeHref(nav.scope, { kind: "home" });
  if (pathname === home) {
    const tab = search?.get("tab");
    const onSettingsTab = Boolean(tab && tab !== "home");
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

/**
 * Where an old map link lands now that a space's and a project's pages have
 * no Map tab (decision 573c6a88: its job is Data and Engine, filtered to the
 * scope): `?layer=` names the part of the map it focused (the space map's
 * layers, decision 90f67404), `?tab=map` the tab. Its data → Data, its
 * machinery → Engine, its surfaces → Display, the rest (every layer, the
 * outside) → Data. Null when the link is not a map link: the page stays.
 */
export function mapLinkDestination(
  scope: SpaceNavScope,
  layer: string | null,
  tab: string | null
): string | null {
  if (!layer && tab !== "map") return null;
  const section: SpaceNavSection =
    layer === "machinery"
      ? "engine"
      : layer === "surfaces"
        ? "display"
        : "data";
  return sectionHref(scope, section);
}
