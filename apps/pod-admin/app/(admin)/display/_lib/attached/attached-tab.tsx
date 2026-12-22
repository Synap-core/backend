"use client";

/**
 * Building blocks › In use › Single objects: every object in the admin's
 * spaces that opens on its own surface (`links` `attaches`; the access
 * layer's scope, finding 3dfff220), read from `surfaces.listAttached`, ONE
 * lean keyset page at a time ("Show more" reads the next). Shaping in
 * `attached-model.ts`.
 *
 * Each row opens the object ON its surface (`?surface=`); its ⋯ opens the
 * object itself and holds Detach, which goes through the one governed door
 * (`surfaces.detach`), confirmed first: `detached`, `proposed` (a state on the
 * row: "Sent for review") or `absent` are each said as they are.
 *
 * Adding one is not here: an attachment is made on the object it is for.
 *
 * Opened inside a space or a project, the list is the attachments made in
 * that scope (`useDisplayWhere`, the rule every Display place reads); the
 * Space chip is the frame's, shared with the other places.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  addToast,
} from "@heroui/react";
import { Layers, MoreHorizontal } from "lucide-react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { trpc } from "../../../../../lib/trpc";
import { navHref } from "../../../../../lib/console-nav";
import { objectPage } from "../../../../_lib/object/content/markdown-model";
import { kindIcon } from "../../../../_lib/object/kind-icon";
import { detachReceipt } from "../../../../_lib/object/surfaces-row-actions";
import { openT } from "../../../../open/copy";
import { ConfirmModal } from "../../../components/confirm-modal";
import { FilterChip } from "../../../components/filter-chip";
import { ListCard } from "../../../components/list-page";
import { GALLERY_GRID, GalleryCard } from "../../../components/gallery-card";
import { ResourceRow } from "../../../components/resource-row";
import { StatusPill, type StatusKind } from "../../../components/status-pill";
import { whereInput } from "../console/display-where";
import { useDisplayWhere } from "../console/use-display-where";
import { DisplayFilters } from "../display-shell";
import { useDisplayLayout } from "../use-display-layout";
import { attachedT } from "./copy";
import {
  attachedListRows,
  slotWord,
  type AttachedListRow,
  type PodAttachedRowLike,
} from "./attached-model";

const PAGE = 50;
type Slot = "detail" | "card";

type RowState = { kind: "proposed"; proposalId: string | null };

/**
 * `embedded`: drawn under another list of the In use page, which owns the
 * page's one row of controls: always a list (no gallery switch), no slot chip.
 */
export function AttachedSurfacesTab({
  embedded = false,
}: {
  embedded?: boolean;
}) {
  const t = attachedT();
  const tOpen = openT();
  const locale = ambientCatalogLocale();
  const router = useRouter();
  const utils = trpc.useUtils();
  const [slot, setSlot] = useState<Slot | null>(null);
  const { where, scoped } = useDisplayWhere();
  const [confirming, setConfirming] = useState<AttachedListRow | null>(null);
  const [states, setStates] = useState<Record<string, RowState>>({});
  const chosenLayout = useDisplayLayout().layout;
  const layout = embedded ? "list" : chosenLayout;

  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const list = trpc.surfaces.listAttached.useInfiniteQuery(
    { limit: PAGE, slot, ...whereInput(where) },
    {
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      retry: false,
    }
  );

  const spaceNames = useMemo(
    () => new Map((spaces.data ?? []).map((w) => [w.id, w.name] as const)),
    [spaces.data]
  );
  const rows = useMemo(
    () =>
      attachedListRows(
        (list.data?.pages ?? []).flatMap((p) => p.rows as PodAttachedRowLike[]),
        spaceNames,
        objectPage,
        locale
      ),
    [list.data, spaceNames, locale]
  );
  // The Space chip narrows only when it moves the place off the scope's.
  const filtered = slot !== null || where.kind !== scoped.kind;
  const nameOf = (row: AttachedListRow) => row.surfaceName || t("row.untitled");

  const detach = trpc.surfaces.detach.useMutation();
  const runDetach = (row: AttachedListRow) => {
    if (!row.detach) return;
    const title = nameOf(row);
    detach.mutate(row.detach, {
      onSuccess: (answer) => {
        const a = answer as { status: string; proposalId?: string | null };
        if (a.status === "proposed") {
          setStates((s) => ({
            ...s,
            [row.key]: { kind: "proposed", proposalId: a.proposalId ?? null },
          }));
        }
        addToast({
          title: tOpen(detachReceipt(a), { title }),
          color: "default",
        });
      },
      onError: (err) => {
        addToast({
          title: tOpen("surfaces.detach.failed", { title }),
          description: err.message,
          color: "danger",
        });
      },
      onSettled: () => {
        setConfirming(null);
        void utils.surfaces.listAttached.invalidate();
      },
    });
  };

  return (
    <div className="flex flex-col gap-3">
      {!embedded && (
        <DisplayFilters>
          <FilterChip<Slot>
            label={t("filter.slot")}
            value={slot}
            onChange={setSlot}
            showCount={false}
            options={[
              { id: "detail", label: t("slot.detail") },
              { id: "card", label: t("slot.card") },
            ]}
          />
        </DisplayFilters>
      )}
      <ListCard
        variant="flat"
        title={t("list.title")}
        hint={t("explain")}
        loading={list.isLoading}
        isError={list.isError && rows.length === 0}
        onRetry={() => void list.refetch()}
        errorMessage={t("list.failed")}
        rowCount={rows.length}
        emptyMessage={filtered ? t("list.noMatch") : t("list.empty")}
        pagination={{
          kind: "more",
          hasNext: !!list.hasNextPage,
          isFetchingNext: list.isFetchingNextPage,
          onLoadMore: () => void list.fetchNextPage(),
        }}
        footer={
          list.isFetchNextPageError ? (
            <p
              role="status"
              className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-status-down"
            >
              <span>{t("list.moreFailed")}</span>
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={() => void list.fetchNextPage()}
              >
                {t("list.retry")}
              </Button>
            </p>
          ) : null
        }
      >
        {layout === "gallery" ? (
          <div className={GALLERY_GRID}>
            {rows.map((row) => (
              <AttachedRowView
                key={row.key}
                as="card"
                row={row}
                state={states[row.key]}
                onOpen={() => row.openHref && router.push(row.openHref)}
                onDetach={() => setConfirming(row)}
              />
            ))}
          </div>
        ) : (
          <div className="-mx-2 flex flex-col divide-y divide-foreground/[0.05]">
            {rows.map((row) => (
              <AttachedRowView
                key={row.key}
                as="row"
                row={row}
                state={states[row.key]}
                onOpen={() => row.openHref && router.push(row.openHref)}
                onDetach={() => setConfirming(row)}
              />
            ))}
          </div>
        )}
      </ListCard>

      <ConfirmModal
        isOpen={confirming !== null}
        onClose={() => setConfirming(null)}
        onConfirm={() => confirming && runDetach(confirming)}
        title={tOpen("surfaces.detach.title", {
          title: confirming ? nameOf(confirming) : "",
        })}
        consequence={tOpen("surfaces.detach.consequence")}
        confirmLabel={resolveActionLabel("detach", "imperative", locale)}
        isPending={confirming !== null && detach.isPending}
      />
    </div>
  );
}

