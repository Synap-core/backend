"use client";

/**
 * Display › Attached surfaces: every object across the pod that opens on its
 * own surface (`links` `attaches`), read from `surfaces.listAttached`, ONE
 * lean keyset page at a time ("Show more" reads the next). Shaping in
 * `attached-model.ts`.
 *
 * Each row opens the object ON its surface (`?surface=`); its ⋯ opens the
 * object itself and holds Detach, which goes through the one governed door
 * (`surfaces.detach`), confirmed first: `detached`, `proposed` (a state on the
 * row: "Sent for review") or `absent` are each said as they are.
 *
 * Adding one is not here: an attachment is made on the object it is for.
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
import { FilterChip, FilterRow } from "../../../components/filter-chip";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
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

export function AttachedSurfacesTab() {
  const t = attachedT();
  const tOpen = openT();
  const locale = ambientCatalogLocale();
  const router = useRouter();
  const utils = trpc.useUtils();
  const [slot, setSlot] = useState<Slot | null>(null);
  const [space, setSpace] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<AttachedListRow | null>(null);
  const [states, setStates] = useState<Record<string, RowState>>({});

  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const list = trpc.surfaces.listAttached.useInfiniteQuery(
    { limit: PAGE, slot, workspaceId: space },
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
        (list.data?.pages ?? []).flatMap(
          (p) => p.rows as PodAttachedRowLike[]
        ),
        spaceNames,
        objectPage,
        locale
      ),
    [list.data, spaceNames, locale]
  );
  const filtered = slot !== null || space !== null;
  const nameOf = (row: AttachedListRow) =>
    row.surfaceName || t("row.untitled");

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
        addToast({ title: tOpen(detachReceipt(a), { title }), color: "default" });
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
      <FilterRow
        filters={
          <>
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
            <FilterChip<string>
              label={t("filter.space")}
              value={space}
              onChange={setSpace}
              showCount={false}
              options={(spaces.data ?? []).map((w) => ({
                id: w.id,
                label: w.name,
              }))}
            />
          </>
        }
      />
      <p className="px-1 text-[12.5px] leading-relaxed text-foreground/65">
        {t("explain")}
      </p>

      <section
        aria-label={t("explain")}
        className="divide-y divide-foreground/[0.05] rounded-lg bg-foreground/[0.02] ring-1 ring-inset ring-foreground/10"
      >
        {list.isLoading ? (
          <ResourceRowSkeleton count={4} />
        ) : list.isError && rows.length === 0 ? (
          <ResourceRowError
            message={t("list.failed")}
            onRetry={() => void list.refetch()}
          />
        ) : rows.length === 0 ? (
          <ResourceRowEmpty
            message={filtered ? t("list.noMatch") : t("list.empty")}
          />
        ) : (
          rows.map((row) => (
            <AttachedRowView
              key={row.key}
              row={row}
              state={states[row.key]}
              onOpen={() => row.openHref && router.push(row.openHref)}
              onDetach={() => setConfirming(row)}
            />
          ))
        )}
      </section>
      {list.hasNextPage && (
        <Button
          size="sm"
          variant="light"
          className="self-start"
          isLoading={list.isFetchingNextPage}
          onPress={() => void list.fetchNextPage()}
        >
          {t("list.more")}
        </Button>
      )}
      {list.isFetchNextPageError && (
        <p
          role="status"
          className="flex flex-wrap items-center gap-2 px-1 text-[12.5px] text-status-down"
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
      )}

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
  row,
  state,
  onOpen,
  onDetach,
}: {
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
  return (
    <ResourceRow
      Icon={Icon}
      primary={`${object} → ${surface}`}
      secondary={secondary}
      onSelect={row.openHref ? onOpen : undefined}
      status={
        state
          ? { kind: "stale", label: t("state.sentForReview") }
          : row.slot
            ? {
                kind: "unknown",
                label: slotWord(row.slot, {
                  detail: t("slot.detail"),
                  card: t("slot.card"),
                })!,
              }
            : undefined
      }
      wrap
      actions={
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
                        <DropdownItem
                          key="object"
                          as={Link}
                          href={row.objectHref}
                        >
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
      }
    />
  );
}
