/**
 * Workspace settings keys that belong to the SERVER, not to whoever edits the
 * workspace.
 *
 * `controlPlane` is written by the provisioning flow (its `podId`, `tier`),
 * `nango` is the legacy plaintext connector credential, and `intent` is the
 * template's (install / reconcile only). `workspaces.update`
 * REPLACES the settings blob and clients receive a projection with these keys
 * stripped — so a client round-trip would both erase them and, worse, let any
 * editor plant a `controlPlane.url` / `nango.host` of their choosing.
 * `workspaces.create` / `update` therefore never take them from the client:
 * they are stripped from the incoming blob and, on update, carried over from
 * the stored row.
 */

export const SERVER_OWNED_WORKSPACE_SETTINGS_KEYS = [
  "controlPlane",
  "nango",
  // Sites W2 S3 — what the owner lets a workspace share (guests, links, the
  // public). Written ONLY by `shares.setPolicy` (owner, human) through
  // `WorkspaceRepository.setExposurePolicy`; the repository's generic writers
  // strip it too (`withoutExposurePolicy`, @synap/database).
  "exposurePolicy",
  // Which template updates the owner was told about. Written ONLY by
  // `syncSpaceUpdateNotices` (services/package-updates); a client never sees it.
  "updateNotices",
  // What an owner and a pod admin each said of one update. Written ONLY by
  // `update-halves.ts` (services/package-updates).
  "updateParts",
  // Homes A10 — what the space PRODUCES. ONE writer: the template install /
  // reconcile (`projectTemplateIntent` → `settings.intent`, @synap/database),
  // which writes through the repository, never this door. Clients DO read it
  // (`CLIENT_SAFE_WORKSPACE_SETTINGS_KEYS` lists it), so a settings save sends
  // it back: stripped and carried over from the stored row, never refused —
  // a refusal would fail every round-trip, a pass-through would let an editor
  // fork a template's intent the next reconcile then overwrites.
  "intent",
  // Template install state — written ONLY through the one template-state
  // writer (`writeTemplateState`, @synap/database), by the template apply
  // (layer one, the finisher) and the pack installer. Clients read some of it
  // (`packageSlug`, `packageVersion`, `installedPacks`, `actionPlacements`,
  // `proposalId`), so a save sends them back; the rest (`templateApply`,
  // `failedStep*`, `completedSteps`, `provisioning*`) never reaches a client,
  // so a REPLACE without them erased the install record. Stripped and carried
  // over from the stored row: a settings save can neither erase the record nor
  // plant a version stamp layer 2 never earned. `packageSlug`, `proposalId`,
  // `provisioningStatus` and `systemSlug` also drive promoted COLUMNS
  // (`WorkspaceRepository.update` writes them from this blob, `?? null`), so
  // carrying them over is what keeps those columns from being nulled by a
  // save that merely omitted them. `template` is the one state object
  // (APPLY-ONE-DOOR-PLAN §2); the other keys are its legacy mirror.
  "template",
  "templateApply",
  "failedStep",
  "failedStepError",
  "completedSteps",
  "provisioningStatus",
  "provisioningStartedAt",
  "packageSlug",
  "packageVersion",
  "proposalId",
  "installedPacks",
  "actionPlacements",
  // What each template gave the space: without it an update would bring back
  // what a person removed (`utils/template-given.ts`, @synap/database).
  "templateGiven",
  // Which of Synap's defaults the space accepted and was given: without it an
  // update would bring back what a person removed (`base-defaults.ts`).
  "baseDefaults",
  // Space health ignores (`settings.healthIgnores[<finding key | check id>] =
  // { reason }`, read by `space-health.ts`). Written ONLY by
  // `workspaces.setHealthIgnore` (governed: an agent proposes, the person
  // approves) through `WorkspaceRepository.setHealthIgnore`. Clients never
  // receive it, so a settings save without it would erase every ignore, and a
  // save WITH it would let an editor record an ignore with no approval:
  // stripped and carried over from the stored row.
  "healthIgnores",
  // Which outside channels a PERSON said AI posts may go to, and which had
  // their first post (`services/delivery-settings.ts`). Written ONLY by
  // `WorkspaceRepository.mergeDelivery` / `claimFirstDeliveryPost`: a settings
  // save can neither record a person's yes nor erase it.
  "deliveryTargets",
  "deliveryFirstPosts",
  // Identity of a SYSTEM space (`pod-admin`): read from the column by the
  // admin-role checks, so a client must never plant or clear it.
  "systemSlug",
] as const;

/**
 * Server-owned LEAVES inside a client-writable top-level key: the parent stays
 * the client's (`devplane.monorepoRoot` / `workspacePath` are written through
 * `workspaces.update`), only the leaf is dropped.
 *
 * `devplane.localTerminalEnabled` was the only gate in front of a shell on the
 * pod host, and any member could set it on a workspace they created
 * (pre-launch audit 2026-10-28, F2). The local terminal is now a pod-level
 * operator switch (`isLocalShellAllowed`, utils/local-shell-switch.ts) plus a
 * pod-admin check; this leaf gates nothing, and no settings save or approved
 * proposal may write it.
 */
export const SERVER_OWNED_WORKSPACE_SETTINGS_LEAVES = [
  ["devplane", "localTerminalEnabled"],
] as const;

/** The settings with every server-owned leaf removed (parents kept). */
export function stripServerOwnedSettingsLeaves(
  incoming: Record<string, unknown>
): Record<string, unknown> {
  const out = { ...incoming };
  for (const [parent, leaf] of SERVER_OWNED_WORKSPACE_SETTINGS_LEAVES) {
    const value = out[parent];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const { [leaf]: _dropped, ...rest } = value as Record<string, unknown>;
      out[parent] = rest;
    }
  }
  return out;
}

/** The client's settings with every server-owned key and leaf removed. */
export function stripServerOwnedSettings(
  incoming: Record<string, unknown>
): Record<string, unknown> {
  const out = stripServerOwnedSettingsLeaves(incoming);
  for (const key of SERVER_OWNED_WORKSPACE_SETTINGS_KEYS) delete out[key];
  return out;
}

/**
 * The settings to persist on an update: the client's blob minus server-owned
 * keys, plus the server-owned keys exactly as currently stored.
 */
export function preserveServerOwnedSettings(
  incoming: Record<string, unknown>,
  stored: unknown
): Record<string, unknown> {
  const out = stripServerOwnedSettings(incoming);
  const current = (stored ?? {}) as Record<string, unknown>;
  for (const key of SERVER_OWNED_WORKSPACE_SETTINGS_KEYS) {
    if (key in current) out[key] = current[key];
  }
  return out;
}
