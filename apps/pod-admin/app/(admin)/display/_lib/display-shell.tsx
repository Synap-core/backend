"use client";

/**
 * The Display page's ONE toolbar row, shared by every place (founder, 5 Dec
 * 2026: one search row and filters for the whole page, not one per tab).
 * The frame (`display-frame.tsx`) draws the row once, above the place:
 * the search box, a slot for the place's own filter chips, then the part
 * switch and the gallery / list switch. A place never draws a toolbar of its
 * own; it reads the search with `useDisplaySearch` and puts its chips in the
 * slot with `DisplayFilters`.
 *
 * What each piece means on each place:
 *   - the search keeps what was typed while the person moves between
 *     places (the frame is the layout, it stays mounted); a place with
 *     nothing to search (`placeSearch` null: Single objects, Renderers)
 *     draws no box and reads no query, and the text applies again on the
 *     next place that searches;
 *   - a filter belongs to its place: its chip shows only there, keeps its
 *     place's meaning (Space on Views is where a view lives; Space on Each
 *     kind is whose looks are shown) and is reset when the person leaves the
 *     place, except a filter kept in the address (`?drawn=no`, `?origin=`).
 *
 * Rendered outside the frame (a test of one place), `useDisplaySearch` reads
 * "" and `DisplayFilters` draws its chips where it stands.
 */
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface DisplayShell {
  /** The debounced search text ("" = none). */
  query: string;
  /** Where the place's filter chips go, once the row is mounted. */
  filterSlot: HTMLElement | null;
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
