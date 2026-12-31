"use client";

/** Every app as the same tile, in a wrapping grid, searchable by name. */
import { Button } from "@heroui/react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { filterBySearch } from "../../components/list-search";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../components/list-search-box";
import { PageHeader, PageShell } from "../../components/page-header";
import { ResourceRowEmpty } from "../../components/resource-row";
import { AppTile } from "./app-tile";
import { AppsStates } from "./apps-states";
import { ReadyMadeButton } from "./ready-made-button";
import { CATALOGS } from "./copy";
import { useApps } from "./use-apps";

export function AppsPage() {
  const t = useT(CATALOGS);
  const apps = useApps();
  const search = useDebouncedQuery();
  const shown = filterBySearch(apps.tiles, search.query, (a) => [a.name]);
  return (
    <PageShell width="wide">
      <PageHeader
        title={t("apps.title")}
        description={t("apps.description")}
        actions={<ReadyMadeButton />}
      />
      {apps.tiles.length > 0 && (
        <ListSearch
          value={search.input}
          onChange={search.setInput}
          label={t("apps.search")}
        />
      )}
      <div className="flex flex-col gap-3">
        <AppsStates apps={apps}>
          {shown.length > 0 ? (
            <ul className="flex flex-wrap gap-1" aria-label={t("apps.row")}>
              {shown.map((app) => (
                <AppTile key={app.key} app={app} />
              ))}
            </ul>
          ) : (
            <div className="flex flex-col items-center gap-2">
              <ResourceRowEmpty message={t("apps.noMatch")} />
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={() => search.setInput("")}
              >
                {t("apps.clear")}
              </Button>
            </div>
          )}
        </AppsStates>
      </div>
    </PageShell>
  );
}
