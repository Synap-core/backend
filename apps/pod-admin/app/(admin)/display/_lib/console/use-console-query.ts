"use client";

/**
 * The console's address as the current page reads it (`console-filters.ts`
 * says what each part means). Under a Suspense boundary (`useSearchParams`).
 */
import { redirect, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import {
  OPEN_PARAM,
  SPACE_PARAM,
  consoleItemHref,
  type DisplayPlaceKey,
} from "../display-tabs";
import { filtersOf, queryOf } from "./console-filters";

/**
 * Where an old address that opened an item inside its list
 * (`?open=<key>`, before item pages) now goes: the item's own page, with the
 * list's other filters kept for its trail. Null when nothing is open.
 */
export function openItemRedirect(
  place: DisplayPlaceKey,
  query: Record<string, string>
): string | null {
  const open = query[OPEN_PARAM];
  return open ? consoleItemHref(place, open, filtersOf(query)) : null;
}

/**
 * A section's list called with `?open=<key>` (an old link, a bookmark): it
 * redirects, during render, to the item's page (`redirect` replaces the
 * history entry, so Back skips the old address).
 */
export function useOpenRedirect(place: DisplayPlaceKey): void {
  const { query } = useConsoleQuery();
  const to = openItemRedirect(place, query);
  if (to) redirect(to);
}

export function useConsoleQuery(): {
  /** Every pair of the address's query. */
  query: Record<string, string>;
  /** The Space filter: null = every space. */
  space: string | null;
  /** Another filter of the section, by its query name. */
  param: (name: string) => string | null;
} {
  const params = useSearchParams();
  const text = params?.toString() ?? "";
  return useMemo(() => {
    const query = queryOf(new URLSearchParams(text));
    return {
      query,
      space: query[SPACE_PARAM] || null,
      param: (name: string) => query[name] || null,
    };
  }, [text]);
}
