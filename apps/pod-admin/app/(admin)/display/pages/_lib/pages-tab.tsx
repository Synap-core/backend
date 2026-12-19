"use client";

/**
 * Display › Pages: every HTML artifact of the pod and every document attached
 * to an object as its surface (`documents.adminListPages`, pod admin, every
 * space), as a gallery: its name (the door to the page's own page,
 * `PageItem`, `/display/pages/<id>`: it runs in its sandboxed frame there,
 * its HTML a switch away), its type, space and how many objects carry it.
 * An old address `?open=<id>` lands on that page.
 *
 * The section's second filter is Attached (`?attached=`), beside the
 * frame's Space chip.
 */
import { Suspense, useState } from "react";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { formatRelative } from "../../../../../lib/format";
import { CardPreview, typeMark } from "../../../components/card-preview";
import { FilterChip, ListCard } from "../../../components/list-page";
import { GALLERY_GRID, GalleryCard } from "../../../components/gallery-card";
import { PageSkeleton } from "../../../components/page-header";
import { StatusPill } from "../../../components/status-pill";
import { CATALOGS as DISPLAY } from "../../_lib/copy";
import { filtersOf } from "../../_lib/console/console-filters";
import type { ConsoleBack } from "../../_lib/console/object-console";
import {
  useConsoleQuery,
  useOpenRedirect,
} from "../../_lib/console/use-console-query";
import {
  DisplayFilters,
  NoMatch,
  useDisplaySearch,
} from "../../_lib/display-shell";
import { consoleItemHref } from "../../_lib/display-tabs";
import { CATALOGS } from "./copy";
import { PageConsole } from "./page-console";
import {
  pageSecondary,
  pageSpaceWord,
  pageTitle,
  type AttachedFilter,
} from "./pages-model";
import { ATTACHED_PARAM, PAGES_LIMIT, usePages } from "./use-pages";

export function PagesTab() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PagesInner />
    </Suspense>
  );
}

function PagesInner() {
  useOpenRedirect("pages");
  const t = useT(CATALOGS);
  const { query } = useConsoleQuery();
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
          pages.filtered ? (
            <NoMatch place="pages" message={t("list.emptyFiltered")} />
          ) : (
            t("list.empty")
          )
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
          {pages.rows.map((row) => {
            const mark = typeMark(
              "document",
              row.type,
              row.type === "html" ? words.html : words.document
            );
            return (
              <GalleryCard
                key={row.id}
                href={consoleItemHref("pages", row.id, filters)}
                Icon={mark.Icon}
                color={mark.color}
                title={pageTitle(row, t("row.untitled"))}
                chip={mark.word}
                preview={<CardPreview mark={mark} />}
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
            );
          })}
        </div>
      </ListCard>
    </>
  );
}

/**
 * One page as its own page (`/display/pages/<id>`): the page console at full
 * width, its trail back to Pages with the filters it was opened from. Its row
 * (attached count, space name) comes from the list's first page when it is
 * there; otherwise the page's own read answers, and its space is named from
 * the spaces list, or said unknown or failed (code review U5).
 */
export function PageItem({ id }: { id: string }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PageItemInner id={id} />
    </Suspense>
  );
}

function PageItemInner({ id }: { id: string }) {
  const t = useT(CATALOGS);
  const shell = useT(DISPLAY);
  const { query } = useConsoleQuery();
  const pages = usePages();
  const row = pages.rows.find((r) => r.id === id) ?? null;
  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const back: ConsoleBack = {
    href: consoleItemHref("pages", null, filtersOf(query)),
    label: shell("section.pages"),
    section: "pages",
  };
  const spaceWord = (workspaceId: string | null): string =>
    pageSpaceWord(
      workspaceId,
      { row, spaces },
      {
        podWide: t("row.podWide"),
        failed: t("row.spaceFailed"),
        unknown: t("row.spaceUnknown"),
      }
    );
  return (
    <PageConsole key={id} id={id} row={row} back={back} spaceWord={spaceWord} />
  );
}
