"use client";

/**
 * Display › How kinds look: each kind, the cell that draws its card and its
 * detail, and who chose it (you, a space, the pod, or nobody: the built-in
 * look). Shaping in `kind-looks-model.ts`.
 *
 * Reads: `profiles.list` (the kinds), `profiles.kindLooks` (one call per page
 * of 50 kinds, all pages at once, through the pod's one resolution), and the
 * names of cells and spaces. The Space filter is the LENS: "Whole pod" reads
 * with no space rung; a space reads as that space's members see it.
 *
 * Writes, one door each, both governed (`profiles.setProfileRendererOverride`):
 *   • Change (on the row): which part, which cell, for whom.
 *   • Reset (in the row's ⋯): `ref: null` at the scope that ANSWERED.
 * An answer of `proposed` is a state on the row, "Sent for review" with its
 * request, never "done".
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Select,
  SelectItem,
  addToast,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { trpc } from "../../../../../lib/trpc";
import { navHref } from "../../../../../lib/console-nav";
import { kindIcon } from "../../../../_lib/object/kind-icon";
import { ConfirmModal } from "../../../components/confirm-modal";
import { FilterChip } from "../../../components/filter-chip";
import { ListCard, ListToolbar } from "../../../components/list-page";
import { FormModal } from "../../../components/form-modal";
import { ListSearch } from "../../../components/list-search-box";
import { GALLERY_GRID, GalleryCard } from "../../../components/gallery-card";
import { ResourceRow } from "../../../components/resource-row";
import { StatusPill, type StatusKind } from "../../../components/status-pill";
import { objectPage } from "../../../../_lib/object/content/markdown-model";
import { DisplayToolbarEnd } from "../display-toolbar";
import { useDisplayLayout } from "../use-display-layout";
import { SegmentedChoice } from "../../../components/segmented-choice";
import { kindLooksT } from "./copy";
import {
  CHOSEN_BY_ORDER,
  PART_CONTENT_KIND,
  kindLookRows,
  lookWriteOutcome,
  pickableCells,
  resetScopeOf,
  slugPages,
  writeSpaceFor,
  type ChosenBy,
  type KindLookAnswer,
  type KindLookRow,
  type LookPart,
  type LookScope,
  type LookSource,
  type PartLook,
} from "./kind-looks-model";

/** Rows shown before "Show all". */
const KIND_LOOKS_CAP = 25;
const ALL_SPACES = "pod";

type RowState =
  { kind: "proposed"; proposalId: string | null } | { kind: "applied" };

