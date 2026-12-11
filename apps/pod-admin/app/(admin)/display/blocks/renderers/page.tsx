"use client";

/**
 * Display › Building blocks › Renderers: Synap's renderers on this pod
 * (version, updates, Undo, pause) and whether the catalog they come from is
 * signed. The one door for them: Pod updates links here. The cards are the
 * Renderers folder's own (`display/renderers/_lib/`); this page only places
 * them under the page's one toolbar row (the frame draws it, with the part
 * switch; Renderers has nothing to search or filter).
 */
import { RenderersCard } from "../../renderers/_lib/renderers-card";
import { CatalogTrustCard } from "../../renderers/_lib/catalog-trust-card";
import { LocalPackCard } from "../../renderers/_lib/local-pack-card";

export default function DisplayRenderersPage() {
  return (
    <div className="flex flex-col gap-4">
      <RenderersCard />
      {/* A pack on this computer, for this browser only (pod admins). */}
      <LocalPackCard />
      <CatalogTrustCard />
    </div>
  );
}
