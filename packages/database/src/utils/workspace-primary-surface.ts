import type {
  WorkspacePrimarySurface,
  WorkspacePrimarySurfaceDefinition,
} from "../schema/workspaces.js";

export interface WorkspacePrimarySurfaceViewCandidate {
  id: string;
  name: string;
  slug?: string;
}

/**
 * Resolve an authoring-time view name/slug only after the target workspace's
 * views exist. Persisted descriptors remain viewId-only.
 *
 * A missing or ambiguous target is a hard failure: silently keeping an
 * authoring reference would violate the persisted contract, while choosing the
 * first match would make package application order-dependent.
 */
export function resolveWorkspacePrimarySurface(
  surface: WorkspacePrimarySurfaceDefinition | null,
  candidates: WorkspacePrimarySurfaceViewCandidate[]
): WorkspacePrimarySurface | null {
  if (surface === null || surface.kind !== "view" || "viewId" in surface) {
    return surface;
  }

  const matches = candidates.filter(
    (candidate) =>
      (!surface.viewName || candidate.name === surface.viewName) &&
      (!surface.viewSlug || candidate.slug === surface.viewSlug)
  );
  const reference = surface.viewSlug
    ? `viewSlug "${surface.viewSlug}"${
        surface.viewName ? ` and viewName "${surface.viewName}"` : ""
      }`
    : `viewName "${surface.viewName}"`;

  if (matches.length === 0) {
    throw new Error(
      `Primary surface ${reference} did not match a workspace view`
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `Primary surface ${reference} is ambiguous (${matches.length} workspace views)`
    );
  }

  return {
    kind: "view",
    viewId: matches[0].id,
    ...(surface.title ? { title: surface.title } : {}),
  };
}
