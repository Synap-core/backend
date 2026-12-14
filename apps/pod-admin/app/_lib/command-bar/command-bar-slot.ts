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
import {
  frameLensFor,
  type FrameContextState,
} from "../object/content/use-frame-context";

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

/**
 * The slot a resolution held while the next one is read: a ready cell is
 * never dropped for a read that is still pending (a new space's or project's
 * bindings, on its first visit). Dropping it would unmount the warm frame and
 * boot it again, and a ⌘K meanwhile would open pod admin's bar. Only an
 * answer replaces it: another cell, the built-in bar, or a failed read.
 */
export function heldSlot(
  previous: CommandBarSlot | null,
  next: CommandBarSlot
): CommandBarSlot {
  if (next.kind === "loading" && previous && previous.kind !== "loading")
    return previous;
  return next;
}

const OPEN_PAGE = /^\/open\/([^/?#]+)\/([^/?#]+)/;

/**
 * The page the person is on, as the bar's cell is told when it opens: the
 * space or project of a scope page (`scopeOf`: `/workspaces/<id>`,
 * `/projects/<id>`, `?scope=`), and the object an `/open/<kind>/<id>` page
 * shows. A member's space or project page (`/open/workspace/<id>`,
 * `/open/project/<id>`: the same map or Home as the console's) is that scope
 * too.
 */
export function commandBarContextOf(
  pathname: string,
  search: URLSearchParams | null
): CommandBarContext {
  const open = OPEN_PAGE.exec(pathname);
  const anchor = open
    ? {
        kind: decodeURIComponent(open[1]!),
        id: decodeURIComponent(open[2]!),
      }
    : null;
  const scope =
    scopeOf(pathname, search) ??
    (anchor && (anchor.kind === "workspace" || anchor.kind === "project")
      ? scopeOf(`/${anchor.kind}s/${encodeURIComponent(anchor.id)}`, null)
      : null);
  return {
    workspaceId: scope?.kind === "workspace" ? scope.id : null,
    projectId: scope?.kind === "project" ? scope.id : null,
    anchor,
  };
}

/**
 * The bar's scope on a project page: the project, in its own space (a
 * project with no home space: the first space it spans), as every project
 * frame reads and writes (`frameLensFor`). The space is what an action needs
 * to run there (`run_capability`); without it the bar's reads were pod-wide
 * and every action was refused. Until the project's context is read, or when
 * that read failed, the space stays unknown (null): an action then says it
 * needs a space, never a guessed one. Any other page is unchanged: a space is
 * its own scope, and a pod-wide page (the pod's Home) has no space.
 */
export function commandBarScopeOf(
  page: CommandBarContext,
  project: FrameContextState
): CommandBarContext {
  if (!page.projectId || page.workspaceId) return page;
  const lens = frameLensFor(
    { kind: "project", id: page.projectId },
    null,
    project
  );
  return { ...page, workspaceId: lens.workspaceId };
}

/**
 * Which bar THIS opening shows, decided once when it opens and kept until it
 * closes: the cell only when it was ready at ⌘K (it never waits for a boot),
 * pod admin's bar otherwise. A cell that fails while it is open hands over to
 * pod admin's bar; one that becomes ready while pod admin's bar is open does
 * not take it over.
 *
 * An opening that was HANDED words (Home's pill: Enter with what was typed)
 * is pod admin's bar, which opens on them: the cell's open message carries
 * no query (`synap:command-bar` is `{ open, context }`, and a message that
 * gains a field is a frame contract bump, `contract-version.ts`), so the
 * cell would open empty and drop them.
 */
export function barForOpening(input: {
  isOpen: boolean;
  cellReady: boolean;
  cellFailed: boolean;
  /** Words were handed to this opening. */
  handed?: boolean;
  current: "cell" | "builtin" | null;
}): "cell" | "builtin" | null {
  if (!input.isOpen) return null;
  if (input.current === "cell" && input.cellFailed) return "builtin";
  if (input.current) return input.current;
  if (input.handed) return "builtin";
  return input.cellReady && !input.cellFailed ? "cell" : "builtin";
}
