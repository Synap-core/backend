"use client";

/**
 * The Display sidebar's counts (`display-counts.ts` says what each counts).
 * Views (the census of `use-views-attention.ts`), kinds and cells use the
 * same input as the reads already on the page, so they share one cached
 * answer; Pages is one more read of one row, for its total.
 */
import { trpc } from "../../../../lib/trpc";
import { displayCounts, type CountRead } from "./display-counts";
import type { DisplayTabKey } from "./display-tabs";

export function useDisplayCounts(): Record<DisplayTabKey, CountRead> {
  const views = trpc.views.adminList.useQuery(
    { limit: 1 },
    { staleTime: 60_000 }
  );
  const pages = trpc.documents.adminListPages.useQuery(
    { limit: 1 },
    { staleTime: 60_000 }
  );
  const profiles = trpc.profiles.list.useQuery(undefined, {
    staleTime: 60_000,
  });
  const cells = trpc.widgetDefinitions.listMeta.useQuery(undefined, {
    staleTime: 60_000,
  });
  return displayCounts({ views, pages, profiles, cells });
}
