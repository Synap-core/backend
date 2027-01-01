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
import { bundleCellAbsenceKind } from "../../../_lib/bundle-cell/absence";
import { NeedsPlan } from "../../../_lib/bundle-cell/needs-plan";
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
import { StatusPill, type StatusKind } from "../../components/status-pill";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";
import {
  diskActions,
  type PodHealthView,
} from "../../health/_lib/health-model";
import { ActionCardView } from "../../health/_lib/health-view";
import type { HostActionHandlers } from "../../health/_lib/use-host-actions";
import { STORAGE_CATALOGS } from "./copy";

/**
 * The page's state line, like Backups': ONE healthy label per level through
 * the vocabulary (`ok` = Healthy, `needs_attention`), and one sentence from
 * the worst disk the pod-health tick marks.
 */
export interface StorageState {
  kind: StatusKind;
  /** A `resolveStatusLabel` status; null = no label (not measured). */
  status: "ok" | "needs_attention" | null;
  sentence:
    | { key: "state.unknown" | "state.low" | "state.calm" }
    | { key: "state.full" | "state.room"; days: number };
}

export function storageState(view: PodHealthView | null): StorageState {
  const disks = (view?.readings ?? []).filter(
    (r) => r.kind === "disk" && r.mark !== "unavailable"
  );
  if (!view || view.hostState !== "fresh" || disks.length === 0)
    return {
      kind: "unknown",
      status: null,
      sentence: { key: "state.unknown" },
    };
  const daysOf = (r: (typeof disks)[number]) =>
    typeof r.detail.daysLeft === "number" ? r.detail.daysLeft : null;
  const worst =
    disks.find((r) => r.mark === "critical") ??
    disks.find((r) => r.mark === "warning");
  if (worst) {
    const days = daysOf(worst);
    return {
      kind: worst.mark === "critical" ? "down" : "stale",
      status: "needs_attention",
      sentence:
        days === null ? { key: "state.low" } : { key: "state.full", days },
    };
  }
  const days = disks
    .map(daysOf)
    .filter((d): d is number => d !== null)
    .sort((a, b) => a - b)[0];
  return {
    kind: "healthy",
    status: "ok",
    sentence:
      days === undefined ? { key: "state.calm" } : { key: "state.room", days },
  };
}

export function StorageStateLine({ state }: { state: StorageState }) {
  const t = useT(STORAGE_CATALOGS);
  const s = state.sentence;
  return (
    <section
      aria-live="polite"
      className="flex flex-wrap items-center gap-3"
      data-testid="storage-state"
    >
      {state.status && (
        <StatusPill
          kind={state.kind}
          label={resolveStatusLabel(state.status)}
        />
      )}
      <p className="min-w-0 flex-1 type-body font-medium text-foreground">
        {"days" in s ? t(s.key, { days: s.days }) : t(s.key)}
      </p>
    </section>
  );
}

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

function ForecastAbsent({ why }: { why: "plan" | "older" | "unavailable" }) {
  const t = useT(STORAGE_CATALOGS);
  if (why === "plan") {
    return (
      <section
        className="flex flex-col items-start gap-1 rounded-lg bg-content2 px-4 py-4"
        data-testid="forecast-absent"
      >
        <NeedsPlan body={t("forecast.plan.body")} />
        <HealthDoor />
      </section>
    );
  }
  const older = why === "older";
  return (
    <section
      aria-label={older ? t("forecast.old.title") : undefined}
      className="flex flex-col items-start gap-1 rounded-lg bg-content2 px-4 py-4"
      data-testid="forecast-absent"
    >
      {older && (
        <p className="text-small font-medium text-foreground">
          {t("forecast.old.title")}
        </p>
      )}
      <p className="max-w-prose text-small text-foreground/70">
        {older ? t("forecast.old.body") : t("forecast.unavailable")}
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
      body = <ForecastAbsent why={bundleCellAbsenceKind(placement.reason)} />;
      break;
    case "cell":
      body = (
        <CellByKey
          cellKey={placement.cellKey}
          identity={NO_FILTERS}
          workspaceId={null}
          title={t("forecast.frame")}
          // The section is the one box: the frame wears no ring around the
          // cell's own cards (UI review: no box in a box).
          bare
          fallback={<ForecastAbsent why="unavailable" />}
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
