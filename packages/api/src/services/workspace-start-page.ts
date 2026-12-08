/**
 * A workspace's start page — what its page opens on — written ONCE for both
 * doors that set it: `workspaces.setPrimarySurface` (the browser's route,
 * and MCP `synap_set_start_page` through it) and the approval of the
 * `workspace/update` proposal it files (`set_primary_surface`). Both call
 * this AFTER their gate; it re-checks nothing the gate decided.
 *
 * TWO STORES, NAMED (wave eb60e1fd, founder 7 Dec 2026):
 *   1. CANONICAL: the workspace's HOME binding in `renderer_bindings`
 *      (`RENDERER_TARGETS.home`: `subject_kind` `workspace`, `subject_id` =
 *      the workspace, slot `detail`, scope `workspace`), written through the
 *      ONE renderer write door (`setProfileRenderer`), so the one resolution
 *      (`resolveObjectRenderer`, subject `home`) reads what this door set and
 *      pod admin's Home and the agent's start page are one setting.
 *   2. MIRROR: `settings.layout.primarySurface`, kept because hosts still
 *      read it (on 7 Dec 2026: the browser's `enterWorkspace`,
 *      `canonicalAppDestination`, `podAppLaunch`, `tabStore`, `dock`; the
 *      hooks' `useWorkspaceLayout` and `workspaceStore`). It is written in the
 *      same call, after the binding, so a refused binding writes neither.
 *      Retire it once those readers read the home binding.
 *
 * What the binding holds, per start page:
 *   - a cell   → that cell (`cellRendererRefFor`: an iframe cell through the
 *                sandboxed host, as every renderer door binds it);
 *   - a view   → `{kind: "view", viewId}`: the Home opens on that view;
 *   - a url    → `{kind: "url", url}`; an external app → `{kind:
 *                "external-app", appId, url}`: a launch target no renderer
 *                draws (the resolution leaves it to the host: pod admin keeps
 *                the space map); the pod app's `podApp` launch hint lives only
 *                in the mirror;
 *   - a native app (a desktop app id) → nothing a `RendererRef` can name: the
 *                binding is CLEARED, and the mirror alone says it;
 *   - null (the space's own home) → the binding is cleared.
 *
 * NOT covered here: a template's or package's declared `primarySurface`
 * (`reconcile-workspace-from-definition.ts`) writes only the mirror; what a
 * space declares as its Home is the space-home design's to wire through this
 * same binding (session 860840a5).
 */

import {
  getDb,
  WorkspaceRepository,
  eventRepository,
  type RendererRef,
  type WorkspacePrimarySurface,
} from "@synap/database";

import { setProfileRenderer } from "./profiles/set-profile-renderer.js";
import { cellRendererRefFor } from "./renderers/renderer-target-checks.js";

/** The home binding's ref for a start page; null clears the binding. */
export async function homeRefOfStartPage(
  surface: WorkspacePrimarySurface | null,
  workspaceId: string
): Promise<RendererRef | null> {
  if (!surface) return null;
  const title = surface.title ? { title: surface.title } : {};
  switch (surface.kind) {
    case "cell":
      return {
        ...(await cellRendererRefFor(
          surface.cellKey,
          surface.props as Record<string, unknown> | undefined,
          workspaceId
        )),
        ...title,
      } as RendererRef;
    case "view":
      return { kind: "view", viewId: surface.viewId, ...title };
    case "url":
      return { kind: "url", url: surface.url, external: true, ...title };
    case "app":
      return surface.rendererType === "external"
        ? {
            kind: "external-app",
            appId: surface.appId,
            url: surface.url,
            ...title,
          }
        : null;
  }
}

/**
 * Write a workspace's start page: its home binding (canonical), then the
 * `primarySurface` mirror. The caller has passed its gate.
 */
export async function applyWorkspaceStartPage(input: {
  workspaceId: string;
  primarySurface: WorkspacePrimarySurface | null;
  userId: string;
  sourceProposalId?: string | null;
}): Promise<void> {
  const { workspaceId, primarySurface, userId } = input;
  await setProfileRenderer({
    userId,
    workspaceId,
    profileSlug: "workspace",
    subjectId: workspaceId,
    slot: "detail",
    ref: await homeRefOfStartPage(primarySurface, workspaceId),
    scope: "workspace",
    sourceProposalId: input.sourceProposalId ?? null,
  });
  const db = await getDb();
  await new WorkspaceRepository(db, eventRepository).setPrimarySurface(
    workspaceId,
    primarySurface,
    userId
  );
}
