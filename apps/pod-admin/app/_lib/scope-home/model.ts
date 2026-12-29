/**
 * A scope's Home, PURE (wave eb60e1fd lane H; decision 544dfb81, founder
 * 7 Dec 2026: no look is drawn by default, a space or a project starts with
 * an invitation to make its Home). The pages and their tests read it.
 *
 * What the Home is comes from the ONE resolution (`resolveObjectRenderer`,
 * subject `home`, read by `useObjectRenderer`): pod admin gives it no host
 * fallback, so nothing bound resolves to nothing.
 *
 *   loading     the renderers or the Home's binding are being read
 *   failed      a read failed (with its step): never the invitation, which
 *               would say "nothing is set" when the answer is unknown
 *   cell        a cell draws it (an installed frame cell), anchored to the
 *               space or the project
 *   surface     a view (a page, a bento) or a document opens as the Home
 *   unbound     nothing is bound: the invitation
 *   hidden      a Home is set that this reader cannot open: said, never the
 *               invitation, and replacing it is asked first
 *   undrawable  a cell is the Home that pod admin cannot run here
 *               (`cellRunsHere`): EXPLAIN with "Choose another Home",
 *               never a dead block and never another surface in its place
 *
 * The store: ONE, the surface attached to the space or the project in its
 * `detail` slot (lane H3, design "Home: one door"). Every choice is written
 * through the ONE surface door (`surfaces.attach` for a view, `surfaces.create`
 * for a cell or a whiteboard, slot `detail`), governed in the ANCHOR's space:
 * a project's editor who is not a pod admin can set it, and the slot's look is
 * REPLACED, never added to. No other door (`setPrimarySurface`,
 * `setProfileRendererOverride`) is called from here.
 */
import type {
  HomeOwnerKind,
  RendererSubject,
} from "@synap-core/types/renderer-resolution";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import type { DrawFailure } from "../object/content/draw-failure";
import { capRows } from "../picker/model";
import {
  cellIsHtmlPage,
  moduleCellSource,
} from "../object/content/markdown-model";
import {
  bundleCellKey,
  type ObjectRendererState,
  type RenderersStatus,
} from "../object/content/use-object-renderer";

/**
 * The space a drawn Home reads in. A scope that names `readsIn` reads there
 * (`null` = the whole pod: a kind's Home counts the kind pod-wide, like its
 * Records tab; founder, 27 Dec 2026), even when the view it draws was saved
 * in a space. Otherwise the view's own space, else the scope's.
 */
export function homeReadSpace(
  scope: { workspaceId: string | null; readsIn?: string | null },
  stored?: string | null
): string | null {
  if (scope.readsIn !== undefined) return scope.readsIn;
  return stored ?? scope.workspaceId;
}
/** The Home subject of a space, a project, a goal or a kind. */
export function homeSubject(of: HomeOwnerKind, id: string): RendererSubject {
  return { kind: "home", of, id };
}

export type HomeState =
  | { state: "loading" }
  | { state: "failed"; failure: DrawFailure; retry?: () => void }
  | { state: "cell"; cellKey: string }
  | {
      state: "undrawable";
      /** The Home's own title when it carries one; absent when unknown. */
      title?: string;
    }
  | {
      state: "surface";
      surface: { type: "view" | "document" | "cell_instance"; id: string };
      body: string;
      title: string | null;
    }
  | { state: "hidden" }
  | { state: "unbound" };

/**
 * Whether the pod-wide renderer status ALONE says pod admin draws a cell as a
 * Home, with no second read. False is not "cannot": the status lists only
 * pod-wide cells, and a template installs its Home in ITS space, so the cell's
 * own row answers then (`homeCellToRead`, `cellRunsHere`). True when it is
 * listed AND one of:
 *   - an HTML cell (runtime `direct`: `CellByKey` runs its page in the
 *     isolated frame);
 *   - the renderer bundle's own cell (`cell:<bundle slug>:<key>`, e.g. the
 *     space map), which pod admin's frame runs;
 *   - a frame cell that declares it is made for a page (`contentKind`
 *     `entity-detail`).
 */
export function isDrawableHomeCell(
  status: RenderersStatus,
  key: string
): boolean {
  const cell = status.installed.find((c) => c.key === key);
  if (!cell) return false;
  if (cell.runtime === "direct") return true;
  const ofBundle =
    status.bundle !== null &&
    key.startsWith(bundleCellKey(status.bundle.slug, ""));
  return ofBundle || cell.contentKind === "entity-detail";
}

