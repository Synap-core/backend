"use client";

/**
 * The Display sidebar's counts (`display-counts.ts` says what each counts).
 * Views (the census of `use-views-attention.ts`), looks and cells use the
 * same input as the reads already on the page, so they share one cached
 * answer (Looks: `useKindLookRows`, the reads the Looks list filters); Pages
 * is one more read of one row, for its total.
 */
import { trpc } from "../../../../lib/trpc";
import {
  chosenLookCount,
  displayCounts,
  type CountRead,
} from "./display-counts";
import type { DisplayTabKey } from "./display-tabs";
import { useKindLookRows } from "./kind-looks/use-kind-looks";

export function useDisplayCounts(): Record<DisplayTabKey, CountRead> {
  const views = trpc.views.adminList.useQuery(
    { limit: 1 },
    { staleTime: 60_000 }
  );
  const pages = trpc.documents.adminListPages.useQuery(
    { limit: 1 },
    { staleTime: 60_000 }
  );
  const looks = useKindLookRows();
  return displayCounts({
    views,
    pages,
    looks: chosenLookCount({
      profiles: looks.profiles,
      pagesFailed: looks.anyPageFailed,
      rows: looks.rows,
    }),
    cells: looks.cells,
  });
}
