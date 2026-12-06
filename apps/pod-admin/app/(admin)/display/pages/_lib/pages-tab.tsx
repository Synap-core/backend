"use client";

/**
 * Display › Pages: every HTML artifact of the pod and every document attached
 * to an object as its surface (`documents.adminListPages`, pod admin, every
 * space), as a gallery: its name (the door to the page in the console), its
 * type, space and how many objects carry it. With `?open=<id>`, that page in
 * the console (`page-console.tsx`): it runs in its sandboxed frame there,
 * its HTML a switch away.
 *
 * The section's second filter is Attached (`?attached=`), beside the
 * frame's Space chip (the Type chip is gone: Looks, Cells and Pages are the
 * sections, decision of the design lane, 6 Dec 2026).
 */
import { Suspense, useState } from "react";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { formatRelative } from "../../../../../lib/format";
import { kindIcon } from "../../../../_lib/object/kind-icon";
import { FilterChip, ListCard } from "../../../components/list-page";
import { GALLERY_GRID, GalleryCard } from "../../../components/gallery-card";
import { PageSkeleton } from "../../../components/page-header";
import { StatusPill } from "../../../components/status-pill";
import { CATALOGS as DISPLAY } from "../../_lib/copy";
import { filtersOf } from "../../_lib/console/console-filters";
import { useConsoleQuery } from "../../_lib/console/use-console-query";
import { DisplayFilters, useDisplaySearch } from "../../_lib/display-shell";
import { consoleItemHref } from "../../_lib/display-tabs";
import { CATALOGS } from "./copy";
import { PageConsole } from "./page-console";
import { pageSecondary, pageTitle, type AttachedFilter } from "./pages-model";
import { ATTACHED_PARAM, PAGES_LIMIT, usePages } from "./use-pages";

const PageIcon = kindIcon("document");

export function PagesTab() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PagesInner />
    </Suspense>
  );
}

function PagesInner() {
  const t = useT(CATALOGS);
  const shell = useT(DISPLAY);
  const { query, open } = useConsoleQuery();
  const filters = filtersOf(query);
  const [offset, setOffset] = useState(0);
  // A new filter or search starts the list over.
  const search = useDisplaySearch();
  const key = JSON.stringify([filters, search]);
  const [filtered, setFiltered] = useState(key);
  if (filtered !== key) {
    setFiltered(key);
    setOffset(0);
  }
  const pages = usePages({ offset });
  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const spaceName = (id: string | null) =>
    id === null
      ? null
      : ((spaces.data ?? []).find((s) => s.id === id)?.name ?? null);
  const words = {
    html: t("type.html"),
    document: t("type.document"),
    podWide: t("row.podWide"),
    attachedTo: (n: number) => t("row.attachedTo", { n }),
    notAttached: t("row.notAttached"),
    changed: (when: string) => t("row.changed", { when }),
  };

  const chips = (
    <DisplayFilters>
      <FilterChip<AttachedFilter>
        label={t("filter.attached")}
        allLabel={t("filter.attached.all")}
        param={ATTACHED_PARAM}
        value={pages.attached}
        showCount={false}
        options={[
          { id: "yes", label: t("attached.yes") },
          { id: "no", label: t("attached.no") },
        ]}
      />
    </DisplayFilters>
  );

  if (open) {
    return (
      <>
        {chips}
        <PageConsole
          key={open}
          id={open}
          row={pages.rows.find((r) => r.id === open) ?? null}
          back={{
            href: consoleItemHref("pages", null, filters),
            label: shell("console.back", { section: shell("section.pages") }),
          }}
          spaceName={spaceName}
        />
      </>
    );
  }

  return (
    <>
      {chips}
      <ListCard
        variant="flat"
        title={t("list.title")}
        hint={t("list.hint")}
        count={pages.total}
        loading={pages.page.isLoading}
        isError={pages.page.isError}
        onRetry={() => void pages.page.refetch()}
        errorMessage={t("list.failed")}
        rowCount={pages.rows.length}
        emptyMessage={
          pages.filtered ? t("list.emptyFiltered") : t("list.empty")
        }
        skeletonRows={5}
        pagination={{
          kind: "offset",
          offset,
          limit: PAGES_LIMIT,
          total: pages.total ?? 0,
          onOffsetChange: setOffset,
        }}
      >
        <div className={GALLERY_GRID}>
          {pages.rows.map((row) => (
            <GalleryCard
              key={row.id}
              href={consoleItemHref("pages", row.id, filters)}
              Icon={PageIcon}
              title={pageTitle(row, t("row.untitled"))}
              chip={row.type === "html" ? words.html : words.document}
              description={pageSecondary(
                row,
                formatRelative(row.updatedAt),
                words,
                { withType: false }
              )}
              foot={
                row.attachedCount > 0 ? (
                  <StatusPill kind="healthy" label={t("mark.attached")} />
                ) : undefined
              }
            />
          ))}
        </div>
      </ListCard>
    </>
  );
}