function AttachedRowView({
  as,
  row,
  state,
  onOpen,
  onDetach,
}: {
  /** A row of the list, or a card of the gallery (the card is the Open door). */
  as: "row" | "card";
  row: AttachedListRow;
  state: RowState | undefined;
  onOpen: () => void;
  onDetach: () => void;
}) {
  const t = attachedT();
  const locale = ambientCatalogLocale();
  const Icon = row.surfaceNoun ? kindIcon("view") : Layers;
  const object = row.objectName ?? t("row.objectGone");
  const surface = row.surfaceName
    ? row.surfaceName
    : row.surfaceNoun
      ? t("row.untitled")
      : t("row.surfaceGone");
  const slot = slotWord(row.slot, {
    detail: t("slot.detail").toLowerCase(),
    card: t("slot.card").toLowerCase(),
  });
  const secondary = [
    row.objectNoun,
    row.surfaceNoun,
    row.spaceName,
    slot ? t("row.opensOn", { slot }) : t("row.extra"),
    row.attachedBy ? t("row.by", { name: row.attachedBy }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const detachLabel = resolveActionLabel("detach", "imperative", locale);
  const more = `${object} → ${surface}`;
  const status: { kind: StatusKind; label: string } | undefined = state
    ? { kind: "stale", label: t("state.sentForReview") }
    : row.slot
      ? {
          kind: "unknown",
          label: slotWord(row.slot, {
            detail: t("slot.detail"),
            card: t("slot.card"),
          })!,
        }
      : undefined;
  const actions = (
    <span className="flex items-center gap-1">
      {state ? (
        <Button
          as={Link}
          href={
            state.proposalId
              ? navHref("review", { focus: state.proposalId })
              : navHref("review")
          }
          size="sm"
          variant="light"
          radius="md"
        >
          {t("action.openRequest")}
        </Button>
      ) : (
        as === "row" &&
        row.openHref && (
          <Button
            as={Link}
            href={row.openHref}
            size="sm"
            variant="flat"
            radius="md"
          >
            {t("action.open")}
          </Button>
        )
      )}
      {(row.objectHref || (row.detach && !state)) && (
        <Dropdown placement="bottom-end">
          <DropdownTrigger>
            <Button
              isIconOnly
              size="sm"
              variant="light"
              radius="full"
              aria-label={more}
              className="h-6 w-6 min-w-6 text-foreground/55"
            >
              <MoreHorizontal aria-hidden className="h-3.5 w-3.5" />
            </Button>
          </DropdownTrigger>
          <DropdownMenu aria-label={more}>
            {[
              ...(row.objectHref
                ? [
                    <DropdownItem key="object" as={Link} href={row.objectHref}>
                      {t("action.openObject", { name: object })}
                    </DropdownItem>,
                  ]
                : []),
              ...(row.detach && !state
                ? [
                    <DropdownItem
                      key="detach"
                      color="danger"
                      className="text-danger"
                      textValue={detachLabel}
                      onPress={onDetach}
                    >
                      {`${detachLabel}…`}
                    </DropdownItem>,
                  ]
                : []),
            ]}
          </DropdownMenu>
        </Dropdown>
      )}
    </span>
  );
  if (as === "card") {
    return (
      <GalleryCard
        href={row.openHref ?? undefined}
        Icon={Icon}
        title={`${object} → ${surface}`}
        description={secondary}
        foot={
          status ? (
            <StatusPill kind={status.kind} label={status.label} />
          ) : undefined
        }
        actions={actions}
      />
    );
  }
  return (
    <ResourceRow
      Icon={Icon}
      primary={`${object} → ${surface}`}
      secondary={secondary}
      onSelect={row.openHref ? onOpen : undefined}
      status={status}
      wrap
      actions={actions}
    />
  );
}
