"use client";

/**
 * Display › Cells: every cell this pod can draw, built-in and custom, as a
 * gallery: each tile a small render of the cell (a custom module cell; a
 * built-in is host code the app draws, so it shows its mark), the cell
 * kind's icon and colour, its name (the door to the cell's own page,
 * `CellItem`, `/building-blocks/cells/<key>`), whether it is custom or
 * built-in, and where it is used. An old address `?open=<key>` lands on that
 * page. Retire is on the cell's page, in its ⋯ menu.
 *
 * The section's second filter is Origin (`?origin=`), beside the frame's
 * Space chip. A failed read of the custom cells or of where cells are used
 * is said under the list with Try again; the built-in cells stay listed
 * (one failure never blanks a page).
 */
import { Button } from "@heroui/react";
import { buildActionLabel } from "@synap-core/types/vocabulary";
import { Blocks, Box } from "lucide-react";
import Link from "next/link";
import { Suspense, useState } from "react";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { objectMark } from "../../../../_lib/object/kind-icon";
import { FilterChip, ListCard } from "../../../components/list-page";
import { PageSkeleton } from "../../../components/page-header";
import { GALLERY_MASONRY, GalleryCard } from "../../../components/gallery-card";
import { ResourceRowError } from "../../../components/resource-row";
import { CellThumb, ThumbFrames } from "../../_lib/console/cell-thumb";
import { filtersOf } from "../../_lib/console/console-filters";
import {
  useConsoleQuery,
  useOpenRedirect,
} from "../../_lib/console/use-console-query";
import { CATALOGS as DISPLAY_CATALOGS } from "../../_lib/copy";
import { DisplayFilters, NoMatch } from "../../_lib/display-shell";
import { consoleItemHref } from "../../_lib/display-tabs";
import { CATALOGS } from "./_lib/copy";
import { cellsListState, usesSummary, type CellRow } from "./_lib/cells-model";
import { ORIGINS, ORIGIN_PARAM, useCells } from "./_lib/use-cells";

const PAGE_SIZE = 24;

export default function DisplayCellsPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <CellsInner />
    </Suspense>
  );
}

/** The cell kind's mark, worn by every tile (its word says Custom or Built-in). */
const CELL_MARK = objectMark("cell");

function CellsInner() {
  useOpenRedirect("cells");
  const t = useT(CATALOGS);
  const shell = useT(DISPLAY_CATALOGS);
  const { query } = useConsoleQuery();
  const cells = useCells();
  const filters = filtersOf(query);
  const [offset, setOffset] = useState(0);

  const shown = cells.shown;
  // A filter that shrank the list below this page starts it over.
  const start = offset < shown.length ? offset : 0;
  const page = shown.slice(start, start + PAGE_SIZE);

  function usageWords(row: CellRow): string | null {
    if (row.usage.kind === "unknown") return null;
    const { uses, partial } = row.usage;
    if (uses.length === 0) {
      return t(partial ? "cells.unused.partial" : "cells.unused");
    }
    const { names, more } = usesSummary(uses);
    return more > 0
      ? t("cells.used.more", { names: names.join(", "), more: String(more) })
      : t("cells.used", { names: names.join(", ") });
  }

  const failures = cellsListState({
    customFailed: cells.custom.isError,
    usageFailed: cells.usage.read === "failed",
    origin: cells.origin,
    whereFailed: cells.whereState === "failed",
  });

  const chips = (
    <DisplayFilters>
      <FilterChip
        label={t("cells.filter.origin")}
        allLabel={t("cells.filter.anyOrigin")}
        param={ORIGIN_PARAM}
        value={cells.origin}
        options={ORIGINS.map((o) => ({
          id: o,
          label: t(`cells.origin.${o}`),
          icon: o === "custom" ? Blocks : Box,
          count: cells.rows.filter((r) => r.origin === o).length,
        }))}
      />
    </DisplayFilters>
  );

  return (
    <>
      {chips}
      <ListCard
        variant="flat"
        hideTitle
        title={t("cells.title")}
        hint={t("cells.hint")}
        count={shown.length}
        actions={
          <Button as={Link} href="/make" size="sm" variant="flat" radius="md">
            {buildActionLabel({ action: "create", objectKind: "cell" })}
          </Button>
        }
        loading={cells.custom.isLoading || cells.whereState === "loading"}
        isError={failures.listError}
        onRetry={() => {
          if (cells.whereState === "failed") cells.retryWhere();
          if (cells.custom.isError) void cells.custom.refetch();
        }}
        errorMessage={
          cells.whereState === "failed"
            ? shell("scope.failed")
            : t("cells.custom.failed.only")
        }
        rowCount={page.length}
        emptyMessage={
          cells.rows.length === 0 ? (
            t("cells.empty")
          ) : (
            <NoMatch place="cells" message={t("cells.noMatch")} />
          )
        }
        pagination={{
          kind: "offset",
          offset: start,
          limit: PAGE_SIZE,
          total: shown.length,
          onOffsetChange: setOffset,
        }}
        footer={
          failures.customLine || failures.usageLine ? (
            <div className="flex flex-col gap-2 pt-3">
              {failures.customLine && (
                <ResourceRowError
                  message={t("cells.custom.failed")}
                  onRetry={() => void cells.custom.refetch()}
                />
              )}
              {failures.usageLine && (
                <ResourceRowError
                  message={t("cells.usage.failed")}
                  onRetry={() => void cells.usageQuery.refetch()}
                />
              )}
            </div>
          ) : undefined
        }
      >
        <ThumbFrames order={page.map((r) => r.id)}>
          <div className={GALLERY_MASONRY}>
            {page.map((row) => {
              return (
                <GalleryCard
                  key={row.id}
                  href={consoleItemHref("cells", row.key, filters)}
                  Icon={CELL_MARK.Icon}
                  color={CELL_MARK.color}
                  title={row.name}
                  chip={t(`cells.origin.${row.origin}`)}
                  description={row.description ?? undefined}
                  foot={
                    <span className="truncate">
                      {[
                        row.origin === "custom"
                          ? cells.spaceName(row.workspaceId)
                          : null,
                        usageWords(row),
                      ]
                        .filter((s): s is string => !!s)
                        .join(" · ")}
                    </span>
                  }
                  preview={
                    <CellThumb
                      id={row.id}
                      cellKey={row.origin === "custom" ? row.key : null}
                      Icon={CELL_MARK.Icon}
                      color={CELL_MARK.color}
                      title={row.name}
                    />
                  }
                />
              );
            })}
          </div>
        </ThumbFrames>
      </ListCard>
    </>
  );
}
