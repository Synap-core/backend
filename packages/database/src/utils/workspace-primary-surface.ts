import type {
  WorkspacePrimarySurfaceDefinition,
  WorkspacePrimarySurfaceViewReference,
  WorkspaceStartPage,
} from "@synap-core/types/workspaces/settings";

export interface WorkspacePrimarySurfaceViewCandidate {
  id: string;
  name: string;
  slug?: string;
}

/**
 * Resolve an authoring-time view name/slug only after the target workspace's
 * views exist, and an authoring-time `documentSlug` only after the template's
 * documents exist (`documentIdBySlug`: the LIVE template documents of the
 * space, `utils/template-documents.ts`). Persisted descriptors remain
 * id-only.
 *
 * A missing or ambiguous target is a hard failure: silently keeping an
 * authoring reference would violate the persisted contract, while choosing the
 * first match would make package application order-dependent. A page that is
 * not in the space opens its `fallback` view when it names one.
 */
export function resolveWorkspacePrimarySurface(
  surface: WorkspacePrimarySurfaceDefinition | null,
  candidates: WorkspacePrimarySurfaceViewCandidate[],
  documentIdBySlug: Readonly<Record<string, string>> = {}
): WorkspaceStartPage | null {
  if (surface === null) return null;
  if (surface.kind === "document") {
    const documentId = documentIdBySlug[surface.documentSlug];
    if (documentId) {
      return {
        kind: "document",
        documentId,
        ...(surface.title ? { title: surface.title } : {}),
      };
    }
    if (surface.fallback)
      return resolveViewReference(surface.fallback, candidates);
    throw new Error(
      `Primary surface documentSlug "${surface.documentSlug}" did not match a document of the space`
    );
  }
  if (surface.kind !== "view" || "viewId" in surface) return surface;
  return resolveViewReference(surface, candidates);
}

function resolveViewReference(
  surface: WorkspacePrimarySurfaceViewReference,
  candidates: WorkspacePrimarySurfaceViewCandidate[]
): WorkspaceStartPage {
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
