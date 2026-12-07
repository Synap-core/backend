/**
 * What a space's home draws, decided from the pod's one read
 * (`surfaces.spaceHome`, `services/surfaces/space-home.ts`). Pure: the
 * component draws the plan, never decides it.
 *
 * ONE declared home with sections, never a chooser (founder, 7 Dec 2026):
 *   - the template's start page (`layout.primarySurface`) when the space
 *     declares one and it is a cell this pod can run: hosted, whole-space by
 *     default, narrowed by a project the person picks;
 *   - otherwise the main thing the contract derives (the start block's own
 *     `path.main`), over the space map;
 *   - a start page that is not a cell (a view, an app, a url) keeps its
 *     door, over the space map: only a cell reads through the frame door that
 *     takes the project filter.
 * A read that failed is said (`failed`), never folded into "nothing declared".
 */

/**
 * The part of the `surfaces.spaceHome` answer the plan reads (the pod's own
 * type is `SpaceHome`, `services/surfaces/space-home.ts`). The page hands the
 * typed client's answer to `homePlan`, so a drift fails the typecheck.
 */
export interface SpaceHome {
  workspaceId: string;
  startPage: {
    body: string;
    cellKey?: string;
    title: string;
    openUrl: string;
  } | null;
  startPageUnavailable: string | null;
  fallback:
    | { status: "derived"; kind: string; noun: string }
    | { status: "none" }
    | { status: "unavailable"; error: string }
    | null;
  projects: Array<{ id: string; name: string; relation: "home" | "uses" }>;
  projectsOmitted: number;
  projectsUnavailable: string | null;
}

/** The query's state, as the component hands it. */
export interface SpaceHomeRead {
  isLoading: boolean;
  error: { message: string } | null | undefined;
  data: SpaceHome | undefined;
}

export type HomePlan =
  | { state: "loading" }
  | { state: "failed"; error: string }
  /** The declared cell, hosted. */
  | { state: "cell"; cellKey: string; title: string }
  /** A declared start page that is not a cell: its door, over the map. */
  | { state: "door"; title: string; openUrl: string }
  /** No start page; the main thing, derived from the contract. */
  | { state: "derived"; noun: string; kind: string }
  /**
   * No start page and nothing derived: the space map alone. `reason` says why
   * (the space handles no kind with a lifecycle, or the contract could not be
   * read): a quiet line, never a blank.
   */
  | { state: "map"; reason: "no-main" | "unreadable" };

export function homePlan(read: SpaceHomeRead): HomePlan {
  if (read.isLoading) return { state: "loading" };
  if (read.error || !read.data) {
    return {
      state: "failed",
      error: read.error?.message || "The space’s home could not be read.",
    };
  }
  const { startPage, startPageUnavailable, fallback } = read.data;
  if (startPage) {
    if (startPage.body === "cell" && startPage.cellKey) {
      return {
        state: "cell",
        cellKey: startPage.cellKey,
        title: startPage.title,
      };
    }
    return {
      state: "door",
      title: startPage.title,
      openUrl: startPage.openUrl,
    };
  }
  if (startPageUnavailable !== null) {
    return { state: "map", reason: "unreadable" };
  }
  if (fallback?.status === "derived") {
    return { state: "derived", noun: fallback.noun, kind: fallback.kind };
  }
  return {
    state: "map",
    reason: fallback?.status === "unavailable" ? "unreadable" : "no-main",
  };
}

/** The picker's choice from `?project=`: a project of the list, else the whole space. */
export function pickedProject(
  raw: string | null | undefined,
  projects: ReadonlyArray<{ id: string }>
): string | null {
  return raw && projects.some((p) => p.id === raw) ? raw : null;
}

/**
 * The playbooks that start "this project's thing" in a space: active, usable
 * there (the list is already narrowed to the space), and project-scoped (a
 * method running in a project, `playbooks.scope`). None fitting is a fact the
 * empty state says, never a guessed pick.
 */
export function projectStartPlaybooks<
  P extends { id: string; name: string; scope?: string | null },
>(rows: readonly P[], cap = 3): { fits: P[]; more: number } {
  const fits = rows.filter((p) => p.scope === "project");
  return { fits: fits.slice(0, cap), more: Math.max(0, fits.length - cap) };
}
