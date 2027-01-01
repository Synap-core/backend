"use client";

/**
 * The frame of Views and Building blocks (`views/layout.tsx`,
 * `building-blocks/layout.tsx`): ONE header, the "Needs attention" row (only
 * when something needs it), the part switch of Building blocks (Cells, In
 * use, Renderers), then ONE row of controls: the search box (where the place has
 * something to search), the Space chip, the place's own chip (a place puts
 * it in the row's slot with `DisplayFilters`) and the gallery / list switch
 * (where the place draws a list). The pod's own sidebar is the only sidebar:
 * Display had a second one, and it is gone (founder, 19-20 Dec 2026).
 *
 * Opened inside a space or a project (`?scope=`, its sidebar's links), every
 * place lists that scope's items (`useDisplayWhere`, the one rule); every
 * link keeps the scope, except Renderers, which is the pod's by nature.
 *
 * An ITEM (a cell: `displayItemOf`) is its own full page (founder,
 * 7 Dec 2026): the frame then draws no header, no attention row and no
 * controls, only the page column; the item's console carries its own header
 * with the trail back to its section.
 */
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useMemo, useState, type ReactNode } from "react";
import { settingsHref } from "../../../../lib/console-nav";
import { FindInMarketplace } from "../../marketplace/_lib/marketplace-link";
import { navWord } from "../../components/copy";
import { useT } from "../../../../lib/i18n/locale-provider";
import { FilterChip, FilterRow } from "../../components/filter-chip";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../components/list-search-box";
import {
  PageFallback,
  PageHeader,
  PageShell,
} from "../../components/page-header";
import { StatusPill } from "../../components/status-pill";
import { attentionStrip, type AttentionItem } from "./attention";
import { spaceChipOptions, spaceChipShown } from "./console/display-where";
import { useConsoleQuery, useKeptFilters } from "./console/use-console-query";
import { useDisplayWhere } from "./console/use-display-where";
import { usePlaceSpaces } from "./console/use-place-spaces";
import { useConsoleRole } from "../../components/side-nav-role";
import { CATALOGS } from "./copy";
import { DisplayShellContext } from "./display-shell";
import {
  SPACE_PARAM,
  activeDisplayPlace,
  displayItemOf,
  displayParts,
  displayTabHref,
  placeDrawsList,
  placeSearch,
  type DisplayPlaceKey,
} from "./display-tabs";
import { DisplayLayoutSwitch } from "./display-toolbar";
import { FOCUS_OUTLINE } from "./focus";
import { useDisplayAttention } from "./use-display-attention";

export function PlaceFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "";
  if (displayItemOf(pathname)) {
    return <PageShell width="wide">{children}</PageShell>;
  }
  // The frame reads the address's query (the scope, the Space chip):
  // `useSearchParams` waits under a Suspense boundary.
  return (
    <Suspense fallback={<PageFallback />}>
      <PlaceBrowseFrame pathname={pathname}>{children}</PlaceBrowseFrame>
    </Suspense>
  );
}

