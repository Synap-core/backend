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
 *   - a url, an app, or null (the space's own home) → no Home in pod admin:
 *     the slot is cleared. A website or a desktop app is a launch target of
 *     the desktop app, kept only in the mirror below.
 * The home renderer binding (`renderer_bindings`) is no longer written: the
 * resolution reads the attached Home only.
 *
 * MIRROR, still written in the same call after the Home: the desktop app
 * reads `settings.layout.primarySurface` (`enterWorkspace`,
 * `canonicalAppDestination`, `podAppLaunch`, `tabStore`, `dock`; the hooks'
 * `useWorkspaceLayout` and `workspaceStore`). It is retired together with
 * those readers (split contract-first: the second pull request of lane H3).
 */

import {
  getDb,
  WorkspaceRepository,
  eventRepository,
  type WorkspacePrimarySurface,
} from "@synap/database";

import { setScopeHome, type ScopeHomeChoice } from "./surfaces/scope-home.js";

/** The Home a start page puts in the space's `detail` slot; null clears it. */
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
    default:
      // A website or a desktop app: a launch target, not a Home pod admin
      // draws (the mirror keeps it for the desktop app).
      return null;
  }
}

/**
 * Write a workspace's start page: its Home (the one store), then the
 * `primarySurface` mirror. The caller has passed its gate.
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
  await new WorkspaceRepository(db, eventRepository).setPrimarySurface(
    workspaceId,
    primarySurface,
    userId
  );
}
