/**
 * A workspace's start page — what its page opens on — written ONCE for both
 * doors that set it: `workspaces.setPrimarySurface` (the browser's route,
 * and MCP `synap_set_start_page` through it) and the approval of the
 * `workspace/update` proposal it files (`set_primary_surface`). Both call
 * this AFTER their gate; it re-checks nothing the gate decided.
 *
 * ONE HOME STORE (lane H3 of wave eb60e1fd, founder 8 Dec 2026, design
 * document "Home: one door"): the space's Home is the surface attached to it
 * in its `detail` slot, written through `setScopeHome`
 * (`services/surfaces/scope-home.ts`). This door is an alias onto it:
 *   - a view  → that view, attached as the Home;
 *   - a cell  → a new instance of that cell, attached as the Home;
 *   - a url or an app → a LINK DOCUMENT attached as the Home
 *     (`services/surfaces/home-link.ts`): a website is a row with its address,
 *     an app one with its `appId` (and its address when external; a native
 *     app is stored under `synap://app/<appId>`). The desktop app reads the
 *     `home` row of `surfaces.forObject({kind: "workspace", id})`;
 *   - null (the space's own home) → the slot is cleared.
 * The home renderer binding (`renderer_bindings`) is no longer written: the
 * resolution reads the attached Home only.
 *
 * NO MIRROR any more: `settings.layout.primarySurface` is not written (a
 * tripwire pins it, `__tripwires__/exposure-policy-settings-writers.test.ts`, its second guard).
 * A value an older version left there is DROPPED by this door, so a later run
 * of the conversion `h3.surfaces.scope-home-link` can never bring a start page
 * the person replaced back. A template still DECLARES a start page; the picker
 * reads it from the package (`workspace-declared-home.ts`).
 */

import {
  getDb,
  WorkspaceRepository,
  eventRepository,
  type WorkspacePrimarySurface,
} from "@synap/database";

import type { WorkspacePrimarySurfaceDefinition } from "@synap/database";
import type { SurfaceRow } from "@synap-core/types/surfaces";
import type { WorkspaceStartPage } from "@synap-core/types/workspaces";

import {
  setScopeHome,
  type ScopeHomeChoice,
  type SetScopeHomeInput,
} from "./surfaces/scope-home.js";

/**
 * The Home a start page puts in the space's `detail` slot; null clears it.
 * An app's `props` are not kept: no reader of the Home takes them.
 */
export function homeChoiceOfStartPage(
  surface: WorkspaceStartPage | null
): ScopeHomeChoice {
  if (!surface) return null;
  switch (surface.kind) {
    case "view":
      return {
        kind: "view",
        viewId: surface.viewId,
        ...(surface.title ? { title: surface.title } : {}),
      };
    case "document":
      return {
        kind: "document",
        documentId: surface.documentId,
        ...(surface.title ? { title: surface.title } : {}),
      };
    case "cell":
      return {
        kind: "cell",
        cellKey: surface.cellKey,
        ...(surface.props
          ? { props: surface.props as Record<string, unknown> }
          : {}),
      };
    case "url":
      return {
        kind: "link",
        url: surface.url,
        ...(surface.title ? { title: surface.title } : {}),
        ...(surface.podApp?.clientId
          ? { podAppClientId: surface.podApp.clientId }
          : {}),
      };
    case "app":
      return {
        kind: "link",
        // A native app has no address: its deep link is stored instead.
        url: surface.rendererType === "external" ? surface.url : "",
        appId: surface.appId,
        rendererType: surface.rendererType,
        ...(surface.title ? { title: surface.title } : {}),
      };
    default: {
      const unhandled: never = surface;
      return unhandled;
    }
  }
}

/**
 * Write a workspace's start page: its Home (the one store). The caller has
 * passed its gate.
 */
