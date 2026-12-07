"use client";

/**
 * A section's items, as the menu of its item pages' trail (founder, 7 Dec
 * 2026: an item opens as its own page, and the tree left the sidebar; the
 * last crumb, "Cells", opens a menu of the section's other items). Each
 * entry is a door to that item's page, keeping the section's filters, the
 * open one marked; the menu is capped and ends with "Show all N" (the
 * gallery) when the section holds more. A failed read says so with Try
 * again, never an empty menu; custom cells that failed while the built-ins
 * listed say so too.
 *
 * The same hooks and the same cached reads as the gallery. Items are listed
 * by name, flat: grouping them by the kind a cell draws, or by the object a
 * page is attached to, needs reads the pod does not have.
 */
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { Check, ChevronDown } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { kindLooksT } from "../kind-looks/copy";
import { lookBadge } from "../kind-looks/look-badge";
import { useKindLooks } from "../kind-looks/use-kind-looks";
import { useLookStates } from "../kind-looks/use-look-write";
import { useCells } from "../../blocks/cells/_lib/use-cells";
import { usePages } from "../../pages/_lib/use-pages";
import { pageTitle } from "../../pages/_lib/pages-model";
import { CATALOGS as PAGES } from "../../pages/_lib/copy";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { StatusDot, type StatusKind } from "../../../components/status-pill";
import { CATALOGS } from "../copy";
import {
  CONSOLE_SECTIONS,
  consoleItemHref,
  displayItemOf,
  type ConsoleSectionKey,
  type DisplayPlaceKey,
} from "../display-tabs";
import { filtersOf } from "./console-filters";
import { useConsoleQuery } from "./use-console-query";

/** Items listed in the menu before "Show all". */
export const TREE_CAP = 12;

export interface TreeItem {
  key: string;
  name: string;
  mark?: { kind: StatusKind; label: string } | null;
}

/** A section's items as its menu reads them. */
export interface SectionItemsRead {
  loading: boolean;
  failed: boolean;
  /** Some items could not be read while others listed (custom cells). */
  partial: boolean;
  retry: () => void;
  total: number;
  items: readonly TreeItem[];
}

export function useSectionItems(section: ConsoleSectionKey): SectionItemsRead {
  const looksT = kindLooksT();
  const pagesT = useT(PAGES);
  const looks = useKindLooks({ enabled: section === "looks" });
  const states = useLookStates();
  const cells = useCells({ enabled: section === "cells" });
  const pages = usePages({ enabled: section === "pages" });
  if (section === "looks") {
    // What Looks lists: the kinds with a look of their own (the kinds
    // Synap's default draws are one line there, not items).
    return {
      loading: looks.profiles.isLoading || looks.pending.length > 0,
      failed: looks.profiles.isError,
      partial: false,
      retry: () => void looks.profiles.refetch(),
      total: looks.listed.length,
      items: looks.listed.map((r): TreeItem => ({
        key: r.slug,
        name: r.name,
        mark: lookBadge(r, states.get(r.slug), looksT),
      })),
    };
  }
  if (section === "cells") {
    const items = uniqueByKey(
      cells.shown.map((r): TreeItem => ({ key: r.key, name: r.name }))
    );
    return {
      loading: cells.custom.isLoading,
      // The built-ins stay listed when the custom cells fail: said as partial.
      failed: false,
      partial: cells.custom.isError,
      retry: () => void cells.custom.refetch(),
      total: items.length,
      items,
    };
  }
  return {
    loading: pages.page.isLoading,
    failed: pages.page.isError,
    partial: false,
    retry: () => void pages.page.refetch(),
    total: pages.total ?? pages.rows.length,
    items: pages.rows.map((r): TreeItem => ({
      key: r.id,
      name: pageTitle(r, pagesT("row.untitled")),
    })),
  };
}

/**
 * One item per key: a cell opens by its key, and a custom cell may reuse a
 * built-in's key (or two spaces one key). The first one is kept: the list
 * puts custom cells first, the row the item page then opens.
 */
export function uniqueByKey(items: readonly TreeItem[]): TreeItem[] {
  const seen = new Set<string>();
  return items.filter((i) => !seen.has(i.key) && (seen.add(i.key), true));
}

