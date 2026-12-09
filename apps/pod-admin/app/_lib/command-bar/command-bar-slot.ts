/**
 * Which bar ⌘K opens, pure (`resolved-command-bar.tsx` runs it): the
 * command bar is a host slot of the one resolution (frame contract 22,
 * `HOST_SLOTS` of `@synap-core/types/renderer-resolution`). A bound bar cell
 * of the space, the project or the person, else the bundle's
 * `defaults["command-bar"]` cell, opens in pod admin's warm overlay frame;
 * otherwise, or while that cell is not ready, or when it failed, pod admin's
 * own bar (`SearchModal`).
 */

import type { CommandBarContext } from "@synap-core/types/cell-bridge";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";
import { scopeOf } from "../../(admin)/components/scope-nav/scope";
import type { ObjectRendererState } from "../object/content/use-object-renderer";

/** The subject the one resolution answers for the bar. */
export const COMMAND_BAR_SUBJECT: RendererSubject = {
  kind: "host-slot",
  slot: "command-bar",
};

/** What the resolution made of the bar. */
export type CommandBarSlot =
  /** Not answered yet: ⌘K opens pod admin's own bar meanwhile. */
  | { kind: "loading" }
  /** A cell draws it: mounted warm, opened by ⌘K once it is ready. */
  | { kind: "cell"; cellKey: string }
  /** Pod admin's own bar. */
  | { kind: "builtin" };

/**
 * The resolution's state → the bar. A failed status read is pod admin's own
 * bar (a bar always opens); a cell only when the resolution named one by its
 * key. `none` (no bundle bar, nothing bound) is the built-in.
 */
export function commandBarSlotOf(state: ObjectRendererState): CommandBarSlot {
  if (state.state === "loading") return { kind: "loading" };
  if (state.state === "failed") return { kind: "builtin" };
  const r = state.resolution;
  if (r.kind === "cell" && typeof r.ref.cellKey === "string" && r.ref.cellKey)
    return { kind: "cell", cellKey: r.ref.cellKey };
  return { kind: "builtin" };
}

const OPEN_PAGE = /^\/open\/([^/?#]+)\/([^/?#]+)/;

/**
 * The page the person is on, as the bar's cell is told when it opens: the
 * space or project of a scope page (`scopeOf`: `/workspaces/<id>`,
 * `/projects/<id>`, `?scope=`), and the object an `/open/<kind>/<id>` page
 * shows.
 */
export function commandBarContextOf(
  pathname: string,
  search: URLSearchParams | null
): CommandBarContext {
  const scope = scopeOf(pathname, search);
  const open = OPEN_PAGE.exec(pathname);
  return {
    workspaceId: scope?.kind === "workspace" ? scope.id : null,
    projectId: scope?.kind === "project" ? scope.id : null,
    anchor: open
      ? {
          kind: decodeURIComponent(open[1]!),
          id: decodeURIComponent(open[2]!),
        }
      : null,
  };
}

/**
 * Which bar THIS opening shows, decided once when it opens and kept until it
 * closes: the cell only when it was ready at ⌘K (it never waits for a boot),
 * pod admin's bar otherwise. A cell that fails while it is open hands over to
 * pod admin's bar; one that becomes ready while pod admin's bar is open does
 * not take it over.
 */
export function barForOpening(input: {
  isOpen: boolean;
  cellReady: boolean;
  cellFailed: boolean;
  current: "cell" | "builtin" | null;
}): "cell" | "builtin" | null {
  if (!input.isOpen) return null;
  if (input.current === "cell" && input.cellFailed) return "builtin";
  if (input.current) return input.current;
  return input.cellReady && !input.cellFailed ? "cell" : "builtin";
}
