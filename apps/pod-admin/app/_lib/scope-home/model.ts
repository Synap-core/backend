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
 *   undrawable  a cell is the Home that pod admin cannot draw here
 *               (`isDrawableHomeCell`): EXPLAIN with "Choose another Home",
 *               never a dead block and never another surface in its place
 *
 * The store: ONE, the surface attached to the space or the project in its
 * `detail` slot (lane H3, design "Home: one door"). Every door below is an
 * alias onto it on the pod (`services/surfaces/scope-home.ts`):
 *   a space    `workspaces.setPrimarySurface` (governed); the agent's
 *              `synap_set_start_page` is the same setting
 *   a project  `profiles.setProfileRendererOverride` naming the project's
 *              Home (profileSlug `project`, the project as `subjectId`, slot
 *              `detail`): the pod writes it as the attached Home
 */
import type {
  HomeOwnerKind,
  RendererSubject,
} from "@synap-core/types/renderer-resolution";
import { isSpaceWriteRole } from "@synap-core/types/workspaces";
import type { DrawFailure } from "../object/content/draw-failure";
import {
  bundleCellKey,
  type ObjectRendererState,
  type RenderersStatus,
} from "../object/content/use-object-renderer";

/** The Home subject of a space or a project. */
export function homeSubject(of: HomeOwnerKind, id: string): RendererSubject {
  return { kind: "home", of, id };
}

export type HomeState =
  | { state: "loading" }
  | { state: "failed"; failure: DrawFailure; retry?: () => void }
  | { state: "cell"; cellKey: string }
  | { state: "undrawable" }
  | {
      state: "surface";
      surface: { type: "view" | "document" | "cell_instance"; id: string };
      body: string;
      title: string | null;
    }
  | { state: "unbound" };

/**
 * Whether pod admin can DRAW a cell as a Home: a positive check of what this
 * host runs, never "it is installed" (lane H3, finding 5d0bc7be: Builder's
 * Home, a space-package module made for the desktop app, is installed and
 * drew a dead "This block can't be shown here" tile). A Home cell draws here
 * when it is installed AND one of:
 *   - an HTML cell (runtime `direct`: `CellByKey` runs its page in the
 *     isolated frame);
 *   - the renderer bundle's own cell (`cell:<bundle slug>:<key>`, e.g. the
 *     space map), which pod admin's frame runs;
 *   - a frame cell that declares it is made for a page (`contentKind`
 *     `entity-detail`).
 * Any other frame module (a space package's, a desktop-era cell) is said,
 * not drawn.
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

/** The resolution's state → what the Home draws. */
export function homeState(read: ObjectRendererState): HomeState {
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
    return { state: "undrawable" };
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
  | { kind: "cell"; cellKey: string };

/** The one write a Home choice goes through, per owner. */
export type HomeWrite =
  | {
      door: "start-page";
      input: {
        workspaceId: string;
        primarySurface:
          | { kind: "view"; viewId: string; title?: string }
          | { kind: "cell"; cellKey: string };
      };
    }
  | {
      door: "home-binding";
      input: {
        profileSlug: "project";
        contentKind: "entity-detail";
        subjectId: string;
        scope: "pod";
        ref:
          | { kind: "view"; viewId: string; title?: string }
          | { kind: "cell"; cellKey: string; props: Record<string, never> };
      };
    };

export function homeWrite(
  of: HomeOwnerKind,
  id: string,
  choice: HomeChoice
): HomeWrite {
  const titled =
    choice.kind === "view" && choice.title ? { title: choice.title } : {};
  if (of === "workspace") {
    return {
      door: "start-page",
      input: {
        workspaceId: id,
        primarySurface:
          choice.kind === "view"
            ? { kind: "view", viewId: choice.viewId, ...titled }
            : { kind: "cell", cellKey: choice.cellKey },
      },
    };
  }
  return {
    door: "home-binding",
    input: {
      profileSlug: "project",
      contentKind: "entity-detail",
      subjectId: id,
      scope: "pod",
      ref:
        choice.kind === "view"
          ? { kind: "view", viewId: choice.viewId, ...titled }
          : { kind: "cell", cellKey: choice.cellKey, props: {} },
    },
  };
}

/**
 * A project's first Home: a whiteboard made FOR the project and attached in
 * its `detail` slot (lane G2, wave 16d6efaf; founder 7 Dec 2026: a project
 * starts on a whiteboard to think it through, never a default bento). The one
 * governed door that makes a surface on an object (`surfaces.create`, which
 * MCP's `synap_create_surface` also calls); the one resolution then reads it
 * as the Home's attached look, ahead of any binding. No column: the Home IS
 * the surface in the project's `detail` slot.
 */
export function projectWhiteboardHome(scope: { id: string; name: string }): {
  anchor: { kind: "project"; id: string };
  body: "whiteboard";
  title: string;
  slot: "detail";
} {
  const name = scope.name.trim().slice(0, 200);
  return {
    anchor: { kind: "project", id: scope.id },
    body: "whiteboard",
    // `surfaces.create` takes 1 to 200 characters: a project always has a
    // name, the fallback only keeps a blank one from being refused.
    title: name || "Whiteboard",
    slot: "detail",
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
 * Whether the reader may make a project's Home: the act writes into the
 * project's space (`surfaces.create` refuses a non-member, and a viewer
 * cannot write), so it is offered only to someone who can write there
 * (`isSpaceWriteRole`, read off `workspaces.list`). A pod-personal project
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
