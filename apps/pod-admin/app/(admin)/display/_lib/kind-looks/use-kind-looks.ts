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
 * Filters, all from the address: the search (the frame's box), where the
 * kind lives (the scope Display was opened in and the Space chip,
 * `useDisplayWhere`) and `?chosen=` (who chose its look).
 * Shaping in `kind-looks-model.ts`. The rows themselves, with no filter
 * (`useKindLookRows`), are also what the Display sidebar counts.
 */
import { useMemo } from "react";
import { trpc } from "../../../../../lib/trpc";
import { whereMatches, whereState } from "../console/display-where";
import { useConsoleQuery } from "../console/use-console-query";
import { useDisplayWhere } from "../console/use-display-where";
import { useDisplaySearch } from "../display-shell";
import { kindLooksT } from "./copy";
import {
  LOOK_FILTER_CHOOSERS,
  kindLookRows,
  lookAnswersOf,
  slugPages,
  splitLooks,
  type ChosenBy,
  type KindLookRow,
} from "./kind-looks-model";

/** The address's name of the "Chosen by" filter. */
export const CHOSEN_PARAM = "chosen";

function chosenOf(raw: string | null): ChosenBy | null {
  return LOOK_FILTER_CHOOSERS.find((c) => c === raw) ?? null;
}

/**
 * Every kind's look, unfiltered: the kinds, their looks (all pages at once)
 * and the cells' names. The Looks list filters it; the sidebar counts it.
 */
export function useKindLookRows({
  enabled = true,
}: { enabled?: boolean } = {}) {
  const t = kindLooksT();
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
  const answers = useMemo(
    () =>
      lookAnswersOf(
        slugPages(slugs),
        pages.map((p) => ({ isError: p.isError, data: p.data }))
      ),
    [slugs, pages]
  );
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
  return {
    rows,
    profiles,
    cells,
    anyPageFailed: pages.some((p) => p.isError),
    retryPages: () => pages.forEach((p) => p.isError && void p.refetch()),
  };
}

export function useKindLooks({ enabled = true }: { enabled?: boolean } = {}) {
  const search = useDisplaySearch();
  const { param } = useConsoleQuery();
  const { where, retry: retryWhere } = useDisplayWhere();
  const chosenBy = chosenOf(param(CHOSEN_PARAM));
  const { rows, profiles, cells, anyPageFailed, retryPages } = useKindLookRows({
    enabled,
  });
  const needle = search.trim().toLowerCase();
  const shown = useMemo(
    () =>
      rows.filter(
        (r: KindLookRow) =>
          (!needle ||
            r.name.toLowerCase().includes(needle) ||
            r.slug.includes(needle)) &&
          whereMatches(where, r.workspaceId) &&
          (chosenBy === null || r.chosenBy === chosenBy)
      ),
    [rows, needle, where, chosenBy]
  );
  // The items (a chosen look, or one that could not be read) and the kinds
  // Synap's default draws, folded into one line (founder, 7 Dec 2026).
  const split = useMemo(() => splitLooks(shown), [shown]);
  // Whether ANY kind (filters aside) is listed: "no kind has a look of its
  // own" is said only then; a filter that leaves none is a no-match.
  const anyListed = useMemo(() => splitLooks(rows).listed.length > 0, [rows]);
  return {
    rows,
    shown,
    /** A project's spaces still read (`loading`) or not read (`failed`). */
    whereState: whereState(where),
    retryWhere,
    listed: split.listed,
    defaults: split.defaults,
    pending: split.pending,
    anyListed,
    chosenBy,
    profiles,
    cells,
    anyPageFailed,
    retryPages,
  };
}
