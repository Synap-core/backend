"use client";

/**
 * Interfaces: what a person opens and shares. This screen renders the pod's
 * interfaces so the reader can open an app or a page: the apps in one row,
 * the Pages list (the same one as `/pages`, capped), and one line on what
 * draws them.
 */
import { navHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { PageHeader, PageShell } from "../../components/page-header";
import { SectionHead } from "../../components/section-head";
import { PagesSection } from "../../documents/_lib/documents-page";
import { AppTile } from "./app-tile";
import { AppsStates } from "./apps-states";
import { CATALOGS } from "./copy";
import { ReadyMadeButton } from "./ready-made-button";
import { RendererLine } from "./renderer-line";
import { useApps } from "./use-apps";

export function InterfacesPage() {
  const t = useT(CATALOGS);
  const apps = useApps();
  // A count is stated only when both sources were read.
  const complete = !apps.loading && !apps.madeFailed && !apps.connectedFailed;
  return (
    <PageShell width="wide">
      <PageHeader
        title={t("interfaces.title")}
        description={t("interfaces.description")}
        actions={<ReadyMadeButton />}
      />
      <div className="flex flex-col gap-8">
        <section className="flex flex-col gap-3">
          <SectionHead
            title={t("apps.title")}
            fact={complete ? apps.tiles.length : null}
            door={{
              href: navHref("yourApps"),
              label: t("apps.showAll"),
            }}
          />
          <AppsStates apps={apps}>
            {/* The row itself takes focus, so the arrow keys scroll it. */}
            <ul
              tabIndex={0}
              aria-label={t("apps.row")}
              className="-mx-1 flex snap-x gap-1 overflow-x-auto px-1 pb-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              {apps.tiles.map((app) => (
                <AppTile key={app.key} app={app} />
              ))}
            </ul>
          </AppsStates>
        </section>
        <PagesSection />
        <RendererLine />
      </div>
    </PageShell>
  );
}
