"use client";

/**
 * The current section's items, under its row in the Display sidebar: the
 * section opened as a tree (founder-validated design, 6 Dec 2026). Each item
 * is its mark and its name, a door to the item in the console, the open one
 * marked; the list keeps the section's filters and search (the same hook and
 * the same cached reads as the gallery), is capped, and ends with "Show all
 * N" (the gallery) when it holds more. A failed read says so, never an
 * empty tree.
 *
 * Items are listed by name, flat: grouping them by the kind a cell draws, or
 * by the object a page is attached to, needs reads the pod does not have.
 */
import Link from "next/link";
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
  type ConsoleSectionKey,
} from "../display-tabs";
import { filtersOf } from "./console-filters";
import { useConsoleQuery } from "./use-console-query";

/** Items listed under the section before "Show all". */
export const TREE_CAP = 12;

export interface TreeItem {
  key: string;
  name: string;
  mark?: { kind: StatusKind; label: string } | null;
}

export function SectionTree({ section }: { section: ConsoleSectionKey }) {
  const looksT = kindLooksT();
  const pagesT = useT(PAGES);
  const looks = useKindLooks({ enabled: section === "looks" });
  const states = useLookStates();
  const cells = useCells({ enabled: section === "cells" });
  const pages = usePages({ enabled: section === "pages" });
  const read =
    section === "looks"
      ? {
          loading: looks.profiles.isLoading,
          failed: looks.profiles.isError,
          retry: () => void looks.profiles.refetch(),
          total: looks.shown.length,
          items: looks.shown.map((r): TreeItem => ({
            key: r.slug,
            name: r.name,
            mark: lookBadge(r, states.get(r.slug), looksT),
          })),
        }
      : section === "cells"
        ? {
            loading: cells.custom.isLoading,
            // The built-ins stay listed when the custom cells fail.
            failed: false,
            retry: () => void cells.custom.refetch(),
            total: cells.shown.length,
            items: uniqueByKey(
              cells.shown.map((r): TreeItem => ({ key: r.key, name: r.name }))
            ),
          }
        : {
            loading: pages.page.isLoading,
            failed: pages.page.isError,
            retry: () => void pages.page.refetch(),
            total: pages.total ?? pages.rows.length,
            items: pages.rows.map((r): TreeItem => ({
              key: r.id,
              name: pageTitle(r, pagesT("row.untitled")),
            })),
          };
  return <TreeList section={section} {...read} />;
}

/**
 * One item per key: a cell opens by its key, and a custom cell may reuse a
 * built-in's key (or two spaces one key). The first one is kept: the list
 * puts custom cells first, the row the console then opens.
 */
export function uniqueByKey(items: readonly TreeItem[]): TreeItem[] {
  const seen = new Set<string>();
  return items.filter((i) => !seen.has(i.key) && (seen.add(i.key), true));
}

export function TreeList({
  section,
  loading,
  failed,
  retry,
  total,
  items,
}: {
  section: ConsoleSectionKey;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  total: number;
  items: readonly TreeItem[];
}) {
  const t = useT(CATALOGS);
  const { query, open } = useConsoleQuery();
  const filters = filtersOf(query);
  const place = CONSOLE_SECTIONS.find((s) => s.key === section)!.place;
  if (loading) {
    return (
      <div className="ml-6 flex flex-col gap-1.5 py-1" aria-hidden>
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="h-5 animate-pulse rounded bg-foreground/[0.05]"
          />
        ))}
      </div>
    );
  }
  if (failed) {
    return (
      <p className="ml-6 py-1 text-[12px] text-status-down" role="status">
        {t("nav.listFailed")}{" "}
        <button
          type="button"
          onClick={retry}
          className="rounded-sm underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          {t("console.tryAgain")}
        </button>
      </p>
    );
  }
  if (items.length === 0) return null;
  return (
    <ul className="ml-4 flex flex-col gap-px border-l border-foreground/[0.08] py-1 pl-2">
      {items.slice(0, TREE_CAP).map((item) => {
        const current = item.key === open;
        return (
          <li key={item.key}>
            <Link
              href={consoleItemHref(place, item.key, filters)}
              aria-current={current ? "page" : undefined}
              className={[
                "flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-[12.5px] transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                current
                  ? "bg-foreground/[0.07] font-medium text-foreground"
                  : "text-foreground/70 hover:bg-content2/50 hover:text-foreground",
              ].join(" ")}
            >
              {item.mark && (
                <StatusDot kind={item.mark.kind} label={item.mark.label} />
              )}
              <span className="min-w-0 truncate">{item.name}</span>
            </Link>
          </li>
        );
      })}
      {total > TREE_CAP && (
        <li>
          <Link
            href={consoleItemHref(place, null, filters)}
            className="flex h-7 items-center rounded-md px-2 text-[12px] font-medium text-foreground/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            {t("nav.showAll", { n: total })}
          </Link>
        </li>
      )}
    </ul>
  );
}
