/**
 * Display › Views and boards: what the tab shows, from `views.adminList` and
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

/** "whiteboard 19, graph 11, sheet 9", with "N more" past `max`. */
export function layoutsLine(
  layouts: readonly TypeCount[],
  label: (type: string) => string,
  more: (n: number) => string,
  max = 5
): string {
  const shown = layouts
    .slice(0, max)
    .map((c) => `${label(c.type).toLowerCase()} ${c.count}`);
  const rest = layouts.slice(max).reduce((n, c) => n + c.count, 0);
  return rest > 0 ? [...shown, more(rest)].join(", ") : shown.join(", ");
}

/** The census and the renderers, as the attention source reads them. */
export type UndrawnRead =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "ready"; summary: UndrawnSummary };

export interface ViewsAttention {
  key: string;
  tone: "stale" | "unknown";
  text: string;
  mark: string;
}

/**
 * The Views tab's "Needs attention" items: one when views open only in the
 * app, one when it could not be checked (a failed read is never "nothing"),
 * none while loading or when every view is drawn here.
 */
export function viewsAttention(
  read: UndrawnRead,
  words: {
    undrawn: (n: number) => string;
    undrawnMark: string;
    unchecked: string;
    uncheckedMark: string;
  }
): ViewsAttention[] {
  if (read.state === "failed")
    return [
      {
        key: "views.undrawn-unchecked",
        tone: "unknown",
        text: words.unchecked,
        mark: words.uncheckedMark,
      },
    ];
  if (read.state === "loading" || read.summary.count === 0) return [];
  return [
    {
      key: "views.undrawn",
      tone: "stale",
      text: words.undrawn(read.summary.count),
      mark: words.undrawnMark,
    },
  ];
}
