"use client";

/**
 * Pod health's "Is the pod keeping up?": whether what happened is being
 * handled on time (`podHealth.delivery`). One sentence first; behind "Show
 * details", one line per kind of work. A failed read is an error with Try
 * again, never "on time", even when an older answer is still held.
 */

import { Button } from "@heroui/react";
import { useEffect, useState, type ReactNode } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StatusPill } from "../../components/status-pill";
import { HEALTH_CATALOGS } from "./copy";
import {
  deliveryMark,
  deliverySentence,
  laneLines,
  type Delivery,
} from "./delivery-model";

export type DeliveryViewState =
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  | { kind: "ready"; delivery: Delivery };

export function DeliveryView({
  state,
  now = Date.now(),
}: {
  state: DeliveryViewState;
  now?: number;
}) {
  const t = useT(HEALTH_CATALOGS);
  let body: ReactNode;
  if (state.kind === "loading") {
    body = (
      <div aria-busy="true">
        <ResourceRowSkeleton count={1} />
      </div>
    );
  } else if (state.kind === "failed") {
    body = (
      <ResourceRowError
        message={t("delivery.failed")}
        onRetry={state.onRetry}
      />
    );
  } else {
    body = <DeliveryReady delivery={state.delivery} now={now} />;
  }
  return (
    <SectionCard title={t("delivery.title")}>
      <div data-testid="health-delivery">{body}</div>
    </SectionCard>
  );
}

function DeliveryReady({ delivery, now }: { delivery: Delivery; now: number }) {
  const t = useT(HEALTH_CATALOGS);
  const locale = useConsoleLocale();
  const [open, setOpen] = useState(false);
  const mark = deliveryMark(t, delivery.state);
  const { sentence, more } = deliverySentence(t, delivery, locale, now);
  return (
    <div className="flex flex-col gap-3">
      <div aria-live="polite" className="flex flex-wrap items-center gap-3">
        {mark && <StatusPill kind={mark.kind} label={mark.label} />}
        <p className="text-[15px] font-medium text-foreground">{sentence}</p>
        {more && <p className="text-[13px] text-foreground/65">{more}</p>}
      </div>
      <div>
        <Button
          size="sm"
          radius="md"
          variant="light"
          aria-expanded={open}
          onPress={() => setOpen((v) => !v)}
        >
          {open ? t("delivery.details.hide") : t("delivery.details.show")}
        </Button>
      </div>
      {open && <DeliveryLanes delivery={delivery} now={now} />}
    </div>
  );
}

/** Behind the disclosure: each kind of work and where it stands. */
export function DeliveryLanes({
  delivery,
  now,
}: {
  delivery: Delivery;
  now: number;
}) {
  const t = useT(HEALTH_CATALOGS);
  const locale = useConsoleLocale();
  return (
    <dl className="flex flex-col divide-y divide-foreground/[0.05]">
      {delivery.lanes.map((lane) => (
        <div key={lane.lane} className="flex flex-col gap-0.5 py-2">
          <dt className="text-[13px] font-medium text-foreground">
            {t(`delivery.lane.${lane.lane}`)}
          </dt>
          <dd className="text-[12px] text-foreground/65">
            {laneLines(t, lane, locale, now).map((line) => (
              <p key={line}>{line}</p>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function DeliveryCard() {
  const read = trpc.podHealth.delivery.useQuery(undefined, {
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: false,
  });
  useEffect(() => {
    if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [read.error]);
  return (
    <DeliveryView
      state={
        read.isError
          ? { kind: "failed", onRetry: () => void read.refetch() }
          : !read.data
            ? { kind: "loading" }
            : { kind: "ready", delivery: read.data }
      }
    />
  );
}
