"use client";

/**
 * Display › Building blocks › Renderers, in two tabs (founder, 14 Dec 2026):
 *   Renderers       Synap's renderers on this pod (version, updates, Undo,
 *                   pause), the pod's packs (with two packs or more,
 *                   decision d69849d3), the Local pack, and whether the
 *                   catalog they come from is signed
 *   Who draws what  which pack draws each kind of content, with Save; with
 *                   one pack, an invitation to add a second
 * The tab is in the address (`?tab=who-draws`, `UrlTabs`, as Marketplace and
 * a space do), so a link lands on it. The one door for Synap's renderers:
 * Pod updates links here. The cards are the Renderers folder's own
 * (`display/renderers/_lib/`); this page only places them.
 */
import { Suspense } from "react";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { ResourceRowSkeleton } from "../../../components/resource-row";
import { UrlTabs } from "../../../components/url-tabs";
import { RenderersCard } from "../../renderers/_lib/renderers-card";
import { CatalogTrustCard } from "../../renderers/_lib/catalog-trust-card";
import { LocalPackCard } from "../../renderers/_lib/local-pack-card";
import { CATALOGS, PacksCard } from "../../renderers/_lib/packs-card";
import { WhoDrawsCard } from "../../renderers/_lib/who-draws-card";
import {
  RENDERERS_TAB,
  RENDERERS_TAB_PARAM,
  WHO_DRAWS_TAB,
} from "../../renderers/_lib/packs-model";

export default function DisplayRenderersPage() {
  const t = useT(CATALOGS);
  return (
    // `UrlTabs` reads the address.
    <Suspense fallback={<ResourceRowSkeleton count={3} />}>
      <UrlTabs
        param={RENDERERS_TAB_PARAM}
        ariaLabel={t("tabs.label")}
        tabs={[
          {
            key: RENDERERS_TAB,
            label: t("renderers.title"),
            content: (
              <div className="flex flex-col gap-4">
                <RenderersCard />
                {/* With two packs or more: the packs and the default. */}
                <PacksCard />
                {/* A pack on this computer, for this browser only (pod admins). */}
                <LocalPackCard />
                <CatalogTrustCard />
              </div>
            ),
          },
          {
            key: WHO_DRAWS_TAB,
            label: t("packs.who.title"),
            content: <WhoDrawsCard />,
          },
        ]}
      />
    </Suspense>
  );
}
