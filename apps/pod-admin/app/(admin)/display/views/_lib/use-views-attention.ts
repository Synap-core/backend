"use client";

/**
 * The Views tab's reads of the census (`views.adminList` layoutCounts) of
 * the scope Display was opened in (the whole pod, a space or a project:
 * `useDisplayWhere`), and the installed renderers (`renderers.status`), and
 * its source for the Display page's "Needs attention" strip
 * (`../../_lib/use-display-attention.ts`). The tab's notice, the strip and
 * the sidebar's count share these queries, so they cost no extra request.
 */
import { trpc } from "../../../../../lib/trpc";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { readRenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import type { AttentionItem } from "../../_lib/attention";
import {
  whereInput,
  type DisplayWhere,
} from "../../_lib/console/display-where";
import { useDisplayWhere } from "../../_lib/console/use-display-where";
import { CATALOGS } from "./copy";
import {
  undrawnSummary,
  viewsAttention,
  type UndrawnRead,
} from "./views-model";

/**
 * The census of a scope (`limit: 1`: only its total and counts are read):
 * ONE input, so the tab, the strip and the sidebar's count share its answer.
 */
export function viewsCensusInput(scoped: DisplayWhere) {
  return { limit: 1, ...whereInput(scoped) };
}

/** The scope's census and the renderers. */
export function useUndrawnViews(): UndrawnRead & { retry: () => void } {
  const { scoped } = useDisplayWhere();
  const census = trpc.views.adminList.useQuery(viewsCensusInput(scoped), {
    staleTime: 60_000,
  });
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const parsed = readRenderersStatus(status.data);
  const retry = () => {
    void census.refetch();
    void status.refetch();
  };
  if (census.isError || status.isError || (status.data && !parsed))
    return { state: "failed", retry };
  if (!census.data || !parsed) return { state: "loading", retry };
  return {
    state: "ready",
    summary: undrawnSummary(parsed, census.data.layoutCounts),
    retry,
  };
}

export function useViewsAttention(): AttentionItem[] {
  const t = useT(CATALOGS);
  return viewsAttention(useUndrawnViews(), {
    undrawn: (n) => t("attention.title", { n }),
    undrawnMark: t("mark.app"),
    unchecked: t("attention.unchecked"),
    uncheckedMark: t("attention.uncheckedMark"),
  }).map((item) => ({ ...item, tab: "views" }));
}
