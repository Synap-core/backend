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
 * The layouts this console cannot draw (and how many views that leaves) are
 * read from the pod-wide `typeCounts`, so the count needs no row download. A
 * status read that failed answers `null` ("not known"), never "0 undrawn".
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

/** The "Drawn here" filter's values. */
export type DrawnFilter = "yes" | "no";

export const DRAWN_PARAM = "drawn";

export function readDrawnFilter(value: string | null): DrawnFilter | null {
  return value === "yes" || value === "no" ? value : null;
}

/** Whether the installed renderers draw this view in pod admin. */
export function drawsViewHere(
  status: RenderersStatus,
  view: { id: string; type: string; render?: unknown }
): boolean {
  const subject = {
    kind: "view" as const,
    viewId: view.id,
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

/** Whether a layout, as such, is drawn here (a view with no own renderer). */
export function drawsLayoutHere(
  status: RenderersStatus,
  type: string
): boolean {
  return drawsViewHere(status, { id: "", type });
}

export interface UndrawnSummary {
  /** Views in a layout this console does not draw. */
  count: number;
  /** Those layouts, most views first. */
  layouts: TypeCount[];
}

/** The pod's views in layouts this console does not draw. */
export function undrawnSummary(
  status: RenderersStatus,
  typeCounts: readonly TypeCount[]
): UndrawnSummary {
  const layouts = typeCounts
    .filter((c) => c.count > 0 && !drawsLayoutHere(status, c.type))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  return { count: layouts.reduce((n, c) => n + c.count, 0), layouts };
}

/**
 * The `types` to send for the Type and Drawn filters together. `undefined` =
 * no type filter; `[]` = nothing can match (the page reads nothing).
 */
export function typesFilter(input: {
  type: string | null;
  drawn: DrawnFilter | null;
  status: RenderersStatus | null;
  typeCounts: readonly TypeCount[] | null;
}): string[] | undefined {
  const { type, drawn, status, typeCounts } = input;
  // Without the renderers' answer the Drawn filter cannot be applied.
  if (!drawn || !status || !typeCounts) return type ? [type] : undefined;
  const present = type ? [type] : typeCounts.map((c) => c.type);
  return present.filter(
    (t) => drawsLayoutHere(status, t) === (drawn === "yes")
  );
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
