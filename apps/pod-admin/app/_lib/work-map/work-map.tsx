"use client";

/**
 * THE WORK MAP in pod admin (founder, 9 Dec 2026: "we see first the goals.
 * And then we can dive on one goal and see the sessions on it"): the
 * `work-map` cell of the pod's renderer bundle, run in a module frame
 * anchored to the project. Pod admin never draws the map itself (decision
 * c91d26dc): this file only places the cell.
 *
 *   - on a project: its goals (the frame reads `work.graph` with the project
 *     lens, read once);
 *   - with a goal (`goalId`, sent as `filters.trackId`): that goal's
 *     sessions. The anchor stays the goal's project: the lens is the door's.
 *
 * A card of the map asks the host to open its goal or session (the frame's
 * open door, `handleFrameOpen`, routed by `openIn`).
 *
 *   - the cell runs: it takes the map's own height (the page scrolls, never
 *     a box inside it);
 *   - no bundle, or a bundle without the cell (an older bundle): `fallback`
 *     when the page has one (the goal page's session list: the page as it
 *     was), else the plan note in a plain tone (no mark, no Retry, no frame);
 *   - a failed renderer read: the failure with Retry, and `fallback` under
 *     it; never the plan note.
 *
 * As a Home choice: the cell is `cell:<bundle>:work-map`, so a project's
 * Home resolution that names it draws the goals map with no code here
 * (`ScopeHome` runs any cell with the project anchor); this component is for
 * pages that place it themselves.
 */

import { useMemo, type ReactNode } from "react";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import {
  bundleCellPlacement,
  type BundleCellPlacement,
} from "../bundle-cell/placement";
import { RendererSkeleton } from "../object/content/module-frame";
import { CellByKey, FailedWithDoor } from "../object/content/rendered-object";
import { WORK_MAP_CATALOGS } from "./copy";

/** The cell's name in Synap's renderer bundle (`synap-renderers.yaml`). */
export const WORK_MAP_CELL = "work-map";
/** The filter the cell reads the goal from (`work.graph`'s one param). */
export const WORK_MAP_GOAL_FILTER = "trackId";
/** The frame's height until the map says its own. */
const INITIAL_HEIGHT = 420;

export interface WorkMapScope {
  /** The project whose goals are drawn, or the goal's project. */
  projectId: string;
  /** The project's own space (the frame's lens start); null: none. */
  workspaceId: string | null;
  /** One goal: its sessions are drawn instead of the project's goals. */
  goalId?: string;
  /** The project's or the goal's name (the frame's title). */
  name: string;
}

/** The identity the frame starts with: the project anchor, and the goal as a filter. */
export function workMapIdentity(
  scope: Pick<WorkMapScope, "projectId" | "goalId">
) {
  return {
    anchor: { kind: "project" as const, id: scope.projectId },
    filters: scope.goalId ? { [WORK_MAP_GOAL_FILTER]: scope.goalId } : {},
  };
}

function WorkMapAbsent({ plan }: { plan: boolean }) {
  const t = useT(WORK_MAP_CATALOGS);
  return (
    <section
      aria-label={t("plan.title")}
      className="flex flex-col items-start gap-1 rounded-lg bg-content2 px-4 py-4"
      data-testid="work-map-absent"
    >
      {plan && (
        <p className="text-small font-medium text-foreground">
          {t("plan.title")}
        </p>
      )}
      <p className="max-w-prose text-small text-foreground/70">
        {plan ? t("goals.plan.body") : t("unavailable")}
      </p>
    </section>
  );
}

/** The map, as `placement` says to draw it. Pure of reads: its tests drive it. */
export function WorkMapView({
  scope,
  placement,
  onRetry,
  fallback,
}: {
  scope: WorkMapScope;
  placement: BundleCellPlacement;
  onRetry: () => void;
  /** What the page drew before the map existed; drawn when the cell is not. */
  fallback?: ReactNode;
}) {
  const t = useT(WORK_MAP_CATALOGS);
  const { projectId, goalId } = scope;
  // One identity per project and goal: a new one would rebuild the frame.
  const identity = useMemo(
    () => workMapIdentity({ projectId, goalId }),
    [projectId, goalId]
  );
  switch (placement.state) {
    case "loading":
      return <RendererSkeleton subject="cell" />;
    case "failed":
      return (
        <FailedWithDoor
          subject="cell"
          failure={placement.failure}
          retry={onRetry}
          content={fallback}
        />
      );
    case "absent":
      return <>{fallback ?? <WorkMapAbsent plan />}</>;
    case "cell":
      return (
        <div data-testid="work-map-frame">
          <CellByKey
            // Another project or goal is another frame: its lens rides its start.
            key={`${projectId}:${goalId ?? ""}`}
            cellKey={placement.cellKey}
            identity={identity}
            workspaceId={scope.workspaceId}
            title={t(goalId ? "sessions.frame" : "goals.frame", {
              name: scope.name,
            })}
            initialHeight={INITIAL_HEIGHT}
            fallback={fallback ?? <WorkMapAbsent plan={false} />}
            subject="cell"
          />
        </div>
      );
  }
}

/** The map, read from the pod's renderer status. */
export function WorkMap({
  scope,
  fallback,
}: {
  scope: WorkMapScope;
  fallback?: ReactNode;
}) {
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  return (
    <WorkMapView
      scope={scope}
      placement={bundleCellPlacement(status, WORK_MAP_CELL)}
      onRetry={() => void status.refetch()}
      fallback={fallback}
    />
  );
}