export function KindLooksTab() {
  const t = kindLooksT();
  const utils = trpc.useUtils();
  const [search, setSearch] = useState("");
  const [chosenBy, setChosenBy] = useState<ChosenBy | null>(null);
  const [space, setSpace] = useState<string>(ALL_SPACES);
  const [expanded, setExpanded] = useState(false);
  const [changing, setChanging] = useState<KindLookRow | null>(null);
  const [resetting, setResetting] = useState<{
    row: KindLookRow;
    part: LookPart;
    source: LookSource;
  } | null>(null);
  const [states, setStates] = useState<Record<string, RowState>>({});
  const { layout } = useDisplayLayout();
  const lens = space === ALL_SPACES ? null : space;

  const profiles = trpc.profiles.list.useQuery(undefined, {
    staleTime: 60_000,
  });
  const cells = trpc.widgetDefinitions.listMeta.useQuery(undefined, {
    staleTime: 60_000,
  });
  const mySpaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
  });

  const slugs = useMemo(
    () => [
      ...new Set(
        (profiles.data?.profiles ?? [])
          .filter((p) => p.profileKind !== "role")
          .map((p) => p.slug)
      ),
    ],
    [profiles.data]
  );
  const pages = trpc.useQueries((q) =>
    slugPages(slugs).map((page) =>
      q.profiles.kindLooks(
        { profileSlugs: page, workspaceId: lens },
        { staleTime: 30_000, retry: false }
      )
    )
  );

  const answers = useMemo(() => {
    const out = new Map<string, KindLookAnswer | "failed">();
    slugPages(slugs).forEach((page, i) => {
      const res = pages[i];
      if (res?.isError) page.forEach((s) => out.set(s, "failed"));
      for (const look of (res?.data?.looks ?? []) as KindLookAnswer[]) {
        out.set(look.profileSlug, look);
      }
    });
    return out;
  }, [slugs, pages]);
  const cellNames = useMemo(
    () => new Map((cells.data ?? []).map((c) => [c.typeKey, c.name] as const)),
    [cells.data]
  );
  const spaceNames = useMemo(
    () => new Map((mySpaces.data ?? []).map((w) => [w.id, w.name] as const)),
    [mySpaces.data]
  );

  const rows = useMemo(
    () =>
      kindLookRows(profiles.data?.profiles ?? [], answers, cellNames, {
        builtInCard: t("builtIn.card"),
        builtInPage: t("builtIn.page"),
      }),
    [profiles.data, answers, cellNames, t]
  );
  const needle = search.trim().toLowerCase();
  const filtered = rows.filter(
    (r) =>
      (!needle ||
        r.name.toLowerCase().includes(needle) ||
        r.slug.includes(needle)) &&
      (chosenBy === null || r.chosenBy === chosenBy)
  );
  const shown = expanded ? filtered : filtered.slice(0, KIND_LOOKS_CAP);
  const anyPageFailed = pages.some((p) => p.isError);

  const chosenLabel = (c: ChosenBy): string =>
    c === "you"
      ? t("chosen.you")
      : c === "space"
        ? lens && spaceNames.get(lens)
          ? t("chosen.spaceNamed", { name: spaceNames.get(lens)! })
          : t("chosen.space")
        : c === "pod"
          ? t("chosen.pod")
          : t("chosen.builtIn");

  // ── The one write door ─────────────────────────────────────────────────────
  // A `workspaceProcedure`: sent with the space it is filed in
  // (`{ context: { workspaceId } }`, `app/providers.tsx`).
  const write = useMutation({
    mutationFn: (a: {
      input: Parameters<
        typeof utils.client.profiles.setProfileRendererOverride.mutate
      >[0];
      workspaceId: string;
    }) =>
      utils.client.profiles.setProfileRendererOverride.mutate(a.input, {
        context: { workspaceId: a.workspaceId },
      }),
  });
  const send = (input: {
    row: KindLookRow;
    part: LookPart;
    cellKey: string | null;
    scope: LookScope;
    onDone: () => void;
  }) => {
    const ws = writeSpaceFor({
      scope: input.scope,
      lens,
      kindWorkspaceId: input.row.workspaceId,
      mySpaceIds: (mySpaces.data ?? []).map((w) => w.id),
    });
    if (!ws) {
      addToast({ title: t("change.noSpace"), color: "danger" });
      return;
    }
    write.mutate(
      {
        input: {
          profileSlug: input.row.slug,
          contentKind: PART_CONTENT_KIND[input.part],
          ref: input.cellKey
            ? { kind: "cell", cellKey: input.cellKey, props: {} }
            : null,
          scope: input.scope,
        },
        workspaceId: ws,
      },
      {
        onSuccess: (res) => {
          const outcome = lookWriteOutcome(res);
          setStates((s) => ({ ...s, [input.row.slug]: outcome }));
          addToast({
            title:
              outcome.kind === "proposed"
                ? t("toast.proposed", { name: input.row.name })
                : input.cellKey
                  ? t("toast.applied", { name: input.row.name })
                  : t("toast.reset", { name: input.row.name }),
            color: "default",
          });
          input.onDone();
          void utils.profiles.kindLooks.invalidate();
        },
        onError: (err) => {
          addToast({
            title: t("change.failed", { reason: err.message }),
            color: "danger",
          });
        },
      }
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <ListToolbar
        search={
          <ListSearch
            value={search}
            onChange={setSearch}
            label={t("search.placeholder")}
            className=""
          />
        }
        filters={
          <>
            <FilterChip<ChosenBy>
              label={t("filter.chosenBy")}
              value={chosenBy}
              onChange={setChosenBy}
              options={CHOSEN_BY_ORDER.map((c) => ({
                id: c,
                label: chosenLabel(c),
                count: rows.filter((r) => r.chosenBy === c).length,
              }))}
            />
            <FilterChip<string>
              label={t("filter.space")}
              value={space}
              defaultValue={ALL_SPACES}
              clearable={false}
              allLabel={null}
              showCount={false}
              onChange={(next) => setSpace(next ?? ALL_SPACES)}
              options={[
                { id: ALL_SPACES, label: t("filter.space.all") },
                ...(mySpaces.data ?? []).map((w) => ({
                  id: w.id,
                  label: w.name,
                })),
              ]}
            />
          </>
        }
        tabs={<DisplayToolbarEnd />}
      />
      <ListCard
        title={t("list.title")}
        hint={t("explain")}
        count={profiles.isSuccess ? filtered.length : null}
        loading={profiles.isLoading}
        isError={profiles.isError}
        onRetry={() => void profiles.refetch()}
        errorMessage={t("list.failed")}
        rowCount={filtered.length}
        emptyMessage={rows.length === 0 ? t("list.empty") : t("list.noMatch")}
        footer={
          <>
            {filtered.length > KIND_LOOKS_CAP && (
              <Button
                size="sm"
                variant="light"
                className="mt-2 self-start"
                aria-expanded={expanded}
                onPress={() => setExpanded((v) => !v)}
              >
                {expanded
                  ? t("list.showLess")
                  : t("list.showAll", { n: filtered.length })}
              </Button>
            )}
            {anyPageFailed && (
              <p
                role="status"
                className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-status-down"
              >
                <span>{t("list.looksFailed")}</span>
                <Button
                  size="sm"
                  variant="light"
                  radius="md"
                  onPress={() =>
                    pages.forEach((p) => p.isError && void p.refetch())
                  }
                >
                  {t("list.retry")}
                </Button>
              </p>
            )}
          </>
        }
      >
        {layout === "gallery" ? (
          <div className={GALLERY_GRID}>
            {shown.map((row) => (
              <KindLookRowView
                key={row.slug}
                as="card"
                row={row}
                state={states[row.slug]}
                chosenLabel={row.chosenBy ? chosenLabel(row.chosenBy) : null}
                onChange={() => setChanging(row)}
                onReset={(part, source) => setResetting({ row, part, source })}
              />
            ))}
          </div>
        ) : (
          <div className="-mx-2 flex flex-col divide-y divide-foreground/[0.05]">
            {shown.map((row) => (
              <KindLookRowView
                key={row.slug}
                as="row"
                row={row}
                state={states[row.slug]}
                chosenLabel={row.chosenBy ? chosenLabel(row.chosenBy) : null}
                onChange={() => setChanging(row)}
                onReset={(part, source) => setResetting({ row, part, source })}
              />
            ))}
          </div>
        )}
      </ListCard>

      {changing && (
        <ChangeLookModal
          row={changing}
          lens={lens}
          cells={cells}
          isPending={write.isPending}
          onClose={() => setChanging(null)}
          onSubmit={(part, cellKey, scope) =>
            send({
              row: changing,
              part,
              cellKey,
              scope,
              onDone: () => setChanging(null),
            })
          }
        />
      )}
      <ConfirmModal
        isOpen={resetting !== null}
        onClose={() => setResetting(null)}
        onConfirm={() => {
          if (!resetting) return;
          const scope = resetScopeOf(resetting.source);
          if (!scope) return;
          send({
            row: resetting.row,
            part: resetting.part,
            cellKey: null,
            scope,
            onDone: () => setResetting(null),
          });
        }}
        title={t("reset.title", {
          part:
            resetting?.part === "card"
              ? t("change.part.card")
              : t("change.part.detail"),
          name: resetting?.row.name ?? "",
        })}
        consequence={t("reset.consequence", {
          name: resetting?.row.name ?? "",
          who: t(
            `reset.who.${resetScopeOf(resetting?.source ?? null) ?? "pod"}`
          ),
        })}
        confirmLabel={t("reset.confirm")}
        isPending={resetting !== null && write.isPending}
      />
    </div>
  );
}

