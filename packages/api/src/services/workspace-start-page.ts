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
 * tripwire pins it, `__tripwires__/primary-surface-mirror-not-written.test.ts`).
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

import { setScopeHome, type ScopeHomeChoice } from "./surfaces/scope-home.js";

/**
 * The Home a start page puts in the space's `detail` slot; null clears it.
 * An app's `props` are not kept: no reader of the Home takes them.
 */
export function homeChoiceOfStartPage(
  surface: WorkspacePrimarySurface | null
): ScopeHomeChoice {
  if (!surface) return null;
  switch (surface.kind) {
    case "view":
      return {
        kind: "view",
        viewId: surface.viewId,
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
  primarySurface: WorkspacePrimarySurface | null;
  userId: string;
  /** The agent that acted, when one did: the Home is stamped as its act. */
  agentUserId?: string | null;
  sourceProposalId?: string | null;
}): Promise<void> {
  const { workspaceId, primarySurface, userId } = input;
  await setScopeHome({
    anchor: { kind: "workspace", id: workspaceId },
    choice: homeChoiceOfStartPage(primarySurface),
    userId,
    workspaceId,
    agentUserId: input.agentUserId ?? null,
    proposalId: input.sourceProposalId ?? null,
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
