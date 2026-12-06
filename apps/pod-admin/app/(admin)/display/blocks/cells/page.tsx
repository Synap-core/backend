"use client";

/**
 * Display › Cells: every cell this pod can draw, built-in and custom. With
 * no item open, a gallery: each tile a small render of the cell (a custom
 * module cell; a built-in is host code the app draws, so it shows its
 * mark), its name (the door to the cell in the console), whether it is
 * custom or built-in, and where it is used. With `?open=<key>`, that cell in
 * the console (`_lib/cell-console.tsx`). Retire (a custom cell of one space,
 * `_lib/cells-model.ts` says which and why) is in the open cell's ⋯ menu.
 *
 * The section's second filter is Origin (`?origin=`), beside the frame's
 * Space chip. A failed read of the custom cells or of where cells are used
 * is said under the list with Try again; the built-in cells stay listed
 * (one failure never blanks a page).
 */
import { addToast } from "@heroui/react";
import { Blocks, Box } from "lucide-react";
import { Suspense, useState } from "react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { errorDetail } from "../../../../_lib/copy-button";
import { ConfirmModal } from "../../../components/confirm-modal";
import { FilterChip, ListCard } from "../../../components/list-page";
import { PageSkeleton } from "../../../components/page-header";
import { GALLERY_GRID, GalleryCard } from "../../../components/gallery-card";
import { ResourceRowError } from "../../../components/resource-row";
import { CATALOGS as DISPLAY } from "../../_lib/copy";
import { CellThumb } from "../../_lib/console/cell-thumb";
import { filtersOf } from "../../_lib/console/console-filters";
import { useConsoleQuery } from "../../_lib/console/use-console-query";
import { DisplayFilters } from "../../_lib/display-shell";
import { consoleItemHref } from "../../_lib/display-tabs";
import { CellConsole } from "./_lib/cell-console";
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

function CellsInner() {
  const t = useT(CATALOGS);
  const shell = useT(DISPLAY);
  const utils = trpc.useUtils();
  const { query, open } = useConsoleQuery();
  const cells = useCells();
  const filters = filtersOf(query);
  const [offset, setOffset] = useState(0);
  const [confirming, setConfirming] = useState<CellRow | null>(null);
  const [retiring, setRetiring] = useState<string | null>(null);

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

  async function retire(row: CellRow) {
    if (!row.workspaceId) return;
    setRetiring(row.id);
    try {
      await utils.client.widgetDefinitions.deactivate.mutate(
        { typeKey: row.key },
        { context: { workspaceId: row.workspaceId } }
      );
      addToast({
        title: t("cells.retire.done", { name: row.name }),
        color: "success",
      });
      void utils.widgetDefinitions.invalidate();
      void utils.surfaces.usageHealth.invalidate();
    } catch (err) {
      addToast({
        title: t("cells.retire.failed", { name: row.name }),
        description: errorDetail(err),
        color: "danger",
      });
    } finally {
      setRetiring(null);
      setConfirming(null);
    }
  }

  const failures = cellsListState({
    customFailed: cells.custom.isError,
    usageFailed: cells.usage.read === "failed",
    origin: cells.origin,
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

  const retireLabel = resolveActionLabel("retire", "imperative");
  const confirm = (
    <ConfirmModal
      isOpen={confirming !== null}
      onClose={() => setConfirming(null)}
      onConfirm={() => confirming && void retire(confirming)}
      title={t("cells.retire.title", { name: confirming?.name ?? "" })}
      consequence={t("cells.retire.consequence")}
      confirmLabel={retireLabel}
      isPending={confirming !== null && retiring === confirming.id}
      confirmColor="danger"
    />
  );

  if (open) {
    const row = cells.rows.find((r) => r.key === open);
    const back = {
      href: consoleItemHref("cells", null, filters),
      label: shell("console.back", { section: shell("section.cells") }),
    };
    return (
      <>
        {chips}
        {row ? (
          <CellConsole
            key={row.key}
            row={row}
            back={back}
            spaceName={cells.spaceName}
            contentKind={cells.contentKinds.get(row.key) ?? null}
            onRetire={() => setConfirming(row)}
          />
        ) : cells.custom.isLoading ? (
          <PageSkeleton />
        ) : (
          <ListCard
            variant="flat"
            title={t("cells.title")}
            loading={false}
            isError={cells.custom.isError}
            onRetry={() => void cells.custom.refetch()}
            errorMessage={t("cells.custom.failed.only")}
            rowCount={0}
            emptyMessage={shell("console.notFound")}
          >
            {null}
          </ListCard>
        )}
        {confirm}
      </>
    );
  }

  return (
    <>
      {chips}
      <ListCard
        variant="flat"
        title={t("cells.title")}
        hint={t("cells.hint")}
        count={shown.length}
        loading={cells.custom.isLoading}
        isError={failures.listError}
        onRetry={() => void cells.custom.refetch()}
        errorMessage={t("cells.custom.failed.only")}
        rowCount={page.length}
        emptyMessage={
          cells.rows.length === 0 ? t("cells.empty") : t("cells.noMatch")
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
        <div className={GALLERY_GRID}>
          {page.map((row) => {
            const Icon = row.origin === "custom" ? Blocks : Box;
            return (
              <GalleryCard
                key={row.id}
                href={consoleItemHref("cells", row.key, filters)}
                Icon={Icon}
                title={row.name}
                chip={t(`cells.origin.${row.origin}`)}
                description={row.description ?? t("cells.noDescription")}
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
                    cellKey={row.origin === "custom" ? row.key : null}
                    Icon={Icon}
                    label={t(`cells.origin.${row.origin}`)}
                    title={row.name}
                  />
                }
              />
            );
          })}
        </div>
      </ListCard>
      {confirm}
    </>
  );
}