/**
 * Whether pod admin's frames run this cell: a positive check of its own row
 * (`widgetDefinitions.get`), the one `CellByKey` makes before it draws. A
 * module (a space package's Home) or an HTML page runs; a cell with no source
 * of its own (host code) does not.
 */
export function cellRunsHere(row: unknown): boolean {
  if (!row || typeof row !== "object") return false;
  return moduleCellSource(row) !== null || cellIsHtmlPage(row);
}

/** The Home's cell whose own row must be read to know it runs, else null. */
export function homeCellToRead(read: ObjectRendererState): string | null {
  if (read.state !== "resolved" || read.resolution.kind !== "cell") return null;
  const key = read.resolution.ref.cellKey;
  return typeof key === "string" && !isDrawableHomeCell(read.status, key)
    ? key
    : null;
}

/** The read of that row. */
export type HomeCellRead =
  | { state: "loading" }
  | { state: "failed"; failure: DrawFailure; retry?: () => void }
  | { state: "ok"; row: unknown };

/** The resolution's state → what the Home draws. */
export function homeState(
  read: ObjectRendererState,
  /** The Home cell's own row, when `homeCellToRead` names one. */
  cell?: HomeCellRead
): HomeState {
  if (read.state === "loading") return { state: "loading" };
  if (read.state === "failed") {
    return {
      state: "failed",
      failure: read.failure,
      ...(read.retry ? { retry: read.retry } : {}),
    };
  }
  const { resolution, status } = read;
  if (resolution.kind === "cell") {
    const key = resolution.ref.cellKey;
    if (typeof key === "string" && isDrawableHomeCell(status, key)) {
      return { state: "cell", cellKey: key };
    }
    // Unknown is not "cannot be shown": a read under way or failed is said.
    if (cell && cell.state !== "ok") return cell;
    if (typeof key === "string" && cell && cellRunsHere(cell.row)) {
      return { state: "cell", cellKey: key };
    }
    const title =
      typeof resolution.ref.title === "string"
        ? resolution.ref.title.trim()
        : "";
    return { state: "undrawable", ...(title ? { title } : {}) };
  }
  if (resolution.kind === "surface") {
    return {
      state: "surface",
      surface: resolution.surface,
      body: resolution.body,
      title: resolution.title ?? null,
    };
  }
  // Nothing drawn. A failed binding read is unknown, never "nothing set".
  if (resolution.readFailed) {
    return {
      state: "failed",
      failure: { step: "resolve" },
      ...(read.retry ? { retry: read.retry } : {}),
    };
  }
  if (resolution.kind === "none" && resolution.hidden) {
    return { state: "hidden" };
  }
  return { state: "unbound" };
}

/** A view the Home may open on, as the picker lists it. */
export interface HomeViewChoice {
  id: string;
  name: string;
  type: string;
}

/** Bentos first (a Home is usually one), then the other views, by name. */
export function homeViewChoices(
  rows: readonly { id: string; name: string | null; type: string | null }[]
): HomeViewChoice[] {
  return rows
    .filter((r) => typeof r.id === "string" && r.id.length > 0)
    .map((r) => ({
      id: r.id,
      name: r.name?.trim() || "",
      type: r.type?.trim() || "",
    }))
    .sort((a, b) => {
      const ab = a.type === "bento" ? 0 : 1;
      const bb = b.type === "bento" ? 0 : 1;
      return ab - bb || a.name.localeCompare(b.name);
    });
}

/** What the person picked as the Home. */
export type HomeChoice =
  | { kind: "view"; viewId: string; title?: string }
  | { kind: "document"; documentId: string; title?: string }
  | { kind: "cell"; cellKey: string };

/** The anchor a Home is attached to: the space, the project or the goal. */
/** The owners a surface can be attached to: a kind's Home is a binding, not an attachment. */
export type SurfaceHomeOwner = Exclude<HomeOwnerKind, "profile">;
type HomeAnchor = { kind: SurfaceHomeOwner; id: string };

/** The Home slot of a scope: the one the pod reads as its Home. */
const HOME_SLOT = "detail";

