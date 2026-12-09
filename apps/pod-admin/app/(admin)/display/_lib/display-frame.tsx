"use client";

/**
 * The Display page's frame (`display/layout.tsx`): ONE header, the "Needs
 * attention" row (only when something needs it), then a slim sidebar beside
 * the place (founder-validated design, 6 Dec 2026).
 *
 * The sidebar, top to bottom: the search box (where the place has something
 * to search), ONE visible row of filters (Space, then the place's own chip,
 * which a place puts in the row's slot with `DisplayFilters`), then the
 * three sections, Looks, Cells and Pages, each with its count, and under
 * them, quietly, the places that keep their own pages (Views and boards,
 * Single objects, Renderers). From `lg` it is FIXED beside the scrolling
 * place (founder, 7 Dec 2026): sticky, at most the window's height, and it
 * scrolls on its own when it is taller. Under `lg` it stacks above the place
 * and the sections are a row.
 *
 * An ITEM (a look, a cell, a page: `displayItemOf`) is its own full page
 * (founder, 7 Dec 2026): the frame then draws no header, no attention row
 * and no sidebar, only the page column; the item's console carries its own
 * header with the trail back to its section.
 */
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { AlertTriangle, Palette, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useMemo, useState, type ReactNode } from "react";
import { navLabel } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { objectMark } from "../../../_lib/object/kind-icon";
import { FilterChip, FilterRow } from "../../components/filter-chip";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../components/list-search-box";
import { PageHeader, PageShell } from "../../components/page-header";
import { StatusPill } from "../../components/status-pill";
import { attentionStrip, type AttentionItem } from "./attention";
import { POD_WIDE_SPACE, sharedFilters } from "./console/console-filters";
import { useConsoleQuery } from "./console/use-console-query";
import { CATALOGS } from "./copy";
import type { CountRead } from "./display-counts";
import { DisplayShellContext } from "./display-shell";
import {
  CONSOLE_SECTIONS,
  OTHER_PLACES,
  SPACE_PARAM,
  activeDisplayPlace,
  consoleSectionOf,
  displayItemOf,
  displayTabHref,
  placeSearch,
  type ConsoleSectionKey,
  type DisplayPlaceKey,
  type DisplayTabKey,
} from "./display-tabs";
import { DisplayToolbarEnd } from "./display-toolbar";
import { FOCUS_OUTLINE } from "./focus";
import { useDisplayAttention } from "./use-display-attention";
import { useDisplayCounts } from "./use-display-counts";

/**
 * Each section's mark. Cells and Pages wear their kind's icon and colour from
 * the vocabulary door (cell, document); Looks has no kind of its own (each
 * look wears the mark of the kind it draws), so its mark stays neutral.
 */
const SECTION_MARKS: Record<
  ConsoleSectionKey,
  { Icon: LucideIcon; color?: string }
> = {
  looks: { Icon: Palette },
  cells: objectMark("cell"),
  pages: objectMark("document"),
};

/** The count each section shows (`display-counts.ts`). */
const SECTION_COUNTS: Record<ConsoleSectionKey, DisplayTabKey> = {
  looks: "looks",
  cells: "blocks",
  pages: "pages",
};

export function DisplayFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "";
  if (displayItemOf(pathname)) {
    return <PageShell width="wide">{children}</PageShell>;
  }
  return (
    <DisplayBrowseFrame pathname={pathname}>{children}</DisplayBrowseFrame>
  );
}

