"use client";

/**
 * The pod's MAPS in pod admin (graph consolidation step 7, inventory
 * 4049a8d4): the `data-map` cell on /data, `engine-map` on /engine and
 * `kinds-map` on /kinds, each a cell of the pod's renderer bundle run in a
 * module frame with no space (the viewer's whole floor; the frame door
 * floors every read). Pod admin never draws a graph itself (decision
 * c91d26dc): this file only places the cell.
 *
 *   - the cell runs: it is read and run in a frame (`CellByKey`);
 *   - no bundle, or a bundle without the cell: the map comes with a Synap
 *     plan, said in a plain tone (no mark, no Retry, no frame);
 *   - a failed renderer read: the failure with Retry (`FailedWithDoor`);
 *   - a cell this pod hides: "can't be shown here", beside the page's door.
 */

import type { ReactNode } from "react";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import {
  bundleCellPlacement,
  type BundleCellPlacement,
} from "../bundle-cell/placement";
import { RendererSkeleton } from "../object/content/module-frame";
import { CellByKey, FailedWithDoor } from "../object/content/rendered-object";
import { GRAPH_CELL_CATALOGS } from "./copy";

/** The map cells of Synap's renderer bundle (`synap-renderers.yaml`). */
export const GRAPH_MAPS = ["data-map", "engine-map", "kinds-map"] as const;
export type GraphMapId = (typeof GRAPH_MAPS)[number];

const NO_FILTERS = { filters: {} };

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
}: {
  map: GraphMapId;
  placement: BundleCellPlacement;
  onRetry: () => void;
  /** The page's door beside a map that is not drawn. */
  door?: ReactNode;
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
        <div className="h-[520px] min-h-[360px] overflow-hidden rounded-lg">
          <CellByKey
            cellKey={placement.cellKey}
            identity={NO_FILTERS}
            workspaceId={null}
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

/** A section dashboard's map: its heading, then the map. */
export function GraphMapSection({ map }: { map: GraphMapId }) {
  const t = useT(GRAPH_CELL_CATALOGS);
  return (
    <section aria-label={t(`${map}.frame`)} className="flex flex-col gap-2">
      <h2 className="text-[14px] font-medium tracking-tight text-foreground">
        {t(`${map}.title`)}
      </h2>
      <GraphMap map={map} />
    </section>
  );
}