/**
 * The one write a Home choice goes through, for either owner: the surface
 * door, input only (the hook sends it). A view or a document is ATTACHED (`surfaces.attach`,
 * its name as the label); a cell is made as a new cell surface
 * (`surfaces.create`, body `cell`, in the scope's space). Both REPLACE the
 * `detail` slot's look.
 */
export type HomeWrite =
  | {
      door: "attach";
      input: {
        anchor: HomeAnchor;
        surface: { type: "view" | "document"; id: string };
        slot: typeof HOME_SLOT;
        label?: string;
      };
    }
  | {
      door: "create";
      input: {
        anchor: HomeAnchor;
        body: "cell";
        title: string;
        slot: typeof HOME_SLOT;
        spec: { cellKey: string; workspaceId?: string };
      };
    };

/** `surfaces.attach` takes a label of at most 120 characters. */
const LABEL_MAX = 120;

export function homeWrite(
  of: SurfaceHomeOwner,
  id: string,
  choice: HomeChoice,
  /** The space the scope lives in (a cell is made there). */
  workspaceId: string | null
): HomeWrite {
  const anchor: HomeAnchor = { kind: of, id };
  if (choice.kind === "view" || choice.kind === "document") {
    const label = choice.title?.trim().slice(0, LABEL_MAX);
    return {
      door: "attach",
      input: {
        anchor,
        surface:
          choice.kind === "view"
            ? { type: "view", id: choice.viewId }
            : { type: "document", id: choice.documentId },
        slot: HOME_SLOT,
        ...(label ? { label } : {}),
      },
    };
  }
  return {
    door: "create",
    input: {
      anchor,
      body: "cell",
      // `surfaces.create` takes a title of 1 to 200 characters.
      title: choice.cellKey.slice(0, 200),
      slot: HOME_SLOT,
      spec: {
        cellKey: choice.cellKey,
        ...(workspaceId ? { workspaceId } : {}),
      },
    },
  };
}

/**
 * A whiteboard made FOR the scope and attached in its `detail` slot: a
 * project's first Home (lane G2, wave 16d6efaf; founder 7 Dec 2026: a project
 * starts on a whiteboard to think it through, never a default bento), and a
 * choice on Change Home for a project or a space alike (the `detail` slot
 * always REPLACES its look). The one governed door that makes a surface on an
 * object (`surfaces.create`, which MCP's `synap_create_surface` also calls);
 * the one resolution then reads it as the Home's attached look, ahead of any
 * binding. No column: the Home IS the surface in the scope's `detail` slot.
 */
export function homeWhiteboard(scope: {
  of: SurfaceHomeOwner;
  id: string;
  name: string;
}): {
  anchor: HomeAnchor;
  body: "whiteboard";
  title: string;
  slot: typeof HOME_SLOT;
} {
  const name = scope.name.trim().slice(0, 200);
  return {
    anchor: { kind: scope.of, id: scope.id },
    body: "whiteboard",
    // `surfaces.create` takes 1 to 200 characters: a scope always has a
    // name, the fallback only keeps a blank one from being refused.
    title: name || "Whiteboard",
    slot: HOME_SLOT,
  };
}

/** Views the picker reads at most; more says so (`home.pick.views.truncated`). */
export const HOME_VIEWS_LIMIT = 50;

/**
 * What the picker asks `views.adminList`: the scope's space, the search words
 * SENT TO THE POD (it filters the whole list, never only the rows loaded).
 */
export function homeViewsInput(workspaceId: string | null, search: string) {
  const term = search.trim();
  return {
    workspaceId: workspaceId ?? "",
    limit: HOME_VIEWS_LIMIT,
    hideEmptyAutoBoards: true as const,
    ...(term ? { search: term } : {}),
  };
}

/**
 * Which tab a project's page opens on when the link names none (`?tab=`): a
 * map link (`?layer=`, plan d6587451) is for the map, so it opens the Map
 * tab with its focus; any other link opens the Home. Both project pages read
 * it (the console's `/projects/<id>` and `/open/project/<id>`).
 */
export function projectLandingTab(layer: string | null): "home" | "map" {
  return layer ? "map" : "home";
}

/**
 * Whether the reader may make a Home, a space's or a project's: the act
 * writes into the scope's space (the surface door refuses a non-member and a
 * viewer, and a pod admin with no seat), so it is offered only to someone who
 * can write there (`isSpaceWriteRole`, read off `workspaces.list`: the space's
 * own id for a space, the project's space for a project). A pod-personal project
 * (no space) is its own people's: the door decides. A list still loading or
 * that failed is `unknown`, never "read-only": the act stays, and the
 * governed door answers.
 */
