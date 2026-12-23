/**
 * Whether a workspace may be a home for DOMAIN data: the one predicate, read
 * by auto-placement, the explicit filing doors and a fresh pod's general
 * space (`ensure-general-space.ts`). Pure, no imports: moved out of
 * `services/workspace-resolution-service.ts`, which re-exports it.
 */

/**
 * Which workspace TYPES may be offered as AUTO-routing candidates for captured
 * user data. Excludes `operational` (system/admin surfaces) and `agent`
 * (ratified decision D2). Explicit `workspaceId` targeting elsewhere is
 * unaffected. Archival is orthogonal (`archivedAt IS NULL`, enforced below).
 *
 * Type-only. Prefer {@link isDomainHomeWorkspace} when settings/systemSlug are
 * available — admin/settings surfaces may be mis-typed as `personal` in legacy
 * data and are excluded via `surfaceClass` / system slug, not display name.
 *
 * MOVED here from @synap/api in Wave 1 so the door and the api candidate-list
 * builder share ONE definition; `@synap/api`'s `lib/routing-candidates.ts`
 * re-exports it.
 */
export function isRoutableWorkspaceType(
  workspaceType: string | null | undefined
): boolean {
  return workspaceType !== "operational" && workspaceType !== "agent";
}

/**
 * Signals used to decide whether a workspace may be a domain-data home
 * (auto-placement candidate or explicit filing target for kinds/roles).
 * Prefer metadata over display names — never gate on workspace NAME.
 */
export type WorkspaceHomeSignals = {
  workspaceType?: string | null;
  /** Column SSOT for built-in system workspaces (e.g. pod-admin). */
  systemSlug?: string | null;
  /**
   * Partial settings bag — only surfaceClass/systemSlug are read.
   * No index signature: keeps `WorkspaceSettings` (and other concrete settings
   * types) assignable without casts at call sites (tsc structural typing).
   */
  settings?: {
    surfaceClass?: string | null;
    systemSlug?: string | null;
  } | null;
};

/**
 * True when this workspace may be an auto-home / ambient default / explicit
 * filing target for **domain** entity data (CRM, content, personal notes, …).
 *
 * Excludes:
 * - `workspaceType` operational | agent (via {@link isRoutableWorkspaceType})
 * - `settings.surfaceClass` admin | settings (template/operator metadata)
 * - built-in system slug `pod-admin` (column or settings dual-write)
 *
 * Templates that mint admin/settings surfaces MUST set `workspaceType:
 * "operational"` and/or `settings.surfaceClass: "admin"|"settings"`. Do not
 * rely on the display name — product code never hardcodes workspace names.
 */
export function isDomainHomeWorkspace(ws: WorkspaceHomeSignals): boolean {
  if (!isRoutableWorkspaceType(ws.workspaceType)) return false;
  const surfaceClass = ws.settings?.surfaceClass ?? null;
  if (surfaceClass === "admin" || surfaceClass === "settings") return false;
  const slug = ws.systemSlug ?? ws.settings?.systemSlug ?? null;
  // systemSlug is the SSOT identifier for built-in system workspaces — not a
  // display name. pod-admin is the only admin system surface today.
  if (slug === "pod-admin") return false;
  return true;
}
