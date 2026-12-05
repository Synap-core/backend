"use client";

/**
 * The Display page's frame (`display/layout.tsx`): ONE header, the "Needs
 * attention" row (only when something needs it), then a sidebar of the
 * four sections beside the place's page (founder, 5 Dec 2026: a sidebar
 * replaced the top tabs; the routes did not move, so every old address
 * still lands). Above the place sits the page's ONE toolbar row
 * (`display-shell.tsx`): the search, the place's filter chips, then the
 * part switch and the gallery / list switch (`display-toolbar.tsx`). The
 * look is the console's: `PageHeader`, the side nav's rows, `StatusPill`.
 */
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { AlertTriangle, Blocks, Palette, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { navLabel } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { kindIcon } from "../../../_lib/object/kind-icon";
import { FilterRow } from "../../components/filter-chip";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../components/list-search-box";
import { PageHeader, PageShell } from "../../components/page-header";
import { StatusPill } from "../../components/status-pill";
import { attentionStrip, type AttentionItem } from "./attention";
import { CATALOGS } from "./copy";
import type { CountRead } from "./display-counts";
import { DisplayShellContext } from "./display-shell";
import {
  DISPLAY_TABS,
  activeDisplayPlace,
  activeDisplayTab,
  displayTabHref,
  displayTabLanding,
  placeSearch,
  type DisplayPlaceKey,
  type DisplayTabKey,
} from "./display-tabs";
import { DisplayToolbarEnd } from "./display-toolbar";
import { useDisplayAttention } from "./use-display-attention";
import { useDisplayCounts } from "./use-display-counts";

/** Each section's mark: the kind it lists where it lists one. */
const SECTION_ICONS: Record<DisplayTabKey, LucideIcon> = {
  views: kindIcon("view"),
  pages: kindIcon("document"),
  looks: Palette,
  blocks: Blocks,
};

export function DisplayFrame({ children }: { children: ReactNode }) {
  const t = useT(CATALOGS);
  const pathname = usePathname() ?? "";
  const strip = attentionStrip(useDisplayAttention());
  const counts = useDisplayCounts();
  const place = activeDisplayPlace(pathname);
  const search = useDebouncedQuery();
  const [filterSlot, setFilterSlot] = useState<HTMLElement | null>(null);
  const shell = useMemo(
    () => ({ query: search.query, filterSlot }),
    [search.query, filterSlot]
  );
  return (
    <PageShell>
      <PageHeader
        title={navLabel("display")}
        description={t("page.description")}
      />
      {strip && <AttentionRow items={strip} />}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:gap-8">
        <DisplaySideNav active={activeDisplayTab(pathname)} counts={counts} />
        <div className="min-w-0 flex-1">
          <DisplayShellContext.Provider value={shell}>
            {place && (
              <DisplayToolbar
                place={place}
                search={search.input}
                onSearch={search.setInput}
                onSlot={setFilterSlot}
              />
            )}
            {children}
          </DisplayShellContext.Provider>
        </div>
      </div>
    </PageShell>
  );
}

/**
 * The page's one toolbar row: the search where the place has something to
 * search, the slot the place's chips are drawn into, then the switches.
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
  return (
    <FilterRow
      search={
        label ? (
          <ListSearch
            value={search}
            onChange={onSearch}
            label={t(label)}
            className=""
          />
        ) : undefined
      }
      filters={<div ref={onSlot} className="contents" />}
      tabs={<DisplayToolbarEnd />}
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
        className="min-w-0 flex-1 truncate rounded-sm text-foreground/80 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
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
 * The sidebar: one link per section of the one list, its mark, its words and
 * its count, the current one marked. Under `lg` it is a row that scrolls
 * sideways above the place, as the tabs did.
 */
export function DisplaySideNav({
  active,
  counts,
}: {
  active: DisplayTabKey | null;
  counts: Record<DisplayTabKey, CountRead>;
}) {
  const t = useT(CATALOGS);
  return (
    <nav aria-label={t("tabs.label")} className="shrink-0 lg:w-52">
      <ul className="-mx-0.5 flex gap-px overflow-x-auto px-0.5 py-0.5 lg:flex-col">
        {DISPLAY_TABS.map((tab) => {
          const selected = tab.key === active;
          const Icon = SECTION_ICONS[tab.key];
          return (
            <li key={tab.key} className="shrink-0">
              <Link
                href={displayTabLanding(tab.key)}
                aria-current={selected ? "page" : undefined}
                className={[
                  "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13px] tracking-tight transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                  selected
                    ? "bg-foreground/[0.07] font-semibold text-foreground"
                    : "font-medium text-foreground/65 hover:bg-content2/50 hover:text-foreground",
                ].join(" ")}
              >
                <Icon
                  className="h-4 w-4 shrink-0"
                  strokeWidth={2}
                  aria-hidden
                />
                <span className="whitespace-nowrap">{t(tab.label)}</span>
                <SectionCount read={counts[tab.key]} />
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** A section's count: the number, nothing while it loads, a mark if it failed. */
function SectionCount({ read }: { read: CountRead }) {
  const t = useT(CATALOGS);
  const base =
    "ml-auto pl-2 text-[11.5px] font-medium tabular-nums text-foreground/45";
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