export async function applyWorkspaceStartPage(input: {
  workspaceId: string;
  primarySurface: WorkspaceStartPage | null;
  userId: string;
  /** The agent that acted, when one did: the Home is stamped as its act. */
  agentUserId?: string | null;
  sourceProposalId?: string | null;
  /** The caller's write on the Home change's own transaction (its owed fact). */
  alsoInTx?: SetScopeHomeInput["alsoInTx"];
}): Promise<void> {
  const { workspaceId, primarySurface, userId } = input;
  await setScopeHome({
    anchor: { kind: "workspace", id: workspaceId },
    choice: homeChoiceOfStartPage(primarySurface),
    userId,
    workspaceId,
    agentUserId: input.agentUserId ?? null,
    proposalId: input.sourceProposalId ?? null,
    alsoInTx: input.alsoInTx,
  });
  const db = await getDb();
  await new WorkspaceRepository(db, eventRepository).dropPrimarySurfaceMirror(
    workspaceId,
    userId
  );
}

/**
 * A template INSTALL's start page: the one the definition declares, resolved by
 * `createWorkspaceFromDefinition` and handed back as `startPage`. It becomes
 * the new space's Home through the one store (never `settings.layout`, the
 * retired mirror), so a website or app template (a CRM's url) opens on it. A
 * definition that declares none (`undefined`) or `null` leaves the space with no
 * Home: there is nothing to clear on a space that has just been built.
 *
 * The seam is the api caller of the create (`template-apply/layer-one.ts`) and
 * not the database package, because the Home store lives in `packages/api`.
 */
export async function applyDeclaredStartPage(input: {
  workspaceId: string;
  startPage: WorkspacePrimarySurface | null | undefined;
  userId: string;
}): Promise<void> {
  if (!input.startPage) return;
  await setScopeHome({
    anchor: { kind: "workspace", id: input.workspaceId },
    choice: homeChoiceOfStartPage(input.startPage),
    userId: input.userId,
    workspaceId: input.workspaceId,
  });
}

/**
 * The inverse of `homeChoiceOfStartPage`, for a template EXPORT: the start page
 * a space's Home row says, in the shape a definition declares. A link document
 * is a url (a website) or an app (it has an `appId`); a cell is its key (its
 * instance's props are not on the row and are not exported); a view is named by
 * its view NAME and slug, since an id means nothing on another pod. A Home that
 * has no start-page form (a document, an HTML artifact) answers `undefined`.
 * A view the space no longer has throws, as the export always did.
 */
export function startPageDefinitionOfHome(
  home: SurfaceRow,
  viewNameById: Record<string, string>,
  viewSlugById: Record<string, string>
): WorkspacePrimarySurfaceDefinition | undefined {
  // The title is kept only when the person named it (a stored title that is
  // just the address or the app id is the default, not a choice).
  const titled = (own: string[]) =>
    home.title && !own.includes(home.title) ? { title: home.title } : {};
  switch (home.body) {
    case "app": {
      if (home.appId) {
        const title = titled([home.appId, home.url ?? ""]);
        if (home.rendererType === "native") {
          return {
            kind: "app",
            appId: home.appId,
            rendererType: "native",
            ...title,
          };
        }
        if (!home.url) return undefined;
        return {
          kind: "app",
          appId: home.appId,
          rendererType: "external",
          url: home.url,
          ...title,
        };
      }
      if (!home.url) return undefined;
      return {
        kind: "url",
        url: home.url,
        ...titled([home.url]),
        ...(home.podAppClientId
          ? { podApp: { clientId: home.podAppClientId } }
          : {}),
      };
    }
    case "cell":
      return home.cellKey ? { kind: "cell", cellKey: home.cellKey } : undefined;
    case "bento":
    case "view":
    case "whiteboard": {
      const viewName = viewNameById[home.id];
      if (!viewName) {
        throw new Error(
          `Cannot export primary view ${home.id}: workspace view not found`
        );
      }
      return {
        kind: "view",
        viewName,
        ...(viewSlugById[home.id] ? { viewSlug: viewSlugById[home.id] } : {}),
        ...(home.title && home.title !== viewName ? { title: home.title } : {}),
      };
    }
    default:
      return undefined;
  }
}
