"use client";

/**
 * The space map on pod admin's space and project pages (plan d6587451,
 * wave 3; decisions 531b20de, 90f67404, 98be6953): the `space-map` cell of
 * the pod's renderer bundle, run in a module frame anchored to the space or
 * the project. Pod admin never draws the map itself.
 *
 *   - The frame's context is read for its anchor (`surfaces.context`): a
 *     project's names every space it spans, and its reads go with the
 *     project lens (`frameLensFor`), so the map covers what the viewer reads
 *     in each of them.
 *   - `?layer=` (`parseMapLayer`) rides the context as `filters.layer`.
 *   - No bundle, a bundle without the cell, or a cell this pod cannot show:
 *     the identity card and why, beside the door (`MapAbsent`), never blank.
 *   - A failed renderer read, or a failed context read: the failure with its
 *     step and Retry (`FailedWithDoor`, `ModuleFrame`).
 */

import { useMemo, type ReactNode } from "react";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { StatusPill } from "../../(admin)/components/status-pill";
import { IdentityCard } from "../object/content/identity-card";
import { CellByKey, FailedWithDoor } from "../object/content/rendered-object";
import { RendererSkeleton } from "../object/content/module-frame";
import { frameT } from "../object/content/frame-copy";
import type { ScopeFrameAnchor } from "../object/content/use-frame-context";
import { kindIcon, kindLabel } from "../object/kind-icon";
import { SPACE_MAP_CATALOGS } from "./copy";
import {
  mapFilters,
  spaceMapPlacement,
  type SpaceMapAbsence,
  type SpaceMapLayer,
} from "./model";

/** Why the map is not drawn, as the reader reads it. */
export type MapAbsentReason = SpaceMapAbsence | "unavailable";

/**
 * The map is not drawn here: what the page is about (its identity card, no
 * door: the reader is on its page), the mark and why, then the page's door.
 */
export function MapAbsent({
  anchor,
  name,
  reason,
  door,
}: {
  anchor: ScopeFrameAnchor;
  name: string;
  reason: MapAbsentReason;
  door?: ReactNode;
}) {
  const t = useT(SPACE_MAP_CATALOGS);
  const line =
    reason === "no-bundle"
      ? t("map.absent.noBundle")
      : reason === "no-cell"
        ? t("map.absent.noCell")
        : t("map.absent.unavailable");
  return (
    <div className="flex flex-col items-start gap-2 rounded-lg bg-content2 px-3 py-3">
      <IdentityCard
        Icon={kindIcon(anchor.kind)}
        title={name}
        noun={kindLabel(anchor.kind)}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusPill kind="unknown" label={frameT()("renderer.refused.mark")} />
        <p className="text-small text-foreground/85">{line}</p>
      </div>
      {door}
    </div>
  );
}

/** The map of a space or a project, drawn by the bundle's `space-map` cell. */
export function SpaceMap({
  anchor,
  workspaceId,
  name,
  layer,
  door,
}: {
  anchor: ScopeFrameAnchor;
  /** The lens: the space itself, or the project's own space (null: none). */
  workspaceId: string | null;
  /** The space's or project's name (its identity card, the frame's title). */
  name: string;
  /** The layer it opens on (`?layer=`); null opens on every layer. */
  layer: SpaceMapLayer | null;
  /** The page's door beside a map that is not drawn (Open in app). */
  door?: ReactNode;
}) {
  const t = useT(SPACE_MAP_CATALOGS);
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const placement = spaceMapPlacement(status);
  const { kind, id } = anchor;
  // One identity per anchor and layer: a new one would rebuild the frame.
  const identity = useMemo(
    () => ({ anchor: { kind, id }, filters: mapFilters(layer) }),
    [kind, id, layer]
  );
  const absent = (reason: MapAbsentReason) => (
    <MapAbsent anchor={anchor} name={name} reason={reason} door={door} />
  );
  switch (placement.state) {
    case "loading":
      return <RendererSkeleton fill subject="cell" />;
    case "failed":
      return (
        <FailedWithDoor
          subject="cell"
          failure={placement.failure}
          retry={() => void status.refetch()}
          door={door}
        />
      );
    case "absent":
      return absent(placement.reason);
    case "cell":
      return (
        <CellByKey
          cellKey={placement.cellKey}
          identity={identity}
          workspaceId={workspaceId}
          title={t("map.title", { name })}
          fill
          fallback={absent("unavailable")}
          subject="cell"
        />
      );
  }
}
