"use client";

/**
 * Display › Building blocks › Renderers: Synap's renderers on this pod
 * (version, updates, Undo, pause) and whether the catalog they come from is
 * signed. The one door for them: Pod updates links here. The cards are the
 * Renderers folder's own (`display/renderers/_lib/`); this page only places
 * them under the tab's part switch, in the toolbar row every place shares.
 */
import { ListToolbar } from "../../../components/list-page";
import { DisplayToolbarEnd } from "../../_lib/display-toolbar";
import { RenderersCard } from "../../renderers/_lib/renderers-card";
import { CatalogTrustCard } from "../../renderers/_lib/catalog-trust-card";

export default function DisplayRenderersPage() {
  return (
    <>
      <ListToolbar tabs={<DisplayToolbarEnd />} />
      <div className="flex flex-col gap-4">
        <RenderersCard />
        <CatalogTrustCard />
      </div>
    </>
  );
}