function PlaceBrowseFrame({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  const t = useT(CATALOGS);
  const strip = attentionStrip(useDisplayAttention());
  const place = activeDisplayPlace(pathname);
  const views = place === "views";
  const member = useConsoleRole() !== "admin";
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
  return (
    <PageShell width="wide">
      <PageHeader
        title={views ? navWord("views") : navWord("buildingBlocks")}
        description={t(
          !views
            ? "page.description.blocks"
            : member
              ? "page.description.views.member"
              : "page.description.views"
        )}
        actions={
          <FindInMarketplace
            kind={views ? "view" : "cell"}
            label={t(views ? "page.find.views" : "page.find.blocks")}
          />
        }
      />
      {strip && <AttentionRow items={strip} />}
      <DisplayShellContext.Provider value={shell}>
        {!views && place && <PartSwitch place={place} />}
        {place && (
          <PlaceToolbar
            place={place}
            search={search.input}
            onSearch={search.setInput}
            onSlot={setFilterSlot}
          />
        )}
        <div className="min-w-0">{children}</div>
      </DisplayShellContext.Provider>
    </PageShell>
  );
}

/** Building blocks' parts, as links: Cells, In use and Renderers. */
function PartSwitch({ place }: { place: DisplayPlaceKey }) {
  const t = useT(CATALOGS);
  const keep = useKeptFilters();
  const parts = displayParts("blocks");
  return (
    <nav
      aria-label={t("tabs.label")}
      className="mb-4 flex gap-1 overflow-x-auto border-b border-foreground/[0.08]"
    >
      {parts.map((part) => {
        const selected = part.key === place;
        return (
          <Link
            key={part.key}
            href={placeHref(part.key as DisplayPlaceKey, keep)}
            aria-current={selected ? "page" : undefined}
            className={[
              "-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 type-caption tracking-tight",
              FOCUS_OUTLINE,
              selected
                ? "border-foreground font-semibold text-foreground"
                : "border-transparent font-medium text-foreground/65 hover:text-foreground",
            ].join(" ")}
          >
            {"label" in part && part.label ? t(part.label) : part.key}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * The page's ONE row of controls: the search, the Space chip (shared by the
 * places that have spaces: it stays set from one to the other), the slot
 * each place draws its own chip into, and the gallery / list switch.
 * Renderers has none of them and draws no row.
 */
export function PlaceToolbar({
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
  // A member's "In use" is one list of places: searched by name, and no
  // space narrows it.
  const member = useConsoleRole() !== "admin";
  const places = member && place === "in-use";
  const label = places ? "search.places" : placeSearch(place);
  const spaces = !places && placeHasSpaces(place);
  // The slot's chips (a cell's origin, a view's layout) exist on every
  // place but Renderers, so the row is drawn where there is a search, a
  // chip or a switch.
  if (!label && !spaces && !placeDrawsList(place)) return null;
  return (
    <FilterRow
      className="mb-4"
      wrap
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
      filters={
        <>
          {spaces && (
            <Suspense fallback={null}>
              <SpaceChip />
            </Suspense>
          )}
          <div ref={onSlot} className="contents" />
        </>
      }
      tabs={placeDrawsList(place) ? <DisplayLayoutSwitch /> : undefined}
    />
  );
}

/**
 * Whether a place's items live in spaces (the Space chip narrows them):
 * every place but Renderers, which is the pod's.
 */
export function placeHasSpaces(place: DisplayPlaceKey): boolean {
  return place !== "renderers";
}

/**
 * Where the items live: a space, or the whole pod (pod-wide and built-in).
 * Inside a space it is not drawn (the scope IS the space); inside a project
 * it offers the project's spaces only (`display-where.ts`).
 */
function SpaceChip() {
  const t = useT(CATALOGS);
  const { space } = useConsoleQuery();
  const { scope, where, projectSpaces } = useDisplayWhere();
  const spaces = usePlaceSpaces({ enabled: spaceChipShown(scope) });
  if (!spaceChipShown(scope)) return null;
  return (
    <FilterChip<string>
      label={t("filter.space")}
      allLabel={t(
        scope?.kind === "project" ? "filter.space.project" : "filter.space.all"
      )}
      param={SPACE_PARAM}
      // Inside a project, a chip naming another space is no filter.
      value={where.kind === "space" || where.kind === "pod-wide" ? space : null}
      showCount={false}
      options={spaceChipOptions(scope, spaces.data ?? [], projectSpaces, {
        offered: true,
        label: t("filter.space.pod"),
      })}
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
  const keep = useKeptFilters();
  const [top, ...rest] = items;
  if (!top) return null;
  // The renderers' controls are in Settings: that is where they are fixed.
  const hrefOf = (item: AttentionItem) =>
    item.tab === "renderers"
      ? settingsHref("renderers")
      : placeHref(item.tab, keep, item.query);
  return (
    <div
      role="region"
      aria-label={t("attention.title")}
      className="mb-5 flex h-9 min-w-0 items-center gap-2 rounded-lg bg-foreground/[0.04] px-3 type-meta ring-1 ring-inset ring-foreground/10"
    >
      <AlertTriangle
        className="h-3.5 w-3.5 shrink-0 text-foreground/55"
        aria-hidden
      />
      <span className="hidden shrink-0 font-medium text-foreground sm:inline">
        {t("attention.title")}
      </span>
      <Link
        href={hrefOf(top)}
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
              className="h-7 min-w-0 shrink-0 px-2 type-meta text-foreground/65"
            >
              {t("attention.more", { n: rest.length })}
            </Button>
          </DropdownTrigger>
          <DropdownMenu aria-label={t("attention.title")}>
            {rest.map((item) => (
              <DropdownItem
                key={item.key}
                as={Link}
                href={hrefOf(item)}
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
 * The ONE spelling of a link from the frame to a place: the kept
 * filters (the place's own query on top), none to a place that is the pod's
 * (Renderers).
 */
export function placeHref(
  place: DisplayPlaceKey,
  keep: Record<string, string>,
  query?: Record<string, string>
): string {
  return displayTabHref(place, {
    ...(placeHasSpaces(place) ? keep : {}),
    ...(query ?? {}),
  });
}
