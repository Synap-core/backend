/**
 * Client-safe workspace projection.
 *
 * Workspace settings is an open JSONB document and may contain credential
 * containers written by server-only integrations. Every user-facing workspace
 * row and every persisted/broadcast workspace event must pass through this
 * allowlist.
 */

export const CLIENT_SAFE_WORKSPACE_SETTINGS_KEYS = [
  // Workspace directory / capability source contract.
  "workspaceSubtype",
  "onboarding",
  "workspaceVisibility",
  "workspaceCapabilities",
  "sourceRoles",
  "defaultSources",
  "appId",
  "packageSlug",
  // Installed package VERSION (semver string stamped by
  // create/reconcile-workspace-from-definition). Sibling of `packageSlug` and
  // exactly as non-sensitive: it names a catalog row, carries no credential and
  // no server-only reference. Withholding it made every client-side
  // "is this workspace behind its template?" comparison read `undefined`, so the
  // browser's template-update surface could never render.
  "packageVersion",
  "systemSlug",
  // What the space produces (label + produced profile slugs) — the homes read
  // it; a catalog declaration, no credential.
  "intent",
  // The space's visual identity (colour slot + icon, decision 8ec6b558):
  // what every card draws, written by a person through `workspaces.update`.
  // Listed here so reads return it AND a governed update's proposal (filed
  // with projected settings, replayed on approval) keeps it.
  "identity",
  // UI layout / view-id caches.
  "layout",
  "mainWhiteboardId",
  "profileBentoViewIds",
  "profileEntityBentoTemplates",
  "profileRenderers",
  "sidebarItems",
  "installedPacks",
  // Template-declared entity actions (`{ [profileSlug]: placement[] }`: labels,
  // playbook / automation ids, capability verb keys) — the app's entity-action
  // hooks read it from `workspaces.get`. No credential. Read-only for clients:
  // server-owned, so a settings save can neither change nor erase it.
  "actionPlacements",
  // Agent / governance configuration surfaced in settings.
  "intelligenceServiceId",
  "agentPersonality",
  // RETIRED dial (no rung ever read it; removed from WorkspaceSettings and
  // the effective view 17 Dec 2026). Still projected so a value an older
  // client wrote round-trips instead of being dropped from a settings save.
  "governanceMode",
  "aiGovernance",
  "proactiveAi",
  // App-specific, non-sensitive values.
  "devplane",
  "crm_4_entity_migration_v1",
  "proposalId",
] as const;

const CLIENT_SAFE_WORKSPACE_SETTINGS_SUBKEYS: Record<
  string,
  readonly string[]
> = {
  // `devplane.userProviders` contains per-user vault references and must never
  // leave the server. Only the presentation flag is client-readable.
  devplane: ["localTerminalEnabled"],
};

/**
 * Replace a workspace-like row's settings with the client-safe allowlist.
 * The input is never mutated.
 */
export function projectWorkspaceSettings<T extends { settings?: unknown }>(
  workspace: T
): T {
  const raw = workspace.settings;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...workspace, settings: {} };
  }

  const source = raw as Record<string, unknown>;
  const safe: Record<string, unknown> = {};

  for (const key of CLIENT_SAFE_WORKSPACE_SETTINGS_KEYS) {
    if (!(key in source)) continue;

    const leaves = CLIENT_SAFE_WORKSPACE_SETTINGS_SUBKEYS[key];
    const value = source[key];
    if (leaves && value && typeof value === "object" && !Array.isArray(value)) {
      const inner = value as Record<string, unknown>;
      const picked: Record<string, unknown> = {};
      for (const leaf of leaves) {
        if (leaf in inner) picked[leaf] = inner[leaf];
      }
      safe[key] = picked;
      continue;
    }

    safe[key] = value;
  }

  return { ...workspace, settings: safe };
}
