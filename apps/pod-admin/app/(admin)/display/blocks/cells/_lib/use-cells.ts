"use client";

/**
 * The Cells section's reads, ONE hook for the sidebar's tree, the gallery
 * and the open cell (`cells-model.ts` says what each read is):
 * `widgetDefinitions.listMeta` (custom cells), the built-in manifest,
 * `surfaces.usageHealth` (where each is used) and the spaces' names
 * (`usePlaceSpaces`: a member's own spaces only).
 *
 * Filters, from the address: the search (the frame's box), where the cell
 * lives (the scope Display was opened in and the Space chip,
 * `useDisplayWhere`: a custom cell's space; a built-in and a pod-wide cell
 * are pod-wide) and `?origin=` (custom or built-in).
 */
import { useMemo } from "react";
import { trpc } from "../../../../../../lib/trpc";
import { useT } from "../../../../../../lib/i18n/locale-provider";
import { filterBySearch } from "../../../../components/list-search";
import { whereMatches, whereState } from "../../../_lib/console/display-where";
import { useConsoleQuery } from "../../../_lib/console/use-console-query";
import { useDisplayWhere } from "../../../_lib/console/use-display-where";
import { usePlaceSpaces } from "../../../_lib/console/use-place-spaces";
import { useDisplaySearch } from "../../../_lib/display-shell";
import { CATALOGS } from "./copy";
import {
  builtInCells,
  cellRows,
  type CellOrigin,
  type UsageRead,
} from "./cells-model";

/** The address's name of the Origin filter. */
export const ORIGIN_PARAM = "origin";
export const ORIGINS: readonly CellOrigin[] = ["custom", "built-in"];

function originOf(raw: string | null): CellOrigin | null {
  return ORIGINS.find((o) => o === raw) ?? null;
}

export function useCells({ enabled = true }: { enabled?: boolean } = {}) {
  const t = useT(CATALOGS);
  const query = useDisplaySearch();
  const { param } = useConsoleQuery();
  const { where, retry: retryWhere } = useDisplayWhere();
  const origin = originOf(param(ORIGIN_PARAM));
  const custom = trpc.widgetDefinitions.listMeta.useQuery(undefined, {
    staleTime: 60_000,
    enabled,
  });
  const usageQuery = trpc.surfaces.usageHealth.useQuery(undefined, {
    staleTime: 60_000,
    enabled,
  });
  const spaces = usePlaceSpaces({ enabled });
  const builtIns = useMemo(() => builtInCells(), []);
  const usage = useMemo<UsageRead>(
    () =>
      usageQuery.isLoading
        ? { read: "loading" }
        : usageQuery.isError || !usageQuery.data
          ? { read: "failed" }
          : { read: "ok", report: usageQuery.data },
    [usageQuery.isLoading, usageQuery.isError, usageQuery.data]
  );
  const rows = useMemo(
    () => cellRows({ builtIns, custom: custom.data ?? [], usage }),
    [builtIns, custom.data, usage]
  );
  const shown = useMemo(
    () =>
      filterBySearch(
        rows.filter(
          (r) =>
            (origin === null || r.origin === origin) &&
            whereMatches(where, r.workspaceId)
        ),
        query,
        (r) => [r.name, r.key, r.description ?? ""]
      ),
    [rows, origin, where, query]
  );
  const spaceName = useMemo(() => {
    const byId = new Map((spaces.data ?? []).map((s) => [s.id, s.name]));
    return (id: string | null) =>
      id === null
        ? t("cells.space.pod")
        : (byId.get(id) ??
          t(spaces.isError ? "cells.space.unread" : "cells.space.one"));
  }, [spaces.data, spaces.isError, t]);
  return {
    rows,
    shown,
    /** A project's spaces still read (`loading`) or not read (`failed`). */
    whereState: whereState(where),
    retryWhere,
    origin,
    custom,
    usage,
    usageQuery,
    spaceName,
    /** contentKind per custom cell key: what part of a look it may draw. */
    contentKinds: useMemo(
      () =>
        new Map(
          (custom.data ?? []).map((c) => [c.typeKey, c.contentKind ?? null])
        ),
      [custom.data]
    ),
  };
}
