"use client";

/**
 * The Views tab's reads of the census (`views.adminList` layoutCounts) of
 * the scope Display was opened in (the whole pod, a space or a project:
 * `useDisplayWhere`), and the installed renderers (`renderers.status`). The
 * tab's one line and the sidebar's count share these queries, so they cost no
 * extra request. (The views are no longer a "Needs attention" item: that row
 * said the same thing a second time.)
 */
import { trpc } from "../../../../../lib/trpc";
import { readRenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import { viewsCensusInput } from "../../_lib/console/display-where";
import { useDisplayWhere } from "../../_lib/console/use-display-where";
import { undrawnSummary, type UndrawnRead } from "./views-model";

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
