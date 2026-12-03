"use client";

/**
 * Display › Views and boards: every saved view of the pod (`views.adminList`,
 * pod admin, every space), its layout, its space, whether this console draws
 * it, and three acts: Open (`/open/view/:id`), Rename (`views.update`) and
 * Delete (`views.delete`).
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

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input,
  addToast,
} from "@heroui/react";
import { keepPreviousData } from "@tanstack/react-query";
import { Building2, Globe, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { formatRelative, readableError } from "../../../../../lib/format";
import { openIn } from "../../../../../lib/open-in";
import { kindIcon } from "../../../../_lib/object/kind-icon";
import { readRenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import { ConfirmModal } from "../../../components/confirm-modal";
import { FormModal } from "../../../components/form-modal";
import {
  FilterChip,
  ListCard,
  ListToolbar,
} from "../../../components/list-page";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../../components/list-search-box";
import { GALLERY_GRID, GalleryCard } from "../../../components/gallery-card";
import { ResourceRow } from "../../../components/resource-row";
import { StatusPill } from "../../../components/status-pill";
import { DisplayToolbarEnd } from "../../_lib/display-toolbar";
import { useDisplayLayout } from "../../_lib/use-display-layout";
import { CATALOGS } from "./copy";
import { useUndrawnViews } from "./use-views-attention";
import {
  DRAWN_PARAM,
  drawsViewHere,
  layoutOptions,
  layoutsLine,
  readDrawnFilter,
  viewsFilter,
  type AdminViewRow,
  type DrawnFilter,
} from "./views-model";

const LIMIT = 50;
/** The Space chip's id for "no space"; a space id is a UUID, so no clash. */
const POD_WIDE = "pod-wide";
const ViewIcon = kindIcon("view");

