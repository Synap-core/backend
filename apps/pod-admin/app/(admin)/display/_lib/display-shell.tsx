"use client";

/**
 * What the Display frame (`display-frame.tsx`) shares with the place beside
 * its sidebar: the ONE search box's text (debounced), the slot where a place
 * draws its own filter chips (`DisplayFilters`: the sidebar's one row of
 * filters, after the Space chip), and the act that clears the search.
 *
 *   - the search keeps what was typed while the person moves between
 *     places (the frame is the layout, it stays mounted); a place with
 *     nothing to search (`placeSearch` null: Single objects, Renderers)
 *     draws no box and reads no query;
 *   - a filter belongs to its place: its chip shows only there and is kept
 *     in the address (`?space=`, `?origin=`, `?drawn=no`).
 *
 * Rendered outside the frame (an item's own page, a test of one place),
 * `useDisplaySearch` reads "" and `DisplayFilters` draws its chips where it
 * stands.
 */
import Link from "next/link";
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useT } from "../../../../lib/i18n/locale-provider";
import { useScopeOnly } from "./console/use-console-query";
import { CATALOGS } from "./copy";
import { displayTabHref, type DisplayPlaceKey } from "./display-tabs";
import { FOCUS_OUTLINE } from "./focus";

export interface DisplayShell {
  /** The debounced search text ("" = none). */
  query: string;
  /** Where the place's filter chips go, once the row is mounted. */
  filterSlot: HTMLElement | null;
  /** Empties the search box. */
  clearSearch: () => void;
}

export const DisplayShellContext = createContext<DisplayShell | null>(null);

/** The page's one search, as the current place should apply it. */
export function useDisplaySearch(): string {
  return useContext(DisplayShellContext)?.query ?? "";
}

/** A place's filter chips, drawn in the page's one toolbar row. */
export function DisplayFilters({ children }: { children: ReactNode }) {
  const shell = useContext(DisplayShellContext);
  if (!shell) return <>{children}</>;
  if (!shell.filterSlot) return null;
  return createPortal(children, shell.filterSlot);
}

/**
 * A list that has items but none passes the filters: what it says, and ONE
 * door that clears them (every filter of the address but the scope, and the
 * search box).
 */
export function NoMatch({
  place,
  message,
}: {
  place: DisplayPlaceKey;
  message: string;
}) {
  const t = useT(CATALOGS);
  const shell = useContext(DisplayShellContext);
  // Clearing the filters keeps the scope Display was opened in.
  const scope = useScopeOnly();
  return (
    <span className="flex flex-col items-center gap-2">
      <span>{message}</span>
      <Link
        href={displayTabHref(place, scope)}
        onClick={() => shell?.clearSearch()}
        className={`rounded-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground ${FOCUS_OUTLINE}`}
      >
        {t("console.clearFilters")}
      </Link>
    </span>
  );
}
