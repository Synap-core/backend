"use client";

/**
 * Display › Looks: how each kind of record is drawn, as a gallery of the
 * kinds, a page of 24 at a time (like Cells and Pages): each tile a small
 * render of the cell that draws its card (or its mark: Synap's default
 * look, a look drawn by the app, a read that failed, each in its own words),
 * the kind's own icon and colour, its name (the door to the look's own page,
 * `LookItem`, `/display/looks/kinds/<slug>`), ONE state mark and
 * "Card: … · Detail: …". An old address `?open=<slug>` lands on that page.
 *
 * Reads and filters: `use-kind-looks.ts` (one hook with the item page's
 * sibling menu). The section's second filter is "Chosen by" (`?chosen=`),
 * beside the frame's Space chip.
 */
import { Button } from "@heroui/react";
import Link from "next/link";
import { Suspense, useState, type ReactNode } from "react";
import { navHref, navLabel } from "../../../../../lib/console-nav";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { objectMark } from "../../../../_lib/object/kind-icon";
import { FilterChip } from "../../../components/filter-chip";
import { GALLERY_GRID, GalleryCard } from "../../../components/gallery-card";
import { ListCard } from "../../../components/list-page";
import { StatusPill } from "../../../components/status-pill";
import { PageSkeleton } from "../../../components/page-header";
import { CATALOGS } from "../copy";
import { CellThumb, IdentityMark, ThumbFrames } from "../console/cell-thumb";
import { filtersOf } from "../console/console-filters";
import {
  ConsoleItemMissing,
  type ConsoleBack,
} from "../console/object-console";
import { useConsoleQuery, useOpenRedirect } from "../console/use-console-query";
import { DisplayFilters, NoMatch } from "../display-shell";
import { consoleItemHref } from "../display-tabs";
import { FOCUS_OUTLINE } from "../focus";
import { kindLooksT } from "./copy";
import {
  CHOSEN_BY_ORDER,
  type ChosenBy,
  type KindLookRow,
} from "./kind-looks-model";
import { lookBadge } from "./look-badge";
import { LookConsole } from "./look-console";
import { CHOSEN_PARAM, useKindLooks } from "./use-kind-looks";
import { useLookStates } from "./use-look-write";

/** Tiles on one page of the gallery (as Cells and Pages). */
const PAGE_SIZE = 24;

export function KindLooksTab() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <KindLooksInner />
    </Suspense>
  );
}

function KindLooksInner() {
  useOpenRedirect("kinds");
  const t = kindLooksT();
  const shell = useT(CATALOGS);
  const { query } = useConsoleQuery();
  const looks = useKindLooks();
  const states = useLookStates();
  const [offset, setOffset] = useState(0);
  const filters = filtersOf(query);

  const chosenLabel = (c: ChosenBy): string =>
    c === "you"
      ? t("chosen.you")
      : c === "space"
        ? t("chosen.space")
        : c === "pod"
          ? t("chosen.pod")
          : t("chosen.builtIn");

  // A filter that shrank the list below this page starts it over.
  const start = offset < looks.shown.length ? offset : 0;
  const page = looks.shown.slice(start, start + PAGE_SIZE);

  return (
    <>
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
      <ListCard
        variant="flat"
        title={shell("section.looks")}
        hint={t("section.hint")}
        count={looks.profiles.isSuccess ? looks.shown.length : null}
        loading={looks.profiles.isLoading}
        isError={looks.profiles.isError}
        onRetry={() => void looks.profiles.refetch()}
        errorMessage={t("list.failed")}
        rowCount={page.length}
        emptyMessage={
          looks.rows.length === 0 ? (
            // Only kinds make looks: the door to where kinds are made.
            <span className="flex flex-col items-center gap-2">
              <span>{t("list.empty")}</span>
              <Link
                href={navHref("kinds")}
                className={`rounded-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground ${FOCUS_OUTLINE}`}
              >
                {navLabel("kinds")}
              </Link>
            </span>
          ) : (
            <NoMatch place="kinds" message={t("list.noMatch")} />
          )
        }
        pagination={{
          kind: "offset",
          offset: start,
          limit: PAGE_SIZE,
          total: looks.shown.length,
          onOffsetChange: setOffset,
        }}
        footer={
          looks.anyPageFailed ? (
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
          ) : undefined
        }
      >
        <ThumbFrames order={page.map((r) => r.slug)}>
          <div className={GALLERY_GRID}>
            {page.map((row) => {
              const mark = objectMark(row.slug);
              const badge = lookBadge(row, states.get(row.slug), t);
              return (
                <GalleryCard
                  key={row.slug}
                  href={consoleItemHref("kinds", row.slug, filters)}
                  Icon={mark.Icon}
                  color={mark.color}
                  title={row.name}
                  foot={
                    badge ? (
                      <StatusPill kind={badge.kind} label={badge.label} />
                    ) : undefined
                  }
                  description={
                    row.look === null
                      ? t("row.loading")
                      : row.look === "failed"
                        ? t("row.failed")
                        : t("row.parts", {
                            card: row.look.card.name,
                            detail: row.look.detail.name,
                          })
                  }
                  preview={<LookThumb row={row} />}
                />
              );
            })}
          </div>
        </ThumbFrames>
      </ListCard>
    </>
  );
}

/**
 * A look's tile preview, every state in its own words (code review U3): its
 * read in flight (a pulse), its read failed, its card drawn by a cell (the
 * cell, small), Synap's default look, or a look the app draws.
 */
function LookThumb({ row }: { row: KindLookRow }) {
  const t = kindLooksT();
  const shell = useT(CATALOGS);
  const mark = objectMark(row.slug);
  const box = (body: ReactNode) => (
    <div
      aria-hidden
      inert
      className="relative h-32 overflow-hidden rounded-xl bg-foreground/[0.03] ring-1 ring-inset ring-foreground/[0.06]"
    >
      {body}
    </div>
  );
  if (row.look === null) {
    return box(
      <div className="h-full w-full rounded-xl bg-foreground/[0.05] shimmer-pulse" />
    );
  }
  if (row.look === "failed") {
    return box(
      <IdentityMark
        Icon={mark.Icon}
        color={mark.color}
        label={t("state.failed")}
      />
    );
  }
  const card = row.look.card;
  return (
    <CellThumb
      id={row.slug}
      cellKey={card.cellKey}
      Icon={mark.Icon}
      color={mark.color}
      label={
        card.source === "default" || card.source === null
          ? t("state.default")
          : shell("preview.none")
      }
      title={row.name}
    />
  );
}

/**
 * One look as its own page (`/display/looks/kinds/<slug>`): the look console
 * at full width, its trail back to Looks with the filters it was opened from.
 */
export function LookItem({ slug }: { slug: string }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <LookItemInner slug={slug} />
    </Suspense>
  );
}

function LookItemInner({ slug }: { slug: string }) {
  const t = kindLooksT();
  const shell = useT(CATALOGS);
  const { query } = useConsoleQuery();
  const looks = useKindLooks();
  const back: ConsoleBack = {
    href: consoleItemHref("kinds", null, filtersOf(query)),
    label: shell("section.looks"),
    section: "looks",
  };
  const row = looks.rows.find((r) => r.slug === slug);
  if (row) {
    return (
      <LookConsole key={row.slug} row={row} back={back} cells={looks.cells} />
    );
  }
  if (looks.profiles.isLoading) return <PageSkeleton />;
  return (
    <ConsoleItemMissing
      back={back}
      failed={looks.profiles.isError}
      failedMessage={t("list.failed")}
      onRetry={() => void looks.profiles.refetch()}
    />
  );
}
