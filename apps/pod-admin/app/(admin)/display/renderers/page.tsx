"use client";

/**
 * Display › Renderers: Synap's renderers on this pod (version, updates,
 * Undo, pause) and whether the catalog they come from is signed. The one
 * door for them: Pod updates links here.
 */
import { RenderersCard } from "./_lib/renderers-card";
import { CatalogTrustCard } from "./_lib/catalog-trust-card";

export default function DisplayRenderersPage() {
  return (
    <div className="flex flex-col gap-4">
      <RenderersCard />
      <CatalogTrustCard />
    </div>
  );
}
