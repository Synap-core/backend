/**
 * Views and boards: what the tab shows, from `views.adminList` and
 * `renderers.status`. Pure, so the rules are tested without React.
 *
 * "Drawn here" is the ONE renderer resolution pod admin already runs for
 * `/open/view/:id` (`resolveForPodAdmin`, fed by the installed bundle): a row
 * is drawn when the resolution picks a frame cell this pod runs. Never a
 * hard-coded list of layouts: a bundle that learns a layout draws it here the
 * day it is installed.
 *
 * The row mark, the Drawn filter and the "opens only in the app" count are
 * ONE function (`drawsViewHere`) of the same two inputs, the layout and the
 * bound renderer (`config.render`): the count and the filter read them from
 * the pod-wide `layoutCounts` (no row download), the filter sends the pairs
 * back as `layouts`. A status read that failed answers `null` ("not known"),
 * never "0 undrawn".
 */

import {
  bundleFallback,
  couldDrawHere,
  resolveForPodAdmin,
  type RenderersStatus,
} from "../../../../_lib/object/content/use-object-renderer";
import type { DisplayWhere } from "../../_lib/console/display-where";

/** A row of `views.adminList`. */
export interface AdminViewRow {
  id: string;
  name: string | null;
  type: string;
  workspaceId: string | null;
  workspaceName: string | null;
  updatedAt: Date | string | null;
  render: unknown;
}

export interface TypeCount {
  type: string;
  count: number;
}

/** A layout and its bound renderer (`null` = none): what decides where a view is drawn. */
export interface LayoutKey {
  type: string;
  render: unknown;
}

/** `views.adminList` layoutCounts: the pod's views per layout and bound renderer. */
export interface LayoutCount extends LayoutKey {
  count: number;
}

/** The "Drawn here" filter's values. */
export type DrawnFilter = "yes" | "no";

export const DRAWN_PARAM = "drawn";

export function readDrawnFilter(value: string | null): DrawnFilter | null {
  return value === "yes" || value === "no" ? value : null;
}

/**
 * Whether the installed renderers draw this view in pod admin: the row mark,
 * the Drawn filter and the undrawn count all ask this, never a layout alone.
 */
export function drawsViewHere(
  status: RenderersStatus,
  view: { id?: string; type: string; render?: unknown }
): boolean {
  const subject = {
    kind: "view" as const,
    viewId: view.id ?? "",
    viewType: view.type.trim(),
    ...(view.render != null ? { render: view.render } : {}),
  };
  if (!couldDrawHere(status, subject)) return false;
  const resolution = resolveForPodAdmin({
    subject,
    installed: status.installed,
    localFallback: bundleFallback(status, subject),
  });
  if (resolution.kind !== "cell") return false;
  const key = resolution.ref.cellKey;
  return status.installed.some((c) => c.key === key && c.runtime === "frame");
}

export interface UndrawnSummary {
  /** Views in a layout this console does not draw. */
  count: number;
  /** Those layouts, most views first. */
  layouts: TypeCount[];
}

/** The pod's views this console does not draw, per layout. */
export function undrawnSummary(
  status: RenderersStatus,
  layoutCounts: readonly LayoutCount[]
): UndrawnSummary {
  const perType = new Map<string, number>();
  for (const c of layoutCounts)
    if (c.count > 0 && !drawsViewHere(status, c))
      perType.set(c.type, (perType.get(c.type) ?? 0) + c.count);
  const layouts = [...perType]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  return { count: layouts.reduce((n, c) => n + c.count, 0), layouts };
}

/**
 * What to send for the Type and Drawn filters together: `types` (the Type
 * filter alone), or `layouts` (the pairs the Drawn filter keeps; `[]` =
 * nothing can match, the page reads nothing). `{}` = no filter.
 */
export function viewsFilter(input: {
  type: string | null;
  drawn: DrawnFilter | null;
  status: RenderersStatus | null;
  layoutCounts: readonly LayoutCount[] | null;
}): { types?: string[]; layouts?: LayoutKey[] } {
  const { type, drawn, status, layoutCounts } = input;
  // Without the renderers' answer the Drawn filter cannot be applied.
  if (!drawn || !status || !layoutCounts) return type ? { types: [type] } : {};
  return {
    layouts: layoutCounts
      .filter(
        (c) =>
          c.count > 0 &&
          (type === null || c.type === type) &&
          drawsViewHere(status, c) === (drawn === "yes")
      )
      .map(({ type: t, render }) => ({ type: t, render })),
  };
}

/** The layouts in the Type filter, most views first. */
export function layoutOptions(typeCounts: readonly TypeCount[]): TypeCount[] {
  return [...typeCounts]
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
}

/** How many of a member's views one read holds. */
export const MEMBER_VIEWS_READ = 500;

/**
 * What `views.list` is asked for a member, from where the page stands; null =
 * ask nothing (a project whose spaces are unread, or that has none: an empty
 * `workspaceIds` would list every view).
 */
export function memberViewsInput(where: DisplayWhere) {
  const limit = MEMBER_VIEWS_READ;
  switch (where.kind) {
    case "all":
      return { limit };
    case "pod-wide":
      return { limit, workspaceId: null };
    case "space":
      return { limit, workspaceId: where.id };
    case "project":
      return Array.isArray(where.spaces) && where.spaces.length > 0
        ? { limit, workspaceIds: [...(where.spaces as readonly string[])] }
        : null;
  }
}

/** The census and the renderers, as the tab's one line reads them. */
export type UndrawnRead =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "ready"; summary: UndrawnSummary };