export function homeWriteAccess(
  workspaceId: string | null,
  spaces: {
    isLoading: boolean;
    isError: boolean;
    data?: readonly { id: string; role?: string | null }[];
  }
): "write" | "read-only" | "unknown" {
  if (!workspaceId) return "write";
  if (spaces.isLoading || spaces.isError || !spaces.data) return "unknown";
  const role = spaces.data.find((s) => s.id === workspaceId)?.role;
  return isSpaceWriteRole(role) ? "write" : "read-only";
}

/**
 * What the invitation shows after a Home write (local to this page): sent
 * for review (the choices give way to "Waiting for review", so a second
 * press files no twin request), or failed (a plain sentence, the technical
 * detail behind "Copy details").
 */
export type HomeWriteState =
  { kind: "idle" } | { kind: "proposed" } | { kind: "failed"; detail: string };

/** The picker's candidate keys: one per row the person can select. */
export const WHITEBOARD_KEY = "new:whiteboard";
export const MAP_KEY = "map";
export const AI_KEY = "ai";
/** The cell the space's template declared as its Home, when it is not the map. */
export const DECLARED_KEY = "template";
export const viewKey = (viewId: string) => `view:${viewId}`;
export const pageKey = (documentId: string) => `page:${documentId}`;

/** A page or document the Home may open on, as the picker lists it. */
export interface HomePageChoice {
  id: string;
  title: string;
  type: string;
}

/** Pages the picker reads, per kind of page (a page, a markdown document). */
export const HOME_PAGES_LIMIT = 20;

/**
 * The documents a Home may open on: HTML pages first (a page is usually the
 * point), then markdown documents, each by title. Only the scope's own space
 * (a project's space for a project), never another's, and never a row with
 * no id.
 */
export function homePageChoices(
  rows: readonly {
    id: string;
    title: string | null;
    type: string | null;
    workspaceId?: string | null;
  }[],
  workspaceId: string | null
): HomePageChoice[] {
  return rows
    .filter(
      (r) =>
        typeof r.id === "string" &&
        r.id.length > 0 &&
        (!workspaceId || r.workspaceId === workspaceId)
    )
    .map((r) => ({
      id: r.id,
      title: r.title?.trim() || "",
      type: r.type?.trim() || "",
    }))
    .sort((a, b) => {
      const ah = a.type === "html" ? 0 : 1;
      const bh = b.type === "html" ? 0 : 1;
      return ah - bh || a.title.localeCompare(b.title);
    });
}

/**
 * The row the CURRENT Home is, when it is one of the picker's candidates: a
 * view it opens on, or the map cell. Anything else (a document, another
 * cell, one this pod cannot draw, none) is no row: null.
 */
export function currentHomeKey(
  home: HomeState,
  mapCellKey: string | null
): string | null {
  if (home.state === "surface" && home.surface.type === "view")
    return viewKey(home.surface.id);
  if (
    home.state === "cell" &&
    mapCellKey !== null &&
    home.cellKey === mapCellKey
  )
    return MAP_KEY;
  return null;
}

/**
 * The ONE row the picker starts on. A scope that HAS a Home starts on it
 * (Change Home starts from what is there, when it is a listed candidate).
 * One with none starts only on a DECLARED default (ui-composition section
 * 12): a project with no Home starts on a new whiteboard (founder,
 * 7 Dec 2026); a space with no Home starts on the start page its INSTALLED template
 * declared (`workspaces.adminGet` `declaredHome`, computed on the pod from the
 * package definition, never from the retired `primarySurface` mirror), and
 * only when that is a listed, drawable candidate (a view in the
 * list, or the map cell). A template suggests a Home and never sets one.
 * Anything else: nothing is selected.
 */
