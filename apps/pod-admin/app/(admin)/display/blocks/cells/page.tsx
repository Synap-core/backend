"use client";

/**
 * Display › Building blocks › Cells: every cell this pod can draw, built-in
 * and custom, and where each is used; each opens its own page
 * (`/open/cell/<key>`: what it is, where it is placed, what it may read,
 * drawn in its frame when this console can run it); Retire on a custom cell
 * of one space (`_lib/cells-model.ts` says which and why). The list kit's
 * shape: ONE toolbar row (search, the Origin chip, the part and gallery /
 * list switches) and a `ListCard`, drawn as cards or rows. A failed read of
 * the custom cells or of where cells are used is said under the list with
 * Retry; the built-in cells stay listed (one failure never blanks a page).
 */
import { Button, addToast } from "@heroui/react";
import { Blocks, Box } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { errorDetail } from "../../../../_lib/copy-button";
import { ConfirmModal } from "../../../components/confirm-modal";
import {
  FilterChip,
  ListCard,
  ListToolbar,
} from "../../../components/list-page";
import { filterBySearch } from "../../../components/list-search";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../../components/list-search-box";
import { PageSkeleton } from "../../../components/page-header";
import { GALLERY_GRID, GalleryCard } from "../../../components/gallery-card";
import {
  ResourceRow,
  ResourceRowError,
} from "../../../components/resource-row";
import { DisplayToolbarEnd } from "../../_lib/display-toolbar";
import { useDisplayLayout } from "../../_lib/use-display-layout";
import { CATALOGS } from "./_lib/copy";
import {
  builtInCells,
  cellHref,
  cellRows,
  cellsListState,
  usesSummary,
  type CellOrigin,
  type CellRow,
  type UsageRead,
} from "./_lib/cells-model";

const PAGE_SIZE = 50;
const ORIGINS: readonly CellOrigin[] = ["custom", "built-in"];

function originOf(raw: string | null): CellOrigin | null {
  return ORIGINS.find((o) => o === raw) ?? null;
}

export default function DisplayCellsPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <CellsInner />
    </Suspense>
  );
}

function CellsInner() {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const router = useRouter();
  const { layout } = useDisplayLayout();
  const search = useDebouncedQuery();
  const origin = originOf(useSearchParams().get("origin"));
  const custom = trpc.widgetDefinitions.listMeta.useQuery(undefined, {
    staleTime: 60_000,
  });
  const usageQuery = trpc.surfaces.usageHealth.useQuery(undefined, {
    staleTime: 60_000,
  });
  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const [offset, setOffset] = useState(0);
  const [confirming, setConfirming] = useState<CellRow | null>(null);
  const [retiring, setRetiring] = useState<string | null>(null);

  const builtIns = useMemo(() => builtInCells(), []);
  const usage = useMemo<UsageRead>(
    () =>
      usageQuery.isLoading
        ? { read: "loading" }
        : usageQuery.isError || !usageQuery.data
          ? { read: "failed" }
          : { read: "ok", report: usageQuery.data },
    [usageQuery.isLoading, usageQuery.isError, usageQuery.data]
  );
  const rows = useMemo(
    () => cellRows({ builtIns, custom: custom.data ?? [], usage }),
    [builtIns, custom.data, usage]
  );
  const spaceName = useMemo(() => {
    const byId = new Map((spaces.data ?? []).map((s) => [s.id, s.name]));
    return (id: string | null) =>
      id === null
        ? t("cells.space.pod")
        : (byId.get(id) ??
          t(spaces.isError ? "cells.space.unread" : "cells.space.one"));
  }, [spaces.data, spaces.isError, t]);

  const shown = useMemo(
    () =>
      filterBySearch(
        rows.filter((r) => origin === null || r.origin === origin),
        search.query,
        (r) => [r.name, r.key, r.description ?? ""]
      ),
    [rows, origin, search.query]
  );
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

  const retireLabel = resolveActionLabel("retire", "imperative");
  const openCell = (row: CellRow) => {
    const href = cellHref(row);
    return href ? () => router.push(href) : undefined;
  };
  const retireButton = (row: CellRow) =>
    row.retirable ? (
      <Button
        size="sm"
        radius="md"
        variant="light"
        isDisabled={retiring !== null}
        isLoading={retiring === row.id}
        onPress={() => setConfirming(row)}
      >
        {retireLabel}
      </Button>
    ) : undefined;
  const failures = cellsListState({
    customFailed: custom.isError,
    usageFailed: usage.read === "failed",
    origin,
  });

  return (
    <>
      <ListToolbar
        search={
          <ListSearch
            value={search.input}
            onChange={(v) => {
              setOffset(0);
              search.setInput(v);
            }}
            label={t("cells.search")}
            className=""
          />
        }
        tabs={<DisplayToolbarEnd />}
        filters={
          <FilterChip<CellOrigin>
            label={t("cells.filter.origin")}
            allLabel={t("cells.filter.anyOrigin")}
            param="origin"
            value={origin}
            options={ORIGINS.map((o) => ({
              id: o,
              label: t(`cells.origin.${o}`),
              icon: o === "custom" ? Blocks : Box,
              count: rows.filter((r) => r.origin === o).length,
            }))}
          />
        }
      />

      <ListCard
        title={t("cells.title")}
        hint={t("cells.hint")}
        count={shown.length}
        loading={custom.isLoading}
        isError={failures.listError}
        onRetry={() => void custom.refetch()}
        errorMessage={t("cells.custom.failed.only")}
        rowCount={page.length}
        emptyMessage={rows.length === 0 ? t("cells.empty") : t("cells.noMatch")}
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
                  onRetry={() => void custom.refetch()}
                />
              )}
              {failures.usageLine && (
                <ResourceRowError
                  message={t("cells.usage.failed")}
                  onRetry={() => void usageQuery.refetch()}
                />
              )}
            </div>
          ) : undefined
        }
      >
        {layout === "gallery" ? (
          <div className={GALLERY_GRID}>
            {page.map((row) => (
              <GalleryCard
                key={row.id}
                href={cellHref(row) ?? undefined}
                Icon={row.origin === "custom" ? Blocks : Box}
                title={row.name}
                chip={t(`cells.origin.${row.origin}`)}
                description={row.description ?? t("cells.noDescription")}
                foot={
                  <span className="truncate">
                    {[
                      row.origin === "custom"
                        ? spaceName(row.workspaceId)
                        : null,
                      usageWords(row),
                    ]
                      .filter((s): s is string => !!s)
                      .join(" · ")}
                  </span>
                }
                actions={retireButton(row)}
              />
            ))}
          </div>
        ) : (
          <div className="-mx-2 divide-y divide-foreground/[0.05]">
            {page.map((row) => (
              <ResourceRow
                key={row.id}
                Icon={row.origin === "custom" ? Blocks : Box}
                primary={row.name}
                secondary={[
                  t(`cells.origin.${row.origin}`),
                  ...(row.origin === "custom"
                    ? [spaceName(row.workspaceId)]
                    : []),
                  usageWords(row),
                ]
                  .filter((s): s is string => !!s)
                  .join(" · ")}
                onSelect={openCell(row)}
                actions={retireButton(row)}
                wrap
              />
            ))}
          </div>
        )}
      </ListCard>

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
    </>
  );
}
