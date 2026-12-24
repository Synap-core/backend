"use client";

/**
 * The pod's MAPS in pod admin (graph consolidation step 7, inventory
 * 4049a8d4): the `data-map` cell on /data, `engine-map` on /engine,
 * `kinds-map` on /kinds and `entity-graph` on /entities, each a cell of the pod's renderer bundle run in a
 * module frame with no space (the viewer's whole floor; the frame door
 * floors every read). Pod admin never draws a graph itself (decision
 * c91d26dc): this file only places the cell.
 *
 *   - the cell runs: it is read and run in a frame (`CellByKey`);
 *   - no bundle, or a bundle without the cell: the map comes with a Synap
 *     plan, said in a plain tone (no mark, no Retry, no frame);
 *   - a failed renderer read: the failure with Retry (`FailedWithDoor`);
 *   - a cell this pod hides: "can't be shown here", beside the page's door.
 *
 * On Data and Engine the map IS the screen (decision 573c6a88, `screen`): it
 * fills the region its page gives it, and its host shows the selected node
 * beside it (`MAP_HOST_SELECTS` on the frame's filters, the panel of
 * `map-section-page.tsx`).
 */

import type { ReactNode } from "react";
import { MAP_HOST_SELECTS } from "@synap-core/types/cell-bridge";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import {
  bundleCellPlacement,
  type BundleCellPlacement,
} from "../bundle-cell/placement";
import { RendererSkeleton } from "../object/content/module-frame";
import { CellByKey, FailedWithDoor } from "../object/content/rendered-object";
import { GRAPH_CELL_CATALOGS } from "./copy";

/**
 * The map cells of Synap's renderer bundle (`synap-renderers.yaml`).
 * `entity-graph`: the whole graph, every thing the viewer reads
 * (`graph.skeleton`), on the Entities page (decision 2329f2e0).
 */
export const GRAPH_MAPS = [
  "data-map",
  "engine-map",
  "kinds-map",
  "entity-graph",
] as const;
export type GraphMapId = (typeof GRAPH_MAPS)[number];

const NO_FILTERS = { filters: {} };
/** The map on its own page: the host shows the node the person selects. */
const HOST_SELECTS = { filters: { ...MAP_HOST_SELECTS } };

/**
 * The scope a map on its own page reads in (decision 573c6a88): the pod,
 * one space (its lens), or one project (its anchor: the frame reads with
 * the project lens, one map of its spaces).
 */
export type GraphMapScope =
  | { kind: "pod" }
  | { kind: "workspace"; id: string }
  | { kind: "project"; id: string };

function MapAbsent({
  map,
  plan,
  door,
}: {
  map: GraphMapId;
  plan: boolean;
  door?: ReactNode;
}) {
  const t = useT(GRAPH_CELL_CATALOGS);
  return (
    <section
      aria-label={t("plan.title")}
      className="flex flex-col items-start gap-1 rounded-lg bg-content2 px-4 py-4"
      data-testid={`${map}-absent`}
    >
      {plan && (
        <p className="text-small font-medium text-foreground">
          {t("plan.title")}
        </p>
      )}
      <p className="max-w-prose text-small text-foreground/70">
        {plan ? t(`${map}.plan.body`) : t("unavailable")}
      </p>
      {door}
    </section>
  );
}

/** One map, as `placement` says to draw it. Pure of reads: its tests drive it. */
export function GraphMapView({
  map,
  placement,
  onRetry,
  door,
  screen = false,
  scope = { kind: "pod" },
}: {
  map: GraphMapId;
  placement: BundleCellPlacement;
  onRetry: () => void;
  /** The page's door beside a map that is not drawn. */
  door?: ReactNode;
  /**
   * The map is the page's screen: it fills its region (the frame takes the
   * window's height under it, `FillBottomGapContext` says what stays under
   * it), and the page shows the selected node beside it.
   */
  screen?: boolean;
  /** Where it reads (a screen map only); default the pod. */
  scope?: GraphMapScope;
}) {
  const t = useT(GRAPH_CELL_CATALOGS);
  switch (placement.state) {
    case "loading":
      return <RendererSkeleton subject="cell" />;
    case "failed":
      return (
        <FailedWithDoor
          subject="cell"
          failure={placement.failure}
          retry={onRetry}
          door={door}
        />
      );
    case "absent":
      return <MapAbsent map={map} plan door={door} />;
    case "cell":
      return (
        <div
          className={
            screen
              ? "h-full min-h-0 overflow-hidden rounded-lg"
              : "h-[720px] min-h-[480px] overflow-hidden rounded-lg"
          }
          data-testid={`${map}-frame`}
        >
          <CellByKey
            // Another scope is another frame: its lens rides its start.
            key={scope.kind === "pod" ? "pod" : `${scope.kind}:${scope.id}`}
            cellKey={placement.cellKey}
            identity={
              screen
                ? scope.kind === "project"
                  ? {
                      ...HOST_SELECTS,
                      anchor: { kind: "project", id: scope.id },
                    }
                  : HOST_SELECTS
                : NO_FILTERS
            }
            workspaceId={scope.kind === "workspace" ? scope.id : null}
            title={t(`${map}.frame`)}
            fill
            fallback={<MapAbsent map={map} plan={false} door={door} />}
            subject="cell"
          />
        </div>
      );
  }
}

/** One map, read from the pod's renderer status. */
export function GraphMap({ map, door }: { map: GraphMapId; door?: ReactNode }) {
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  return (
    <GraphMapView
      map={map}
      placement={bundleCellPlacement(status, map)}
      onRetry={() => void status.refetch()}
      door={door}
    />
  );
}