export function ViewsTab() {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const params = useSearchParams();
  const drawn = readDrawnFilter(params.get(DRAWN_PARAM));
  const searchBox = useDebouncedQuery();
  const [scope, setScope] = useState<string | null>(null);
  const [type, setType] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [renaming, setRenaming] = useState<AdminViewRow | null>(null);
  const [deleting, setDeleting] = useState<AdminViewRow | null>(null);
  const { layout } = useDisplayLayout();

  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const census = trpc.views.adminList.useQuery(
    { limit: 1 },
    { staleTime: 60_000 }
  );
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
  const workspaceId =
    scope === null ? undefined : scope === POD_WIDE ? null : scope;
  const page = trpc.views.adminList.useQuery(
    {
      limit: LIMIT,
      offset,
      ...(searchBox.query ? { search: searchBox.query } : {}),
      ...narrow,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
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
  const filtered =
    !!searchBox.query || scope !== null || type !== null || drawn !== null;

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

  const label = (layout: string) => humanizeToken(layout);
  const notice =
    undrawn.state === "ready" && undrawn.summary.count > 0 ? (
      <p className="mb-3 px-1 text-[12.5px] text-foreground/65">
        {t("notice.undrawn", {
          n: undrawn.summary.count,
          layouts: layoutsLine(undrawn.summary.layouts, label, (n) =>
            t("notice.more", { n })
          ),
        })}
      </p>
    ) : statusFailed ? (
      <p className="mb-3 flex items-center gap-2 px-1 text-[12.5px] text-foreground/65">
        {t("notice.statusFailed")}
        <Button
          size="sm"
          variant="light"
          radius="md"
          onPress={() => void status.refetch()}
        >
          {t("notice.retry")}
        </Button>
      </p>
    ) : null;

  return (
    <>
      <ListToolbar
        search={
          <ListSearch
            value={searchBox.input}
            onChange={(v) => {
              setOffset(0);
              searchBox.setInput(v);
            }}
            label={t("search")}
            className=""
          />
        }
        filters={
          <>
            <FilterChip
              label={t("filter.space")}
              allLabel={t("filter.space.all")}
              value={scope}
              onChange={(next) => {
                setOffset(0);
                setScope(next);
              }}
              options={[
                { id: POD_WIDE, label: t("filter.space.podWide"), icon: Globe },
                ...(spaces.data ?? []).map((s) => ({
                  id: s.id,
                  label: s.name,
                  icon: Building2,
                })),
              ]}
            />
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
            {!statusFailed && (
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
          </>
        }
        tabs={<DisplayToolbarEnd />}
      />

      <ListCard
        title={t("list.title")}
        count={total}
        loading={page.isLoading || waitsForDrawn}
        isError={page.isError}
        onRetry={() => void page.refetch()}
        errorMessage={t("list.failed")}
        rowCount={rows.length}
        emptyMessage={filtered ? t("list.emptyFiltered") : t("list.empty")}
        skeletonRows={6}
        above={notice}
        pagination={{
          kind: "offset",
          offset,
          limit: LIMIT,
          total: total ?? 0,
          onOffsetChange: setOffset,
        }}
      >
        {layout === "gallery" ? (
          <div className={GALLERY_GRID}>
            {rows.map((row) => (
              <ViewCard
                key={row.id}
                row={row}
                drawn={parsed ? drawsViewHere(parsed, row) : null}
                onRename={() => {
                  rename.reset();
                  setRenaming(row);
                }}
                onDelete={() => setDeleting(row)}
              />
            ))}
          </div>
        ) : (
          <div className="-mx-2 flex flex-col divide-y divide-foreground/[0.05]">
            {rows.map((row) => (
              <ViewRowView
                key={row.id}
                row={row}
                drawn={parsed ? drawsViewHere(parsed, row) : null}
                onRename={() => {
                  rename.reset();
                  setRenaming(row);
                }}
                onDelete={() => setDeleting(row)}
              />
            ))}
          </div>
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

function viewName(row: AdminViewRow, untitled: string): string {
  return row.name?.trim() || untitled;
}

function viewWhere(row: AdminViewRow, podWide: string): string | null {
  return row.workspaceName ?? (row.workspaceId ? null : podWide);
}

function ViewMark({ drawn }: { drawn: boolean | null }) {
  const t = useT(CATALOGS);
  if (drawn === null) return null;
  return drawn ? (
    <StatusPill kind="healthy" label={t("mark.drawn")} />
  ) : (
    <StatusPill kind="unknown" label={t("mark.app")} />
  );
}

/** A view in the gallery: its identity card, one door to its page. */
function ViewCard({
  row,
  drawn,
  onRename,
  onDelete,
}: {
  row: AdminViewRow;
  drawn: boolean | null;
  onRename: () => void;
  onDelete: () => void;
}) {
  const t = useT(CATALOGS);
  const name = viewName(row, t("row.untitled"));
  return (
    <div data-row-id={row.id} className="contents">
      <GalleryCard
        href={openIn({ kind: "object", objectKind: "view", id: row.id }).href}
        Icon={ViewIcon}
        title={name}
        chip={humanizeToken(row.type)}
        description={[
          viewWhere(row, t("row.podWide")),
          t("row.changed", { when: formatRelative(row.updatedAt) }),
        ]
          .filter(Boolean)
          .join(" · ")}
        foot={<ViewMark drawn={drawn} />}
        actions={
          <ViewMenu name={name} onRename={onRename} onDelete={onDelete} />
        }
      />
    </div>
  );
}

/** Rename and Delete, behind the row's or the card's ⋯. */
function ViewMenu({
  name,
  onRename,
  onDelete,
}: {
  name: string;
  onRename: () => void;
  onDelete: () => void;
}) {
  const t = useT(CATALOGS);
  return (
    <Dropdown>
      <DropdownTrigger>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="full"
          aria-label={t("action.more", { name })}
          className="text-foreground/55"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </Button>
      </DropdownTrigger>
      <DropdownMenu aria-label={t("action.more", { name })}>
        <DropdownItem
          key="rename"
          startContent={<Pencil className="h-3.5 w-3.5" />}
          onPress={onRename}
        >
          {t("action.rename")}
        </DropdownItem>
        <DropdownItem
          key="delete"
          color="danger"
          startContent={<Trash2 className="h-3.5 w-3.5" />}
          onPress={onDelete}
        >
          {t("action.delete")}
        </DropdownItem>
      </DropdownMenu>
    </Dropdown>
  );
}

function ViewRowView({
  row,
  drawn,
  onRename,
  onDelete,
}: {
  row: AdminViewRow;
  /** `null` = not known (the renderers' read failed): no mark. */
  drawn: boolean | null;
  onRename: () => void;
  onDelete: () => void;
}) {
  const t = useT(CATALOGS);
  const name = viewName(row, t("row.untitled"));
  const href = openIn({ kind: "object", objectKind: "view", id: row.id }).href;
  return (
    <div data-row-id={row.id}>
      <ResourceRow
        Icon={ViewIcon}
        primary={name}
        secondary={[
          humanizeToken(row.type),
          viewWhere(row, t("row.podWide")),
          t("row.changed", { when: formatRelative(row.updatedAt) }),
        ]
          .filter(Boolean)
          .join(" · ")}
        status={
          drawn === null
            ? undefined
            : drawn
              ? { kind: "healthy", label: t("mark.drawn") }
              : { kind: "unknown", label: t("mark.app") }
        }
        wrap
        actions={
          <div className="flex items-center gap-1">
            <Button
              as={Link}
              href={href}
              size="sm"
              variant="light"
              radius="md"
              className="text-foreground/65"
              aria-label={`${t("action.open")} ${name}`}
            >
              {t("action.open")}
            </Button>
            <ViewMenu name={name} onRename={onRename} onDelete={onDelete} />
          </div>
        }
      />
    </div>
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
