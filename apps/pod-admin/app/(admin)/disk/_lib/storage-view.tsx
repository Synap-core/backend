"use client";

/**
 * Pod › Storage (ui-design 2b7e9075, variant A as the founder chose it on
 * 7 Dec 2026: "the card for forecasts that we could reuse ... something we
 * can click on"). Two sections, the next move first:
 *
 *   1. Where it is heading: the `forecast` cell of the pod's renderer bundle
 *      (frame contract 14, `pod.forecasts`), run in a module frame. Pod
 *      admin never draws the forecast itself (decision c91d26dc): no bundle,
 *      or a bundle without the cell, says the forecast comes with a Synap
 *      plan, in its place, never a blank; a failed renderer read is the
 *      failure with Retry.
 *   2. Make room: the host actions that free disk room, each with what it
 *      frees, through the one host-action door (`diskActions`,
 *      `ActionCardView`). Nothing to free is said (REASSURE); a failed read is
 *      the failure with Retry, never "nothing to free".
 *
 * The owner's disk card (pod-care, backend #1644) is not drawn here: it lives
 * in Needs you; the forecast it quotes is the same `pod.forecasts` fit.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { navHref } from "../../../../lib/console-nav";
import type { BundleCellPlacement } from "../../../_lib/bundle-cell/placement";
import { RendererSkeleton } from "../../../_lib/object/content/module-frame";
import {
  CellByKey,
  FailedWithDoor,
} from "../../../_lib/object/content/rendered-object";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import {
  diskActions,
  type PodHealthView,
} from "../../health/_lib/health-model";
import { ActionCardView } from "../../health/_lib/health-view";
import type { HostActionHandlers } from "../../health/_lib/use-host-actions";
import { STORAGE_CATALOGS } from "./copy";

/** The cell's key in Synap's renderer bundle (`synap-renderers.yaml`). */
export const FORECAST_CELL = "forecast";

/** The host-action read, as the Make room section needs it. */
export type RoomState =
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  | { kind: "unreadable"; onRetry: () => void }
  | { kind: "ready"; view: PodHealthView };

const NO_FILTERS = { filters: {} };

function HealthDoor() {
  const t = useT(STORAGE_CATALOGS);
  return (
    <Link
      href={navHref("health")}
      className="text-small text-primary underline-offset-2 hover:underline"
    >
      {t("door.health")}
    </Link>
  );
}

function ForecastAbsent({ plan }: { plan: boolean }) {
  const t = useT(STORAGE_CATALOGS);
  return (
    <section
      aria-label={t("forecast.plan.title")}
      className="flex flex-col items-start gap-1 rounded-lg bg-content2 px-4 py-4"
      data-testid="forecast-absent"
    >
      {plan && (
        <p className="text-small font-medium text-foreground">
          {t("forecast.plan.title")}
        </p>
      )}
      <p className="max-w-prose text-small text-foreground/70">
        {plan ? t("forecast.plan.body") : t("forecast.unavailable")}
      </p>
      <HealthDoor />
    </section>
  );
}

export function ForecastSection({
  placement,
  onRetry,
}: {
  placement: BundleCellPlacement;
  onRetry: () => void;
}) {
  const t = useT(STORAGE_CATALOGS);
  let body: ReactNode;
  switch (placement.state) {
    case "loading":
      body = <RendererSkeleton subject="cell" />;
      break;
    case "failed":
      body = (
        <FailedWithDoor
          subject="cell"
          failure={placement.failure}
          retry={onRetry}
          door={<HealthDoor />}
        />
      );
      break;
    case "absent":
      body = <ForecastAbsent plan />;
      break;
    case "cell":
      body = (
        <CellByKey
          cellKey={placement.cellKey}
          identity={NO_FILTERS}
          workspaceId={null}
          title={t("forecast.frame")}
          fallback={<ForecastAbsent plan={false} />}
          subject="cell"
        />
      );
      break;
  }
  return (
    <SectionCard title={t("forecast.title")} variant="flat">
      {body}
    </SectionCard>
  );
}

export function RoomSection({
  state,
  handlers,
  now = Date.now(),
}: {
  state: RoomState;
  handlers: HostActionHandlers;
  now?: number;
}) {
  const t = useT(STORAGE_CATALOGS);
  let body: ReactNode;
  if (state.kind === "loading") {
    body = <ResourceRowSkeleton count={2} />;
  } else if (state.kind !== "ready") {
    // A failed read is the failure with Retry, never "nothing to free".
    body = (
      <ResourceRowError
        message={
          state.kind === "failed"
            ? t("room.read.failed")
            : t("room.read.unreadable")
        }
        onRetry={state.onRetry}
      />
    );
  } else {
    const cards = diskActions(state.view);
    body =
      cards.length === 0 ? (
        <p className="text-small text-foreground/70" data-testid="room-none">
          {t("room.none")}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {cards.map((card) => (
            <ActionCardView
              key={card.action}
              card={card}
              view={state.view}
              handlers={handlers}
              now={now}
            />
          ))}
        </div>
      );
  }
  return (
    <SectionCard
      title={t("room.title")}
      hint={t("room.hint")}
      actions={<HealthDoor />}
    >
      {body}
    </SectionCard>
  );
}