function DisplayBrowseFrame({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  const t = useT(CATALOGS);
  const strip = attentionStrip(useDisplayAttention());
  const counts = useDisplayCounts();
  const place = activeDisplayPlace(pathname);
  const search = useDebouncedQuery();
  const [filterSlot, setFilterSlot] = useState<HTMLElement | null>(null);
  const { setInput } = search;
  const shell = useMemo(
    () => ({
      query: search.query,
      filterSlot,
      clearSearch: () => setInput(""),
    }),
    [search.query, filterSlot, setInput]
  );
  const section = consoleSectionOf(place);
  return (
    <PageShell width="wide">
      <PageHeader
        title={navLabel("display")}
        description={t("page.description")}
      />
      {strip && <AttentionRow items={strip} />}
      <DisplayShellContext.Provider value={shell}>
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:gap-8">
          <aside
            aria-label={t("nav.label")}
            // Fixed beside the place: sticky under the top nav (h-11), at
            // most the window's height, scrolling on its own when taller.
            // The 4px inset keeps the focus outlines inside its scroll box.
            className="flex shrink-0 flex-col gap-3 lg:sticky lg:top-4 lg:-m-1 lg:max-h-[calc(100dvh-5rem)] lg:w-[15.5rem] lg:overflow-y-auto lg:overscroll-contain lg:p-1"
          >
            {place && (
              <DisplayToolbar
                place={place}
                search={search.input}
                onSearch={search.setInput}
                onSlot={setFilterSlot}
              />
            )}
            <DisplaySideNav place={place} counts={counts} />
          </aside>
          <div className="min-w-0 flex-1">
            {place && !section && <DisplayToolbarEnd />}
            {children}
          </div>
        </div>
      </DisplayShellContext.Provider>
    </PageShell>
  );
}

/**
 * The sidebar's search and its ONE row of filters: the Space chip on the
 * three sections (shared by them: it stays set from one to the other), then
 * the slot each place draws its own chip into.
 */
export function DisplayToolbar({
  place,
  search,
  onSearch,
  onSlot,
}: {
  place: DisplayPlaceKey;
  search: string;
  onSearch: (value: string) => void;
  onSlot: (el: HTMLElement | null) => void;
}) {
  const t = useT(CATALOGS);
  const label = placeSearch(place);
  const section = consoleSectionOf(place);
  return (
    <div className="flex flex-col gap-2">
      {label && (
        <ListSearch
          value={search}
          onChange={onSearch}
          label={t(label)}
          className=""
        />
      )}
      <FilterRow
        className=""
        wrap
        filters={
          <>
            {section && (
              <Suspense fallback={null}>
                <SpaceChip />
              </Suspense>
            )}
            <div ref={onSlot} className="contents" />
          </>
        }
      />
    </div>
  );
}

/** Where the items live: a space, or the whole pod (pod-wide and built-in). */
function SpaceChip() {
  const t = useT(CATALOGS);
  const { space } = useConsoleQuery();
  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  return (
    <FilterChip<string>
      label={t("filter.space")}
      allLabel={t("filter.space.all")}
      param={SPACE_PARAM}
      value={space}
      showCount={false}
      options={[
        { id: POD_WIDE_SPACE, label: t("filter.space.pod") },
        ...(spaces.data ?? []).map((s) => ({ id: s.id, label: s.name })),
      ]}
    />
  );
}

/**
 * "Needs attention" as ONE slim row: the most urgent item (the strip's
 * order: broken, then waiting on a person, then could not check), opening
 * the place that fixes it, and the others behind "N more", each a door too.
 */
export function AttentionRow({ items }: { items: AttentionItem[] }) {
  const t = useT(CATALOGS);
  const [top, ...rest] = items;
  if (!top) return null;
  return (
    <div
      role="region"
      aria-label={t("attention.title")}
      className="mb-5 flex h-9 min-w-0 items-center gap-2 rounded-lg bg-foreground/[0.04] px-3 text-[12.5px] ring-1 ring-inset ring-foreground/10"
    >
      <AlertTriangle
        className="h-3.5 w-3.5 shrink-0 text-foreground/55"
        aria-hidden
      />
      <span className="hidden shrink-0 font-medium text-foreground sm:inline">
        {t("attention.title")}
      </span>
      <Link
        href={displayTabHref(top.tab, top.query)}
        className={`min-w-0 flex-1 truncate rounded-sm text-foreground/80 hover:text-foreground hover:underline ${FOCUS_OUTLINE}`}
      >
        {top.text}
      </Link>
      <StatusPill kind={top.tone} label={top.mark} className="shrink-0" />
      {rest.length > 0 && (
        <Dropdown>
          <DropdownTrigger>
            <Button
              size="sm"
              variant="light"
              radius="md"
              className="h-7 min-w-0 shrink-0 px-2 text-[12px] text-foreground/65"
            >
              {t("attention.more", { n: rest.length })}
            </Button>
          </DropdownTrigger>
          <DropdownMenu aria-label={t("attention.title")}>
            {rest.map((item) => (
              <DropdownItem
                key={item.key}
                as={Link}
                href={displayTabHref(item.tab, item.query)}
                endContent={<StatusPill kind={item.tone} label={item.mark} />}
              >
                {item.text}
              </DropdownItem>
            ))}
          </DropdownMenu>
        </Dropdown>
      )}
    </div>
  );
}

/**
 * The sections: one link per section, its mark, its words and its count,
 * the current one marked; then, under a hairline, the places that keep their
 * own pages. A link to another section keeps the Space filter. An open
 * item's siblings are on its own page (the trail's menu), not here.
 */
export function DisplaySideNav({
  place,
  counts,
}: {
  place: DisplayPlaceKey | null;
  counts: Record<DisplayTabKey, CountRead>;
}) {
  const t = useT(CATALOGS);
  const active = consoleSectionOf(place);
  return (
    <nav
      aria-label={t("tabs.label")}
      className="flex gap-px overflow-x-auto lg:flex-col lg:overflow-visible"
    >
      <ul className="-mx-0.5 flex shrink-0 gap-px px-0.5 py-0.5 lg:flex-col">
        {CONSOLE_SECTIONS.map((section) => {
          const selected = section.key === active;
          const mark = SECTION_MARKS[section.key];
          return (
            <li key={section.key} className="shrink-0">
              <Suspense
                fallback={
                  <SectionLink
                    href={displayTabHref(section.place)}
                    selected={selected}
                    Icon={mark.Icon}
                    color={mark.color}
                    label={t(section.label)}
                    count={counts[SECTION_COUNTS[section.key]]}
                  />
                }
              >
                <SectionLinkKeepingSpace
                  place={section.place}
                  selected={selected}
                  Icon={mark.Icon}
                  color={mark.color}
                  label={t(section.label)}
                  count={counts[SECTION_COUNTS[section.key]]}
                />
              </Suspense>
            </li>
          );
        })}
      </ul>
      <div
        aria-hidden
        className="mx-2 my-1 hidden border-t border-foreground/[0.08] lg:block"
      />
      <ul className="-mx-0.5 flex shrink-0 gap-px px-0.5 py-0.5 lg:flex-col">
        {OTHER_PLACES.map((other) => (
          <li key={other.place} className="shrink-0">
            <SectionLink
              href={displayTabHref(other.place)}
              selected={other.place === place}
              label={t(other.label)}
              count={other.place === "views" ? counts.views : null}
              quiet
            />
          </li>
        ))}
      </ul>
    </nav>
  );
}

function SectionLinkKeepingSpace({
  place,
  ...rest
}: Omit<Parameters<typeof SectionLink>[0], "href"> & {
  place: DisplayPlaceKey;
}) {
  const { query } = useConsoleQuery();
  return (
    <SectionLink href={displayTabHref(place, sharedFilters(query))} {...rest} />
  );
}

function SectionLink({
  href,
  selected,
  Icon,
  color,
  label,
  count,
  quiet = false,
}: {
  href: string;
  selected: boolean;
  Icon?: LucideIcon;
  /** The section's identity colour, on its icon (its word stays). */
  color?: string;
  label: string;
  count: CountRead | null;
  /** A place with its own page: smaller words, no mark. */
  quiet?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={selected ? "page" : undefined}
      className={[
        "flex items-center gap-2.5 rounded-lg px-2.5 tracking-tight transition-colors",
        quiet ? "h-7 text-[12.5px]" : "h-8 text-[13px]",
        FOCUS_OUTLINE,
        selected
          ? "bg-foreground/[0.07] font-semibold text-foreground"
          : quiet
            ? "font-normal text-foreground/60 hover:bg-content2/50 hover:text-foreground"
            : "font-medium text-foreground/65 hover:bg-content2/50 hover:text-foreground",
      ].join(" ")}
    >
      {Icon && (
        <Icon
          className="h-4 w-4 shrink-0"
          style={color ? { color } : undefined}
          strokeWidth={2}
          aria-hidden
        />
      )}
      <span className="whitespace-nowrap">{label}</span>
      {count && <SectionCount read={count} />}
    </Link>
  );
}

/** A section's count: the number, nothing while it loads, a mark if it failed. */
function SectionCount({ read }: { read: CountRead }) {
  const t = useT(CATALOGS);
  const base =
    "ml-auto pl-2 text-[11.5px] font-medium tabular-nums text-foreground/65";
  if (read.state === "counted") {
    return <span className={base}>{read.n}</span>;
  }
  if (read.state === "failed") {
    return (
      <span className={base} title={t("count.failed")}>
        <span aria-hidden>?</span>
        <span className="sr-only">{t("count.failed")}</span>
      </span>
    );
  }
  return null;
}
