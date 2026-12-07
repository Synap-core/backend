"use client";

/**
 * The Looks section's reads, ONE hook for the sidebar's tree, the gallery
 * and the open look (the same inputs, so one cached answer each):
 *
 *   • `profiles.list` — every kind the viewer can see (one row per slug);
 *   • `profiles.kindLooks` — per page of 50 kinds, all pages at once, the
 *     card and detail renderer and who chose each, read for the whole pod
 *     (no space rung: the Space filter says where a kind LIVES);
 *   • `widgetDefinitions.listMeta` — the cells' names (and the parts they
 *     are made for, which the change picker reads).
 *
 * Filters, all from the address: the search (the frame's box), `?space=`
 * (the kind's own space, or pod-wide) and `?chosen=` (who chose its look).
 * Shaping in `kind-looks-model.ts`.
 */
import { useMemo } from "react";
import { trpc } from "../../../../../lib/trpc";
import { spaceMatches } from "../console/console-filters";
import { useConsoleQuery } from "../console/use-console-query";
import { useDisplaySearch } from "../display-shell";
import { kindLooksT } from "./copy";
import {
  CHOSEN_BY_ORDER,
  kindLookRows,
  slugPages,
  type ChosenBy,
  type KindLookAnswer,
  type KindLookRow,
} from "./kind-looks-model";

/** The address's name of the "Chosen by" filter. */
export const CHOSEN_PARAM = "chosen";

function chosenOf(raw: string | null): ChosenBy | null {
  return CHOSEN_BY_ORDER.find((c) => c === raw) ?? null;
}

export function useKindLooks({ enabled = true }: { enabled?: boolean } = {}) {
  const t = kindLooksT();
  const search = useDisplaySearch();
  const { space, param } = useConsoleQuery();
  const chosenBy = chosenOf(param(CHOSEN_PARAM));

  const profiles = trpc.profiles.list.useQuery(undefined, {
    staleTime: 60_000,
    enabled,
  });
  const cells = trpc.widgetDefinitions.listMeta.useQuery(undefined, {
    staleTime: 60_000,
    enabled,
  });
  const slugs = useMemo(
    () => [
      ...new Set(
        (profiles.data?.profiles ?? [])
          .filter((p) => p.profileKind !== "role")
          .map((p) => p.slug)
      ),
    ],
    [profiles.data]
  );
  const pages = trpc.useQueries((q) =>
    slugPages(slugs).map((page) =>
      q.profiles.kindLooks(
        { profileSlugs: page, workspaceId: null },
        { staleTime: 30_000, retry: false, enabled }
      )
    )
  );
  const answers = useMemo(() => {
    const out = new Map<string, KindLookAnswer | "failed">();
    slugPages(slugs).forEach((page, i) => {
      const res = pages[i];
      if (res?.isError) page.forEach((s) => out.set(s, "failed"));
      for (const look of (res?.data?.looks ?? []) as KindLookAnswer[]) {
        out.set(look.profileSlug, look);
      }
    });
    return out;
  }, [slugs, pages]);
  const cellNames = useMemo(
    () => new Map((cells.data ?? []).map((c) => [c.typeKey, c.name] as const)),
    [cells.data]
  );
  const rows = useMemo(
    () =>
      kindLookRows(profiles.data?.profiles ?? [], answers, cellNames, {
        builtInCard: t("builtIn.card"),
        builtInPage: t("builtIn.page"),
      }),
    [profiles.data, answers, cellNames, t]
  );
  const needle = search.trim().toLowerCase();
  const shown = useMemo(
    () =>
      rows.filter(
        (r: KindLookRow) =>
          (!needle ||
            r.name.toLowerCase().includes(needle) ||
            r.slug.includes(needle)) &&
          spaceMatches(r.workspaceId, space) &&
          (chosenBy === null || r.chosenBy === chosenBy)
      ),
    [rows, needle, space, chosenBy]
  );
  return {
    rows,
    shown,
    chosenBy,
    profiles,
    cells,
    anyPageFailed: pages.some((p) => p.isError),
    retryPages: () => pages.forEach((p) => p.isError && void p.refetch()),
  };
}
