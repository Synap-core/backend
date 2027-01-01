"use client";

/**
 * Views and boards. A pod admin: every saved view of the pod
 * (`views.adminList`,
 * pod admin, every space), its layout, its space, whether this console draws
 * it, and three acts: Open (`/open/view/:id`), Rename (`views.update`) and
 * Delete (`views.delete`). Opened inside a space or a project, the list, its
 * counts and the "not drawn here" line are that scope's (`useDisplayWhere`,
 * the rule every Display place reads); the Space chip is the frame's, shared
 * with the other places. A member: the views they can open, read only
 * (`member-views.tsx`).
 *
 * The writes are the person's own, on the doors the apps use: both keep
 * `assertViewAccess`, so a view in a space where the admin may not write is
 * refused by the pod, and the refusal is shown as it came. Neither door files
 * a proposal for a person (only an agent's write is governed), so there is no
 * "Sent for review" state here.
 *
 * "Drawn here" is the one renderer resolution (`views-model.ts`). The
 * renderers' read failing marks no row and says so, with Try again; it never
 * reads as "nothing is drawn".
 */

import { Button, Input, addToast } from "@heroui/react";
import { keepPreviousData } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { readableError } from "../../../../../lib/format";
import { readRenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import { ConfirmModal } from "../../../components/confirm-modal";
import { FormModal } from "../../../components/form-modal";
import { FilterChip, ListCard } from "../../../components/list-page";
import { GALLERY_GRID } from "../../../components/gallery-card";
import { useConsoleRole } from "../../../components/side-nav-role";
import { viewsCensusInput, whereInput } from "../../_lib/console/display-where";
import { useDisplayWhere } from "../../_lib/console/use-display-where";
import { DisplayFilters, useDisplaySearch } from "../../_lib/display-shell";
import { useDisplayLayout } from "../../_lib/use-display-layout";
import { CATALOGS } from "./copy";
import { MemberViews } from "./member-views";
import { useUndrawnViews } from "./use-views-attention";
import {
  DRAWN_PARAM,
  drawsViewHere,
  layoutOptions,
  readDrawnFilter,
  viewsFilter,
  type AdminViewRow,
  type DrawnFilter,
} from "./views-model";
import { ViewCard, ViewRowView, viewName } from "./view-items";

const LIMIT = 50;

export function ViewsTab() {
  // The pod-wide list and its writes are a pod admin's; a member reads theirs.
  return useConsoleRole() === "admin" ? <PodViews /> : <MemberViews />;
}

function PodViews() {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const params = useSearchParams();
  const drawn = readDrawnFilter(params.get(DRAWN_PARAM));
  const query = useDisplaySearch();
  const { where, scoped } = useDisplayWhere();
  const [type, setType] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  // A new search or another place starts the list over (adjusted while
  // rendering, as React documents for state that follows a value).
  const listKey = `${query}\u0000${JSON.stringify(whereInput(where))}`;
  const [searched, setSearched] = useState(listKey);
  if (searched !== listKey) {
    setSearched(listKey);
    setOffset(0);
  }
  const [renaming, setRenaming] = useState<AdminViewRow | null>(null);
  const [deleting, setDeleting] = useState<AdminViewRow | null>(null);
  const { layout } = useDisplayLayout();

  // The scope's census (its counts only): the same read as the sidebar's
  // count and the "not drawn here" line, so one answer for the three.
  const census = trpc.views.adminList.useQuery(viewsCensusInput(scoped), {
    staleTime: 60_000,
  });
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const parsed = readRenderersStatus(status.data);
  const statusFailed = status.isError || (!!status.data && !parsed);
  const undrawn = useUndrawnViews();
  const typeCounts = census.data?.typeCounts ?? null;
  const layoutCounts = census.data?.layoutCounts ?? null;

  const narrow = viewsFilter({ type, drawn, status: parsed, layoutCounts });
  // The Drawn filter waits for the census and the renderers; a filter that
  // cannot match anything reads nothing.
  const waitsForDrawn =
    drawn !== null &&
    !statusFailed &&
    !census.isError &&
    (!parsed || !layoutCounts);
  const matchesNothing = narrow.layouts?.length === 0;
  const page = trpc.views.adminList.useQuery(
    {
      limit: LIMIT,
      offset,
      ...(query ? { search: query } : {}),
      ...narrow,
      ...whereInput(where),
    },
    {
      enabled: !waitsForDrawn && !matchesNothing,
      placeholderData: keepPreviousData,
      staleTime: 15_000,
    }
  );

  useEffect(() => {
    if (page.error) redirectToLoginIfUnauthorized(page.error);
  }, [page.error]);

  const rows = useMemo(
    () => (matchesNothing ? [] : ((page.data?.items ?? []) as AdminViewRow[])),
    [matchesNothing, page.data]
  );
  const total = matchesNothing ? 0 : (page.data?.total ?? null);
  // The Space chip narrows only when it moves the place off the scope's.
  const filtered =
    !!query || where.kind !== scoped.kind || type !== null || drawn !== null;

  const invalidate = () => void utils.views.adminList.invalidate();
  const rename = trpc.views.update.useMutation({
    onSuccess: (_res, input) => {
      setRenaming(null);
      invalidate();
      addToast({ title: t("rename.done", { name: input.name ?? "" }) });
    },
    onError: (err) => {
      redirectToLoginIfUnauthorized(err);
    },
  });
  const remove = trpc.views.delete.useMutation({
    onSuccess: () => {
      const name = deleting ? viewName(deleting, t("row.untitled")) : "";
      setDeleting(null);
      invalidate();
      addToast({ title: t("delete.done", { name }) });
    },
    onError: (err) => {
      setDeleting(null);
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: t("delete.failed"),
        description: readableError(err.message),
        color: "danger",
      });
    },
  });

  const acts = (row: AdminViewRow) => ({
    onRename: () => {
      rename.reset();
      setRenaming(row);
    },
    onDelete: () => setDeleting(row),
  });
  const label = (layout: string) => humanizeToken(layout);
  const undrawnCount = undrawn.state === "ready" ? undrawn.summary.count : 0;
  const hasUndrawn = undrawnCount > 0;
  // The list's `hint`: the sentence and the pager share ONE line (the
  // hint's paragraph wraps it, so it is inline content, never a block).
  const notice = hasUndrawn ? (
    t("notice.undrawn", { n: undrawnCount })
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
  ) : null;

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
          allCount={census.data?.total ?? null}
          options={layoutOptions(typeCounts ?? []).map((c) => ({
            id: c.type,
            label: label(c.type),
            count: c.count,
          }))}
        />
        {!statusFailed && (hasUndrawn || drawn !== null) && (
          <FilterChip<DrawnFilter>
            label={t("filter.drawn")}
            allLabel={t("filter.drawn.all")}
            value={drawn}
            param={DRAWN_PARAM}
            onChange={() => setOffset(0)}
            showCount={false}
            options={[
              { id: "yes", label: t("filter.drawn.yes") },
              { id: "no", label: t("filter.drawn.no") },
            ]}
          />
        )}
      </DisplayFilters>

      <ListCard
        variant="flat"
        hideTitle
        title={t("list.title")}
        count={total}
        loading={page.isLoading || waitsForDrawn}
        isError={page.isError}
        onRetry={() => void page.refetch()}
        errorMessage={t("list.failed")}
        rowCount={rows.length}
        emptyMessage={filtered ? t("list.emptyFiltered") : t("list.empty")}
        skeletonRows={6}
        hint={notice}
        pagination={{
          kind: "offset",
          offset,
          limit: LIMIT,
          total: total ?? 0,
          onOffsetChange: setOffset,
        }}
      >
        {layout === "gallery" ? (
          <ul className={GALLERY_GRID} aria-label={t("list.title")}>
            {rows.map((row) => (
              <ViewCard
                key={row.id}
                row={row}
                drawn={parsed ? drawsViewHere(parsed, row) : null}
                acts={acts(row)}
              />
            ))}
          </ul>
        ) : (
          <ul
            className="-mx-2 flex flex-col divide-y divide-foreground/[0.05]"
            aria-label={t("list.title")}
          >
            {rows.map((row) => (
              <ViewRowView
                key={row.id}
                row={row}
                drawn={parsed ? drawsViewHere(parsed, row) : null}
                acts={acts(row)}
              />
            ))}
          </ul>
        )}
      </ListCard>

      {renaming && (
        <RenameModal
          view={renaming}
          isPending={rename.isPending}
          error={
            rename.error
              ? (readableError(rename.error.message) ?? t("rename.failed"))
              : null
          }
          onClose={() => setRenaming(null)}
          onSubmit={(name) => rename.mutate({ id: renaming.id, name })}
        />
      )}

      <ConfirmModal
        isOpen={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate({ id: deleting.id })}
        title={t("delete.title", {
          name: deleting ? viewName(deleting, t("row.untitled")) : "",
        })}
        consequence={t("delete.consequence")}
        confirmLabel={t("delete.confirm")}
        isPending={remove.isPending}
      />
    </>
  );
}

function RenameModal({
  view,
  isPending,
  error,
  onClose,
  onSubmit,
}: {
  view: AdminViewRow;
  isPending: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const t = useT(CATALOGS);
  const [name, setName] = useState(view.name ?? "");
  const next = name.trim();
  return (
    <FormModal
      title={t("rename.title", { name: viewName(view, t("row.untitled")) })}
      submitLabel={t("rename.submit")}
      isPending={isPending}
      canSubmit={next.length > 0 && next.length <= 100 && next !== view.name}
      error={error}
      onClose={onClose}
      onSubmit={() => onSubmit(next)}
    >
      <Input
        autoFocus
        label={t("rename.label")}
        value={name}
        onValueChange={setName}
        maxLength={100}
        size="sm"
        radius="md"
        variant="bordered"
      />
    </FormModal>
  );
}
