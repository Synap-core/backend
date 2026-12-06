"use client";

/**
 * Display › Looks: how each kind of record is drawn. With no item open, a
 * gallery of the kinds, each tile a small render of the cell that draws its
 * card (or Synap's default mark), its name (the door to the look), ONE state
 * mark and "Card: … · Detail: …". With `?open=<slug>`, that look in the
 * console (`look-console.tsx`): its canvas and its inspector, where its
 * parts are changed (the "Change how X looks" dialog is gone).
 *
 * Reads and filters: `use-kind-looks.ts` (one hook with the sidebar's tree).
 * The section's second filter is "Chosen by" (`?chosen=`), beside the
 * frame's Space chip.
 */
import { Button } from "@heroui/react";
import { Suspense, useState } from "react";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { kindIcon } from "../../../../_lib/object/kind-icon";
import { FilterChip } from "../../../components/filter-chip";
import { GALLERY_GRID, GalleryCard } from "../../../components/gallery-card";
import { ListCard } from "../../../components/list-page";
import { StatusPill } from "../../../components/status-pill";
import { PageSkeleton } from "../../../components/page-header";
import { CATALOGS } from "../copy";
import { CellThumb } from "../console/cell-thumb";
import { filtersOf } from "../console/console-filters";
import { useConsoleQuery } from "../console/use-console-query";
import { DisplayFilters } from "../display-shell";
import { consoleItemHref } from "../display-tabs";
import { kindLooksT } from "./copy";
import { CHOSEN_BY_ORDER, type ChosenBy } from "./kind-looks-model";
import { lookBadge } from "./look-badge";
import { LookConsole } from "./look-console";
import { CHOSEN_PARAM, useKindLooks } from "./use-kind-looks";
import { useLookStates } from "./use-look-write";

/** Tiles shown before "Show all". */
const KIND_LOOKS_CAP = 24;

export function KindLooksTab() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <KindLooksInner />
    </Suspense>
  );
}

function KindLooksInner() {
  const t = kindLooksT();
  const shell = useT(CATALOGS);
  const { query, open } = useConsoleQuery();
  const looks = useKindLooks();
  const states = useLookStates();
  const [expanded, setExpanded] = useState(false);
  const filters = filtersOf(query);

  const chosenLabel = (c: ChosenBy): string =>
    c === "you"
      ? t("chosen.you")
      : c === "space"
        ? t("chosen.space")
        : c === "pod"
          ? t("chosen.pod")
          : t("chosen.builtIn");

  const chips = (
    <DisplayFilters>
      <FilterChip<ChosenBy>
        label={t("filter.chosenBy")}
        param={CHOSEN_PARAM}
        value={looks.chosenBy}
        options={CHOSEN_BY_ORDER.map((c) => ({
          id: c,
          label: chosenLabel(c),
          count: looks.rows.filter((r) => r.chosenBy === c).length,
        }))}
      />
    </DisplayFilters>
  );

  if (open) {
    const row = looks.rows.find((r) => r.slug === open);
    const back = {
      href: consoleItemHref("kinds", null, filters),
      label: shell("console.back", { section: shell("section.looks") }),
    };
    return (
      <>
        {chips}
        {row ? (
          <LookConsole
            key={row.slug}
            row={row}
            back={back}
            cells={looks.cells}
          />
        ) : looks.profiles.isLoading ? (
          <PageSkeleton />
        ) : (
          <ListCard
            variant="flat"
            title={shell("section.looks")}
            loading={false}
            isError={looks.profiles.isError}
            onRetry={() => void looks.profiles.refetch()}
            errorMessage={t("list.failed")}
            rowCount={0}
            emptyMessage={shell("console.notFound")}
          >
            {null}
          </ListCard>
        )}
      </>
    );
  }

  const shown = expanded ? looks.shown : looks.shown.slice(0, KIND_LOOKS_CAP);
  return (
    <>
      {chips}
      <ListCard
        variant="flat"
        title={shell("section.looks")}
        hint={t("section.hint")}
        count={looks.profiles.isSuccess ? looks.shown.length : null}
        loading={looks.profiles.isLoading}
        isError={looks.profiles.isError}
        onRetry={() => void looks.profiles.refetch()}
        errorMessage={t("list.failed")}
        rowCount={looks.shown.length}
        emptyMessage={
          looks.rows.length === 0 ? t("list.empty") : t("list.noMatch")
        }
        footer={
          <>
            {looks.shown.length > KIND_LOOKS_CAP && (
              <Button
                size="sm"
                variant="light"
                className="mt-2 self-start"
                aria-expanded={expanded}
                onPress={() => setExpanded((v) => !v)}
              >
                {expanded
                  ? t("list.showLess")
                  : t("list.showAll", { n: looks.shown.length })}
              </Button>
            )}
            {looks.anyPageFailed && (
              <p
                role="status"
                className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-status-down"
              >
                <span>{t("list.looksFailed")}</span>
                <Button
                  size="sm"
                  variant="light"
                  radius="md"
                  onPress={looks.retryPages}
                >
                  {t("list.retry")}
                </Button>
              </p>
            )}
          </>
        }
      >
        <div className={GALLERY_GRID}>
          {shown.map((row) => {
            const Icon = kindIcon(row.slug);
            const look = row.look;
            const badge = lookBadge(row, states.get(row.slug), t);
            return (
              <GalleryCard
                key={row.slug}
                href={consoleItemHref("kinds", row.slug, filters)}
                Icon={Icon}
                title={row.name}
                foot={
                  badge ? (
                    <StatusPill kind={badge.kind} label={badge.label} />
                  ) : undefined
                }
                description={
                  look === null
                    ? t("row.loading")
                    : look === "failed"
                      ? t("row.failed")
                      : t("row.parts", {
                          card: look.card.name,
                          detail: look.detail.name,
                        })
                }
                preview={
                  <CellThumb
                    cellKey={
                      look && look !== "failed" ? look.card.cellKey : null
                    }
                    Icon={Icon}
                    label={t("state.default")}
                    title={row.name}
                  />
                }
              />
            );
          })}
        </div>
      </ListCard>
    </>
  );
}
