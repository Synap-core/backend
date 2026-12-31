"use client";

/**
 * Views for a member: the views they can open (`views.list`, their own floor),
 * read only. The door has no search and no count, so the page reads one batch
 * of the most recently changed, filters it here, and says when there are more
 * than it holds. Space names are their own spaces' (`workspaces.list`).
 */
import { Button } from "@heroui/react";
import { useEffect, useMemo, useState } from "react";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { readRenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import { FilterChip, ListCard } from "../../../components/list-page";
import { GALLERY_GRID } from "../../../components/gallery-card";
import { filterBySearch } from "../../../components/list-search";
import { whereState } from "../../_lib/console/display-where";
import { useDisplayWhere } from "../../_lib/console/use-display-where";
import { usePlaceSpaces } from "../../_lib/console/use-place-spaces";
import { DisplayFilters, useDisplaySearch } from "../../_lib/display-shell";
import { useDisplayLayout } from "../../_lib/use-display-layout";
import { CATALOGS } from "./copy";
import { ViewCard, ViewRowView, viewName } from "./view-items";
import {
  drawsViewHere,
  layoutOptions,
  memberViewsInput,
  type AdminViewRow,
} from "./views-model";

const LIMIT = 50;

export function MemberViews() {
  const t = useT(CATALOGS);
  const query = useDisplaySearch();
  const { where, retry } = useDisplayWhere();
  const { layout } = useDisplayLayout();
  const [type, setType] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  // A new search or another place starts the list over, as the admin's does.
  const listKey = `${query}\u0000${JSON.stringify(where)}`;
  const [searched, setSearched] = useState(listKey);
  if (searched !== listKey) {
    setSearched(listKey);
    setOffset(0);
  }

  const input = memberViewsInput(where);
  const list = trpc.views.list.useQuery(input ?? { limit: 1 }, {
    enabled: input !== null,
    staleTime: 15_000,
  });
  const spaces = usePlaceSpaces();
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const parsed = readRenderersStatus(status.data);
  const statusFailed = status.isError || (!!status.data && !parsed);

  useEffect(() => {
    if (list.error) redirectToLoginIfUnauthorized(list.error);
  }, [list.error]);

  const rows = useMemo(() => {
    const names = new Map((spaces.data ?? []).map((s) => [s.id, s.name]));
    return (list.data?.items ?? []).map((v): AdminViewRow => ({
      id: v.id,
      name: v.name,
      type: v.type,
      workspaceId: v.workspaceId,
      workspaceName: v.workspaceId ? (names.get(v.workspaceId) ?? null) : null,
      updatedAt: v.updatedAt,
      render: (v.config as { render?: unknown } | null)?.render ?? null,
    }));
  }, [list.data, spaces.data]);
  const capped = list.data?.pagination.hasMore === true;
  const types = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
    return [...counts].map(([t, count]) => ({ type: t, count }));
  }, [rows]);
  const shown = filterBySearch(
    rows.filter((r) => type === null || r.type === type),
    query,
    (r) => [viewName(r, t("row.untitled"))]
  );
  // A filter that shrank the list below this page starts it over.
  const start = offset < shown.length ? offset : 0;
  const page = shown.slice(start, start + LIMIT);
  const state = whereState(where);
  const filtered = !!query || type !== null || where.kind !== "all";

  return (
    <>
      <DisplayFilters>
        <FilterChip
          label={t("filter.type")}
          allLabel={t("filter.type.all")}
          value={type}
          onChange={(next) => {
            setOffset(0);
            setType(next);
          }}
          allCount={list.data && !capped ? rows.length : null}
          options={layoutOptions(types).map((c) => ({
            id: c.type,
            label: humanizeToken(c.type),
            count: capped ? undefined : c.count,
          }))}
        />
      </DisplayFilters>
      <ListCard
        variant="flat"
        hideTitle
        title={t("list.title")}
        count={list.data && !capped ? shown.length : null}
        loading={list.isLoading || state === "loading"}
        isError={list.isError || state === "failed"}
        onRetry={() => (state === "failed" ? retry() : void list.refetch())}
        errorMessage={t("list.failed")}
        rowCount={page.length}
        emptyMessage={
          filtered ? t("list.emptyFiltered") : t("list.empty.member")
        }
        skeletonRows={6}
        hint={
          capped ? (
            t("list.capped", { n: rows.length })
          ) : statusFailed ? (
            <span className="inline-flex items-center gap-2">
              {t("notice.statusFailed")}
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={() => void status.refetch()}
              >
                {t("notice.retry")}
              </Button>
            </span>
          ) : null
        }
        pagination={{
          kind: "offset",
          offset: start,
          limit: LIMIT,
          total: shown.length,
          onOffsetChange: setOffset,
        }}
      >
        {layout === "gallery" ? (
          <ul className={GALLERY_GRID} aria-label={t("list.title")}>
            {page.map((row) => (
              <ViewCard
                key={row.id}
                row={row}
                drawn={parsed ? drawsViewHere(parsed, row) : null}
              />
            ))}
          </ul>
        ) : (
          <ul
            className="-mx-2 flex flex-col divide-y divide-foreground/[0.05]"
            aria-label={t("list.title")}
          >
            {page.map((row) => (
              <ViewRowView
                key={row.id}
                row={row}
                drawn={parsed ? drawsViewHere(parsed, row) : null}
              />
            ))}
          </ul>
        )}
      </ListCard>
    </>
  );
}
