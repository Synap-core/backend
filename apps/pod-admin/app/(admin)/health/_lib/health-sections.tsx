"use client";

/**
 * Pod health's Work and Reactions: the `health-section` cell of the pod's
 * renderer bundle (frame op `pod.health`), run in a module frame and placed
 * by this page with no anchor (`workspaceId` null), like Storage's forecast.
 * Pod admin never draws the sections itself (decision c91d26dc): each row's
 * mark, reason, 14-day strip and metrics are the cell's.
 *
 * What the region says when the cell cannot run (`sectionsRegion`), never
 * "all good": the renderer read failed (the failure with Retry); this pod
 * has no bundle (why, with a door to its renderers); its bundle does not
 * draw health yet (it updates on its own).
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { RendererSkeleton } from "../../../_lib/object/content/module-frame";
import {
  CellByKey,
  FailedWithDoor,
} from "../../../_lib/object/content/rendered-object";
import { displayTabHref } from "../../display/_lib/display-tabs";
import { HEALTH_CATALOGS } from "./copy";
import type { SectionsRegion } from "./health-page-model";

/** The cell runs pod-wide: no filters (a person's own placement may pass `section`). */
const NO_FILTERS = { filters: {} };

function SectionsAbsent({
  message,
  rendererDoor,
}: {
  message: "sections.noBundle" | "sections.noCell";
  rendererDoor: boolean;
}) {
  const t = useT(HEALTH_CATALOGS);
  return (
    <div
      className="flex flex-col items-start gap-1 rounded-lg bg-content2 px-4 py-4"
      data-testid="health-sections-absent"
    >
      <p className="max-w-prose text-small text-foreground/70">{t(message)}</p>
      {rendererDoor && (
        <Link
          href={displayTabHref("renderers")}
          className="text-small text-primary underline-offset-2 hover:underline"
        >
          {t("sections.renderers")}
        </Link>
      )}
    </div>
  );
}

export function HealthSections({
  region,
  onRetry,
}: {
  region: SectionsRegion;
  onRetry: () => void;
}) {
  const t = useT(HEALTH_CATALOGS);
  let body: ReactNode;
  switch (region.kind) {
    case "loading":
      body = <RendererSkeleton subject="cell" />;
      break;
    case "failed":
      body = (
        <FailedWithDoor
          subject="cell"
          failure={region.failure}
          retry={onRetry}
        />
      );
      break;
    case "absent":
      body = (
        <SectionsAbsent
          message={region.message}
          rendererDoor={region.rendererDoor}
        />
      );
      break;
    case "cell":
      body = (
        <CellByKey
          cellKey={region.cellKey}
          identity={NO_FILTERS}
          workspaceId={null}
          title={t("sections.frame")}
          // The cell draws its own rows: no ring around them (no box in a box).
          bare
          // A bundle that lost the cell between the status read and the run.
          fallback={
            <SectionsAbsent message="sections.noCell" rendererDoor={false} />
          }
          subject="cell"
        />
      );
      break;
  }
  return (
    <section
      aria-label={t("sections.label")}
      data-testid="health-sections"
      data-region={region.kind}
    >
      {body}
    </section>
  );
}