/**
 * A kind's look in words: "Card: … · Detail: …", each part a door to the
 * cell that draws it (its own page) when a cell does.
 */
function LookParts({ look }: { look: { card: PartLook; detail: PartLook } }) {
  const t = kindLooksT();
  const part = (key: "row.card" | "row.detail", p: PartLook) => {
    const words = t(key, { name: p.name });
    const href = p.cellKey ? objectPage("cell", p.cellKey) : null;
    return href ? (
      <Link
        href={href}
        prefetch={false}
        className="relative z-10 rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        {words}
      </Link>
    ) : (
      words
    );
  };
  return (
    <>
      {part("row.card", look.card)} · {part("row.detail", look.detail)}
    </>
  );
}

function KindLookRowView({
  as,
  row,
  state,
  chosenLabel,
  onChange,
  onReset,
}: {
  /** A row of the list, or a card of the gallery: the same parts. */
  as: "row" | "card";
  row: KindLookRow;
  state: RowState | undefined;
  chosenLabel: string | null;
  onChange: () => void;
  onReset: (part: LookPart, source: LookSource) => void;
}) {
  const t = kindLooksT();
  const Icon = kindIcon(row.slug);
  const look = row.look;
  const secondary =
    look === null ? (
      t("row.loading")
    ) : look === "failed" ? (
      t("row.failed")
    ) : (
      <LookParts look={look} />
    );
  // Reset is offered only where something was chosen (a scope answered).
  const resets =
    look && look !== "failed"
      ? (["card", "detail"] as const).flatMap((part) => {
          const source = look[part].source;
          return source && resetScopeOf(source) ? [{ part, source }] : [];
        })
      : [];
  const proposed = state?.kind === "proposed" ? state : null;
  const status: { kind: StatusKind; label: string } | undefined = proposed
    ? { kind: "stale", label: t("state.sentForReview") }
    : look === "failed"
      ? { kind: "down", label: t("row.failed") }
      : chosenLabel && row.chosenBy !== "builtIn"
        ? { kind: "unknown", label: chosenLabel }
        : undefined;
  const actions = (
    <span className="flex items-center gap-1">
      {proposed ? (
        <Button
          as={Link}
          href={
            proposed.proposalId
              ? navHref("review", { focus: proposed.proposalId })
              : navHref("review")
          }
          size="sm"
          variant="light"
          radius="md"
        >
          {t("action.openRequest")}
        </Button>
      ) : (
        look !== "failed" && (
          <Button size="sm" variant="flat" radius="md" onPress={onChange}>
            {t("action.change")}
          </Button>
        )
      )}
      {resets.length > 0 && !proposed && (
        <Dropdown placement="bottom-end">
          <DropdownTrigger>
            <Button
              isIconOnly
              size="sm"
              variant="light"
              radius="full"
              aria-label={t("action.more", { name: row.name })}
              className="h-6 w-6 min-w-6 text-foreground/55"
            >
              <MoreHorizontal aria-hidden className="h-3.5 w-3.5" />
            </Button>
          </DropdownTrigger>
          <DropdownMenu aria-label={t("action.more", { name: row.name })}>
            {resets.map(({ part, source }) => (
              <DropdownItem key={part} onPress={() => onReset(part, source)}>
                {part === "card"
                  ? t("action.resetCard")
                  : t("action.resetDetail")}
              </DropdownItem>
            ))}
          </DropdownMenu>
        </Dropdown>
      )}
    </span>
  );
  if (as === "card") {
    return (
      <GalleryCard
        Icon={Icon}
        title={row.name}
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
      primary={row.name}
      secondary={secondary}
      status={status}
      wrap
      actions={actions}
    />
  );
}

function ChangeLookModal({
  row,
  lens,
  cells,
  isPending,
  onClose,
  onSubmit,
}: {
  row: KindLookRow;
  lens: string | null;
  cells: {
    data?: ReadonlyArray<{
      typeKey: string;
      name: string;
      contentKind?: string | null;
      isActive?: boolean;
    }>;
    isError: boolean;
    isLoading: boolean;
  };
  isPending: boolean;
  onClose: () => void;
  onSubmit: (part: LookPart, cellKey: string, scope: LookScope) => void;
}) {
  const t = kindLooksT();
  const [part, setPart] = useState<LookPart>("detail");
  const [cellKey, setCellKey] = useState<string | null>(null);
  // A space-wide choice needs a space: offered only under a space lens.
  const scopes: LookScope[] = lens
    ? ["user", "workspace", "pod"]
    : ["user", "pod"];
  const [scope, setScope] = useState<LookScope>("pod");
  const options = pickableCells(cells.data ?? [], part);
  return (
    <FormModal
      title={t("change.title", { name: row.name })}
      submitLabel={t("change.submit")}
      isPending={isPending}
      canSubmit={cellKey !== null}
      error={null}
      onClose={onClose}
      onSubmit={() => cellKey && onSubmit(part, cellKey, scope)}
    >
      <div className="flex flex-col gap-1">
        <span className="text-[12.5px] text-foreground/65">
          {t("change.part")}
        </span>
        <SegmentedChoice<LookPart>
          ariaLabel={t("change.part")}
          active={part}
          onSelect={(next) => {
            setPart(next);
            setCellKey(null);
          }}
          options={[
            { key: "card", label: t("change.part.card") },
            { key: "detail", label: t("change.part.detail") },
          ]}
        />
      </div>
      {cells.isError ? (
        <p className="text-[12.5px] text-status-down">
          {t("change.cellsFailed")}
        </p>
      ) : !cells.isLoading && options.length === 0 ? (
        <p className="text-[12.5px] text-foreground/65">
          {t("change.noCells")}
        </p>
      ) : (
        <Select
          size="sm"
          radius="md"
          variant="bordered"
          label={t("change.cell")}
          placeholder={t("change.cellPlaceholder")}
          isLoading={cells.isLoading}
          selectedKeys={cellKey ? [cellKey] : []}
          onSelectionChange={(keys) =>
            setCellKey(Array.from(keys as Set<string>)[0] ?? null)
          }
        >
          {options.map((c) => (
            <SelectItem key={c.typeKey}>{c.name}</SelectItem>
          ))}
        </Select>
      )}
      <div className="flex flex-col gap-1">
        <span className="text-[12.5px] text-foreground/65">
          {t("change.for")}
        </span>
        <SegmentedChoice<LookScope>
          ariaLabel={t("change.for")}
          active={scope}
          onSelect={setScope}
          options={scopes.map((s) => ({
            key: s,
            label: t(`change.for.${s}`),
          }))}
        />
      </div>
    </FormModal>
  );
}
