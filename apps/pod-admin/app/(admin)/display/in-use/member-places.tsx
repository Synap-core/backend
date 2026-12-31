"use client";

/**
 * Building blocks › In use for a member: each place they can see that a cell
 * draws (`surfaces.usageHealth`, floored on them), read only. A view or an
 * object opens itself; a kind's or a space's look opens the cell that draws
 * it (those pages are a pod admin's).
 */
import { Blocks } from "lucide-react";
import { useRouter } from "next/navigation";
import { Suspense, useState } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { openT } from "../../../open/copy";
import {
  cellPlacements,
  type CellUsageReport,
} from "../../../open/_views/cell-page-model";
import { ListCard } from "../../components/list-page";
import { filterBySearch } from "../../components/list-search";
import { PageSkeleton } from "../../components/page-header";
import { ResourceRow, ResourceRowError } from "../../components/resource-row";
import { useCells } from "../blocks/cells/_lib/use-cells";
import { CATALOGS } from "../_lib/copy";
import { useDisplaySearch } from "../_lib/display-shell";
import { consoleItemHref } from "../_lib/display-tabs";

const PAGE_SIZE = 50;

export function MemberPlaces() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Places />
    </Suspense>
  );
}

function Places() {
  const t = useT(CATALOGS);
  const open = openT();
  const router = useRouter();
  const query = useDisplaySearch();
  const cells = useCells();
  const [offset, setOffset] = useState(0);
  // A new search starts the list over.
  const [searched, setSearched] = useState(query);
  if (searched !== query) {
    setSearched(query);
    setOffset(0);
  }
  const usage = cells.usageQuery;
  const report = usage.data as CellUsageReport | undefined;
  const words = {
    view: open("cell.placed.view"),
    kind: open("cell.placed.kind"),
    space: open("cell.placed.space"),
    object: open("cell.placed.object"),
  };
  // One row per key: the first is the custom cell that shadows a built-in.
  const byKey = cells.rows.filter(
    (c, i) => cells.rows.findIndex((o) => o.key === c.key) === i
  );
  const places = report
    ? byKey.flatMap((cell) =>
        cellPlacements(report, cell.key).items.map((item) => ({
          key: `${cell.key}:${item.key}`,
          name: item.name,
          cell: cell.name,
          what: words[item.what],
          href:
            (item.what === "view" || item.what === "object") && item.href
              ? item.href
              : consoleItemHref("cells", cell.key),
        }))
      )
    : [];
  const shown = filterBySearch(places, query, (p) => [p.name, p.cell]);
  const start = offset < shown.length ? offset : 0;
  const page = shown.slice(start, start + PAGE_SIZE);
  const partial = (report?.unavailable?.length ?? 0) > 0;

  return (
    <ListCard
      variant="flat"
      hideTitle
      title={t("inUse.title")}
      count={report && !partial ? shown.length : null}
      loading={cells.custom.isLoading || usage.isLoading}
      isError={cells.custom.isError || usage.isError}
      onRetry={() => {
        void cells.custom.refetch();
        void usage.refetch();
      }}
      errorMessage={open("cell.placed.failed")}
      rowCount={page.length}
      emptyMessage={places.length === 0 ? t("inUse.empty") : t("inUse.noMatch")}
      pagination={{
        kind: "offset",
        offset: start,
        limit: PAGE_SIZE,
        total: shown.length,
        onOffsetChange: setOffset,
      }}
      footer={
        partial ? (
          <div className="pt-3">
            <ResourceRowError
              compact
              message={open("cell.placed.partial")}
              onRetry={() => void usage.refetch()}
            />
          </div>
        ) : undefined
      }
    >
      <ul
        className="-mx-2 flex flex-col divide-y divide-foreground/[0.05]"
        aria-label={t("inUse.title")}
      >
        {page.map((place) => (
          <li key={place.key}>
            <ResourceRow
              Icon={Blocks}
              primary={place.name}
              secondary={t("inUse.drawnBy", {
                what: place.what,
                cell: place.cell,
              })}
              onSelect={() => router.push(place.href)}
              wrap
            />
          </li>
        ))}
      </ul>
    </ListCard>
  );
}
