/**
 * Which scope the console's sidebar belongs to, and where its rows lead
 * (plan c3968cb8 S2). Pure: the shell reads the location, these answer.
 *
 * A space's app IS `/workspaces/<id>` and a project's IS `/projects/<id>`:
 * on those pages the side nav is the scope's own (`spaceNav`). A row that
 * opens a console page inside the scope (a kind's records, a process)
 * carries `?scope=workspace:<id>`, so the sidebar stays the space's there
 * too; any other page draws the pod's nav again. The scope has its own
 * parameter, never `?space=`: that one is a FILTER on pages like Processes,
 * and filtering a list by space must not turn the console into that space.
 *
 * Doors to objects (views, documents, goals, chats) open their `/open`
 * pages (decision fca43968): those have their own frame.
 */
import type {
  SpaceNav,
  SpaceNavRow,
  SpaceNavScope,
  SpaceNavTarget,
} from "@synap-core/types/space-nav";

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
    case "add-kind":
      return withScope("/kinds", scope);
    case "kind":
      return withScope("/entities", scope, {
        space: scope.id,
        kind: target.profileSlug,
      });
    case "all-kinds":
      return withScope("/entities", scope, { space: scope.id });
    case "process":
      return withScope(`/processes/${enc(target.id)}`, scope);
    case "all-processes":
      return withScope("/processes", scope, { space: scope.id });
    case "view":
      return `/open/view/${enc(target.id)}`;
    case "document":
      return `/open/document/${enc(target.id)}`;
    case "goal":
      return `/open/track/${enc(target.id)}`;
    case "chat":
      return `/open/channel/${enc(target.id)}`;
    case "space":
      return `/workspaces/${enc(target.id)}`;
  }
}

/** Every row the nav draws, nested ones included. */
export function navRows(nav: SpaceNav): SpaceNavRow[] {
  const rows: SpaceNavRow[] = [nav.home];
  for (const g of nav.groups)
    for (const r of g.rows) rows.push(r, ...(r.children ?? []));
  if (nav.settings) rows.push(nav.settings);
  if (nav.invite) rows.push(nav.invite);
  return rows;
}

/**
 * The ONE row that marks where you are: the row whose href's path is the
 * current path and whose parameters (the scope's aside) all hold, the most
 * specific first. On the space's page Home is the map and Settings any
 * other tab (Members, API keys, Connections, Governance).
 */
export function activeRowKey(
  nav: SpaceNav,
  pathname: string,
  search: URLSearchParams | null
): string | null {
  let best: { key: string; score: number } | null = null;
  for (const row of navRows(nav)) {
    const href = scopeHref(nav.scope, row.target);
    const [path, query = ""] = href.split("?");
    if (path !== pathname) continue;
    const want = new URLSearchParams(query);
    want.delete(SCOPE_PARAM);
    let holds = true;
    let score = 0;
    for (const [k, v] of want) {
      if (search?.get(k) !== v) holds = false;
      score += 1;
    }
    // The space's page: Home is its Home tab and its map; every other tab
    // is Settings.
    const tab = search?.get("tab");
    const onSettingsTab = Boolean(tab && tab !== "map" && tab !== "home");
    if (row.target.kind === "home" && onSettingsTab) holds = false;
    if (row.target.kind === "settings") holds = onSettingsTab;
    if (holds && (!best || score > best.score)) best = { key: row.key, score };
  }
  return best?.key ?? null;
}
