/**
 * A space as pod admin's own pages read it (`workspaces.adminGet`,
 * `workspaces.adminListAll`): a fixed list of columns and of settings. Settings
 * is an open document that other parts of the pod write to, so a key that is
 * not named here stays out of the answer. Add one only when a page draws it.
 */
import type { Workspace } from "@synap/database/schema";

/** What the pages read from a space's settings. */
export interface AdminSpaceSettings {
  /** The approval settings on the space's Overview. */
  aiGovernance?: unknown;
  /** The older mark of an archived space. */
  archived?: unknown;
  archivedAt?: unknown;
  /** Its colour and icon. */
  identity?: unknown;
  /** The pod's own space is not offered for an invitation. */
  systemSlug?: unknown;
  /** Who may read it: "members", or open to the pod ("pod_visible"). */
  workspaceVisibility?: unknown;
}

export const ADMIN_SPACE_SETTINGS: readonly (keyof AdminSpaceSettings)[] = [
  "aiGovernance",
  "archived",
  "archivedAt",
  "identity",
  "systemSlug",
  "workspaceVisibility",
];

export function adminSpaceRow(ws: Workspace) {
  const stored = (ws.settings ?? {}) as Record<string, unknown>;
  const settings: AdminSpaceSettings = {};
  for (const key of ADMIN_SPACE_SETTINGS)
    if (stored[key] !== undefined) settings[key] = stored[key];
  return {
    id: ws.id,
    name: ws.name,
    description: ws.description,
    workspaceType: ws.workspaceType,
    ownerId: ws.ownerId,
    subscriptionTier: ws.subscriptionTier,
    subscriptionStatus: ws.subscriptionStatus,
    createdAt: ws.createdAt,
    updatedAt: ws.updatedAt,
    archivedAt: ws.archivedAt,
    settings,
  };
}
