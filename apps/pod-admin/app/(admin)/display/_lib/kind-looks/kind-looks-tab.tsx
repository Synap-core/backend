"use client";

/**
 * Display › Looks: how each kind of record is drawn, as a gallery of the
 * kinds with a look of their OWN (founder, 7 Dec 2026: a look that is only
 * Synap's default shows nothing), a page of 24 at a time (like Cells and
 * Pages); the kinds Synap's default draws are ONE quiet line under it, which
 * unfolds into their names (each a door to its look). Each tile a small
 * render of the cell that draws its card (or its mark: Synap's default
 * look, a look drawn by the app, a read that failed, each in its own words),
 * the kind's own icon and colour, its name (the door to the look's own page,
 * `LookItem`, `/building-blocks/looks/kinds/<slug>`), ONE state mark and
 * "Card: … · Detail: …". An old address `?open=<slug>` lands on that page.
 *
 * Reads and filters: `use-kind-looks.ts` (one hook with the item page's
 * sibling menu). The section's second filter is "Chosen by" (`?chosen=`:
 * you, a space, the pod), beside the frame's Space chip.
 */
import { Button } from "@heroui/react";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { Suspense, useId, useState, type ReactNode } from "react";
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
  LOOK_FILTER_CHOOSERS,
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
  const listed = looks.listed;
  const start = offset < listed.length ? offset : 0;
  const page = listed.slice(start, start + PAGE_SIZE);
  // Which kinds have a look of their own is known once every look is read.
  const reading =
    looks.profiles.isLoading ||
    looks.pending.length > 0 ||
    looks.whereState === "loading";
  const failed = looks.profiles.isError || looks.whereState === "failed";

  return (
    <>
      <DisplayFilters>
        <FilterChip<ChosenBy>
          label={t("filter.chosenBy")}
          param={CHOSEN_PARAM}
          value={looks.chosenBy}
          options={LOOK_FILTER_CHOOSERS.map((c) => ({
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
        count={looks.profiles.isSuccess && !reading ? listed.length : null}
        loading={reading && !failed}
        isError={failed}
        onRetry={() => {
          if (looks.whereState === "failed") looks.retryWhere();
          if (looks.profiles.isError) void looks.profiles.refetch();
        }}
        errorMessage={
          looks.whereState === "failed"
            ? shell("scope.failed")
            : t("list.failed")
        }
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
          ) : looks.shown.length === 0 || looks.anyListed ? (
            <NoMatch place="kinds" message={t("list.noMatch")} />
          ) : (
            // Every kind shown uses Synap's default: the line below lists them.
            <span>{t("list.noneChosen")}</span>
          )
        }
        pagination={{
          kind: "offset",
          offset: start,
          limit: PAGE_SIZE,
          total: listed.length,
          onOffsetChange: setOffset,
        }}
        footer={
          looks.anyPageFailed || (!reading && looks.defaults.length > 0) ? (
            <>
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
              {!reading && looks.defaults.length > 0 && (
                <DefaultLooksLine
                  // Re-seeded when the list empties or fills: open when it
                  // is all the section holds.
                  key={listed.length === 0 ? "alone" : "under"}
                  rows={looks.defaults}
                  filters={filters}
                  open={listed.length === 0}
                />
              )}
            </>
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
 * The kinds Synap's default draws, as ONE quiet line ("12 kinds use Synap's
 * default look") that unfolds into their names, each a door to its look's
 * page, where a cell is chosen for it. Open from the start when no kind has
 * a look of its own (the line is then all the section holds).
 */
function DefaultLooksLine({
  rows,
  filters,
  open: startOpen,
}: {
  rows: readonly KindLookRow[];
  filters: Record<string, string>;
  open: boolean;
}) {
  const t = kindLooksT();
  const [open, setOpen] = useState(startOpen);
  const id = useId();
  return (
    <div className="mt-3 border-t border-foreground/[0.06] pt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1.5 rounded-sm py-1 text-left text-[12.5px] text-foreground/65 hover:text-foreground ${FOCUS_OUTLINE}`}
      >
        <ChevronRight
          aria-hidden
          className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
        />
        {t("defaults.line", { n: rows.length })}
      </button>
      {/* Drawn only when open: a `hidden` list with `flex` stays shown. */}
      {open && (
        <ul id={id} className="flex flex-wrap gap-x-4 gap-y-1 pb-1 pl-5 pt-1">
          {rows.map((row) => (
            <li key={row.slug}>
              <Link
                href={consoleItemHref("kinds", row.slug, filters)}
                className={`rounded-sm text-[12.5px] text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground ${FOCUS_OUTLINE}`}
              >
                {row.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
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
          : shell("state.app.title")
      }
      title={row.name}
    />
  );
}

/**
 * One look as its own page (`/building-blocks/looks/kinds/<slug>`): the look console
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
    return <LookConsole key={row.slug} row={row} back={back} />;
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