export function preselectedCandidate(input: {
  of: HomeOwnerKind;
  /** Nothing is the Home yet (`homeState` unbound). */
  unbound: boolean;
  declared: HomeChoice | null;
  viewIds: readonly string[];
  /** The pages and documents the picker lists (`homePageChoices`), by id. */
  pageIds?: readonly string[];
  /** The map's cell key when the bundle carries it, else null. */
  mapCellKey: string | null;
  /** The current Home's row (`currentHomeKey`), when it has one. */
  current?: string | null;
  /** The declared cell that is listed as its own row (`declaredCellRow`). */
  declaredCellKey?: string | null;
}): string | null {
  if (!input.unbound) {
    const c = input.current ?? null;
    if (c === MAP_KEY) return input.mapCellKey !== null ? c : null;
    return c !== null && input.viewIds.some((id) => viewKey(id) === c)
      ? c
      : null;
  }
  if (input.of === "project") return WHITEBOARD_KEY;
  const d = input.declared;
  if (!d) return null;
  if (d.kind === "view") {
    return input.viewIds.includes(d.viewId) ? viewKey(d.viewId) : null;
  }
  // A page the template ships (founder, 29 Dec 2026): the pod resolved its
  // slug to this space's document; pre-selected when the picker lists it.
  if (d.kind === "document") {
    return (input.pageIds ?? []).includes(d.documentId)
      ? pageKey(d.documentId)
      : null;
  }
  if (input.mapCellKey !== null && d.cellKey === input.mapCellKey)
    return MAP_KEY;
  return input.declaredCellKey && d.cellKey === input.declaredCellKey
    ? DECLARED_KEY
    : null;
}

/**
 * The cell a template declared as its Home, when it is a row of its own: any
 * declared cell but the map (which has its row), and only one this pod can
 * draw. It is OFFERED whether or not the space has a Home, tagged as coming
 * with the template; a template never sets a Home through the picker.
 */
export function declaredCellRow(
  declared: HomeChoice | null,
  mapCellKey: string | null,
  drawable: (cellKey: string) => boolean
): string | null {
  if (!declared || declared.kind !== "cell") return null;
  if (declared.cellKey === mapCellKey) return null;
  return drawable(declared.cellKey) ? declared.cellKey : null;
}

/** Rows shown before "Show all". */
export const HOME_VIEW_CAP = 4;
/** A space with more views than this gets a search field. */
export const HOME_SEARCH_MIN = 6;

/**
 * The view rows the list draws, capped at `HOME_VIEW_CAP` until expanded
 * (a search or a selected row past the cap shows them all), with the count of
 * what is behind "Show all": the picker shell's `capRows`, matching a view by
 * its name and type. The search itself is the POD's (`homeViewsInput`):
 * `query` here only says one is active (and still filters, for a caller that
 * holds every row).
 */
export function visibleHomeViews<T extends { name: string; type: string }>(
  choices: readonly T[],
  opts: { query: string; expanded: boolean; selectedIndex?: number }
): { rows: T[]; hidden: number } {
  return capRows(choices, {
    ...opts,
    cap: HOME_VIEW_CAP,
    text: (c) => `${c.name} ${c.type}`,
  });
}

/**
 * The name of the space a Home reads in, from the reader's own spaces
 * (`workspaces.list`, the read the Home's write access already makes), or
 * null when it is not there (unread, failed, or a space the reader holds no
 * seat in): the words then say "this project's space".
 */
export function homeSpaceName(
  workspaceId: string | null,
  spaces: readonly { id: string; name?: string | null }[] | undefined
): string | null {
  if (!workspaceId || !spaces) return null;
  const name = spaces.find((s) => s.id === workspaceId)?.name?.trim();
  return name ? name : null;
}

// ─── A kind's Home: its write ───────────────────────────────────────────────

/**
 * What a choice in the Home picker writes for a KIND (founder, 22 Dec 2026):
 * its `entity-profile` binding, never an attached surface. A view or a cell
 * is the Home; a document is not (null: the picker does not list one). The
 * audience is who sees it ("pod": everyone, "user": just me). PURE: the
 * picker's choice in, the look write out, tested at the seam.
 */
export function kindHomeWrite(
  scope: { id: string; name: string; workspaceId: string | null },
  choice: HomeChoice,
  audience: "pod" | "user"
): {
  kind: { slug: string; name: string; workspaceId: string | null };
  part: "home";
  cellKey: string | null;
  viewId: string | null;
  scope: "pod" | "user";
  spaceId: string | null;
} | null {
  if (choice.kind === "document") return null;
  return {
    kind: { slug: scope.id, name: scope.name, workspaceId: scope.workspaceId },
    part: "home",
    cellKey: choice.kind === "cell" ? choice.cellKey : null,
    viewId: choice.kind === "view" ? choice.viewId : null,
    scope: audience,
    spaceId: scope.workspaceId,
  };
}