/** One entry of the sibling menu. */
export type SiblingEntry =
  | {
      kind: "item";
      key: string;
      label: string;
      href: string;
      current: boolean;
      mark?: TreeItem["mark"];
    }
  | { kind: "all"; key: string; label: string; href: string }
  | { kind: "loading"; key: string; label: string }
  | { kind: "retry"; key: string; label: string };

/**
 * What the sibling menu lists, PURE: each item a door to its page with the
 * section's filters, the open one marked, capped, then "Show all N" (the
 * gallery); while loading one quiet line; a failed read (or a partial one)
 * a Try again entry, never an empty menu.
 */
export function siblingEntries(
  read: SectionItemsRead,
  place: DisplayPlaceKey,
  filters: Record<string, string>,
  open: string | null,
  words: {
    loading: string;
    failed: string;
    partial: string;
    showAll: (n: number) => string;
  }
): SiblingEntry[] {
  if (read.loading)
    return [{ kind: "loading", key: "loading", label: words.loading }];
  if (read.failed)
    return [{ kind: "retry", key: "retry", label: words.failed }];
  const out: SiblingEntry[] = read.items.slice(0, TREE_CAP).map((item) => ({
    kind: "item",
    key: `item:${item.key}`,
    label: item.name,
    href: consoleItemHref(place, item.key, filters),
    current: item.key === open,
    mark: item.mark,
  }));
  if (read.partial) {
    out.push({ kind: "retry", key: "retry", label: words.partial });
  }
  if (read.total > TREE_CAP) {
    out.push({
      kind: "all",
      key: "all",
      label: words.showAll(read.total),
      href: consoleItemHref(place, null, filters),
    });
  }
  return out;
}

/**
 * The menu beside the section's crumb on an item page: the section's other
 * items, one door each. Its trigger is named ("Other cells"); the open item
 * is checked.
 */
export function SiblingMenu({
  section,
  label,
}: {
  section: ConsoleSectionKey;
  /** The section's words, for the trigger's name. */
  label: string;
}) {
  const t = useT(CATALOGS);
  const read = useSectionItems(section);
  const { query } = useConsoleQuery();
  const pathname = usePathname() ?? "";
  const place = CONSOLE_SECTIONS.find((s) => s.key === section)!.place;
  const open = displayItemOf(pathname)?.key ?? null;
  const entries = siblingEntries(read, place, filtersOf(query), open, {
    loading: t("siblings.loading"),
    failed: t("nav.listFailed"),
    partial: t("siblings.partial"),
    showAll: (n) => t("nav.showAll", { n }),
  });
  const name = t("siblings.label", { section: label });
  return (
    <Dropdown placement="bottom-start">
      <DropdownTrigger>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          className="h-6 w-6 min-w-6 text-foreground/65"
          aria-label={name}
          title={name}
        >
          <ChevronDown className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </DropdownTrigger>
      <DropdownMenu
        aria-label={name}
        className="max-h-[min(24rem,70dvh)] max-w-80 overflow-y-auto"
        disabledKeys={entries
          .filter((e) => e.kind === "loading")
          .map((e) => e.key)}
      >
        {entries.map((entry) =>
          entry.kind === "item" ? (
            <DropdownItem
              key={entry.key}
              as={Link}
              href={entry.href}
              textValue={entry.label}
              startContent={
                entry.mark ? (
                  <StatusDot kind={entry.mark.kind} label={entry.mark.label} />
                ) : undefined
              }
              endContent={
                entry.current ? (
                  <Check
                    className="h-3.5 w-3.5"
                    aria-label={t("siblings.current")}
                  />
                ) : undefined
              }
              className={entry.current ? "font-semibold" : undefined}
            >
              {entry.label}
            </DropdownItem>
          ) : entry.kind === "all" ? (
            <DropdownItem key={entry.key} as={Link} href={entry.href}>
              {entry.label}
            </DropdownItem>
          ) : entry.kind === "retry" ? (
            <DropdownItem
              key={entry.key}
              onPress={read.retry}
              className="text-status-down"
              description={t("console.tryAgain")}
            >
              {entry.label}
            </DropdownItem>
          ) : (
            <DropdownItem key={entry.key}>{entry.label}</DropdownItem>
          )
        )}
      </DropdownMenu>
    </Dropdown>
  );
}
