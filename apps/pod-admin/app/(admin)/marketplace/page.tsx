"use client";

/**
 * Marketplace — what the catalog offers, what changed in what you installed,
 * and where the catalog comes from. One page, three views on `?tab=`
 * (UrlTabs): `catalog` (default), `updates` and `catalogs` (where the catalog comes
 * from; `?tab=sources`, its old name, still lands on it).
 * What is already ON the pod (installed capabilities, their actions, skills)
 * is the Tools page (`/tools`); the old `?tab=installed` and `?tab=tools`
 * links redirect there (`console-nav.ts`).
 */

import { Suspense } from "react";
import { trpc } from "../../../lib/trpc";
import { PageHeader, PageShell } from "../components/page-header";
import { UrlTabs } from "../components/url-tabs";
import { ResourceRowSkeleton } from "../components/resource-row";
import { CatalogTab } from "./_lib/catalog-tab";
import { SourcesTab } from "./_lib/sources-tab";
import { tabLabel } from "./_lib/catalog-model";
import { UpdatesTab } from "./updates/_lib/updates-tab";
import {
  usePackageUpdateList,
  useUpdateHolds,
} from "./updates/_lib/use-package-updates";
import { waitingUpdates } from "./updates/_lib/updates-model";
import { useT } from "../../../lib/i18n/locale-provider";
import { useConsoleRole } from "../components/side-nav-role";
import { en, fr } from "./updates/_lib/copy";
import { CATALOGS_TAB_CATALOGS } from "./_lib/sources-copy";

const UPDATES_CATALOGS = { en, fr };

const TITLE = "Marketplace";
const DESCRIPTION =
  "Packages you can install, what changed in what you installed, and where they come from.";

export default function MarketplacePage() {
  // Tab counts read the cache the tabs fill (same query keys), never a fetch
  // of their own: a count appears once its tab has loaded, and stays.
  const sources = trpc.marketplace.sources.list.useQuery(undefined, {
    enabled: false,
  });
  // The updates waiting are counted from the same read the tab, the Review
  // page and Home use: the number on the tab is the number of rows waiting.
  // Sources is a pod admin's view: a member gets the Catalog, where their
  // install is a request (Lane M), and Updates while an item of their own has
  // one: the pod lists them no other. A failed read is not "none": the tab
  // says it.
  const isAdmin = useConsoleRole() === "admin";
  const updates = usePackageUpdateList();
  const { holds } = useUpdateHolds({ enabled: isAdmin });
  const t = useT(UPDATES_CATALOGS);
  const tCatalogs = useT(CATALOGS_TAB_CATALOGS);
  const catalog = {
    key: "catalog",
    label: "Catalog",
    content: <CatalogTab />,
  };

  return (
    <PageShell>
      <PageHeader title={TITLE} description={DESCRIPTION} />
      {/* `UrlTabs` and the tabs' `?focus=` receivers read the URL. */}
      <Suspense fallback={<ResourceRowSkeleton count={4} />}>
        {isAdmin ||
        updates.isError ||
        (updates.data?.updates.length ?? 0) > 0 ? (
          <UrlTabs
            param="tab"
            aliases={{ sources: "catalogs" }}
            ariaLabel="Marketplace sections"
            tabs={[
              catalog,
              {
                key: "updates",
                label: tabLabel(
                  t("tab.updates"),
                  updates.data
                    ? waitingUpdates(updates.data.updates, holds).length +
                        (updates.data.parts?.length ?? 0)
                    : undefined
                ),
                content: <UpdatesTab admin={isAdmin} />,
              },
              ...(isAdmin
                ? [
                    {
                      key: "catalogs",
                      label: tabLabel(
                        tCatalogs("tab.label"),
                        sources.data?.length
                      ),
                      content: <SourcesTab />,
                    },
                  ]
                : []),
            ]}
          />
        ) : (
          catalog.content
        )}
      </Suspense>
    </PageShell>
  );
}
