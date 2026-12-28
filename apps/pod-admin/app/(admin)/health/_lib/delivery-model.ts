/**
 * `podHealth.delivery` in words: the one sentence and each lane's line. No
 * React; the state itself is the pod's (`services/pod-health/delivery.ts`).
 */

import type { AppRouter } from "@synap-core/api-types";
import type { Locale } from "@synap-core/types/i18n";
import { formatElapsed, formatRelative } from "@synap-core/types/value-format";
import type { inferRouterOutputs } from "@trpc/server";
import type { useT } from "../../../../lib/i18n/locale-provider";
import type { StatusKind } from "../../components/status-pill";
import type { HEALTH_CATALOGS } from "./copy";

export type Delivery = inferRouterOutputs<AppRouter>["podHealth"]["delivery"];
type Lane = Delivery["lanes"][number];
type T = ReturnType<typeof useT<typeof HEALTH_CATALOGS.en>>;

const since = (seconds: number, locale: Locale, now: number) =>
  formatElapsed(now - seconds * 1000, now, { locale });

/** The mark beside the sentence; on time draws none. */
export function deliveryMark(
  t: T,
  state: Delivery["state"]
): { kind: StatusKind; label: string } | null {
  switch (state) {
    case "on_time":
      return null;
    case "late":
      return { kind: "stale", label: t("delivery.mark.late") };
    case "stuck":
      return { kind: "down", label: t("delivery.mark.stuck") };
    case "unknown":
      return { kind: "unknown", label: t("delivery.mark.unknown") };
  }
}

/** How many were given up on, across the lanes that were read. */
export function gaveUpCount(delivery: Delivery): number {
  return delivery.lanes.reduce((sum, l) => sum + (l.read ? l.parked : 0), 0);
}

/**
 * The one sentence, and a second line. Something given up on recently leads;
 * older ones follow whatever the sentence says, so "on time" never hides them.
 */
export function deliverySentence(
  t: T,
  delivery: Delivery,
  locale: Locale,
  now: number
): { sentence: string; more: string | null } {
  const parked = gaveUpCount(delivery);
  const older =
    parked > 0 && !delivery.gaveUpRecently
      ? t("delivery.older", { n: parked })
      : null;
  if (delivery.state === "on_time")
    return { sentence: t("delivery.onTime"), more: older };
  if (delivery.state === "unknown")
    return { sentence: t("delivery.unknown"), more: older };

  const lanes = delivery.lanes.flatMap((l) => (l.read ? [l] : []));
  const n = lanes.reduce((sum, l) => sum + l.waiting + l.retrying, 0);
  const oldest = Math.max(
    0,
    ...lanes.flatMap((l) => [
      l.oldestWaitingSeconds ?? 0,
      l.oldestRetryingSeconds ?? 0,
    ])
  );
  const capped = lanes.some(
    (l) => l.waiting >= delivery.countCap || l.retrying >= delivery.countCap
  );
  const age = since(oldest, locale, now);
  const waiting =
    n === 0
      ? null
      : capped
        ? t("delivery.waiting.over", { n: delivery.countCap, age })
        : t("delivery.waiting", { n, age });
  if (parked > 0 && delivery.gaveUpRecently)
    return { sentence: t("delivery.gaveUp", { n: parked }), more: waiting };
  return { sentence: waiting ?? t("delivery.unknown"), more: older };
}

/** One lane's lines, one level down; a lane that was not read says so. */
export function laneLines(
  t: T,
  lane: Lane,
  locale: Locale,
  now: number
): string[] {
  if (!lane.read) return [t("delivery.lane.unread")];
  const lines: string[] = [];
  if (lane.waiting > 0)
    lines.push(
      t("delivery.lane.waiting", {
        n: lane.waiting,
        age: since(lane.oldestWaitingSeconds ?? 0, locale, now),
      })
    );
  if (lane.retrying > 0)
    lines.push(t("delivery.lane.retrying", { n: lane.retrying }));
  if (lane.parked > 0 && lane.newestParked) {
    const when = formatRelative(lane.newestParked.at, now, { locale });
    // An event's type has only an English label; a sender's own word for an
    // incoming message is content, shown in any language.
    const type =
      lane.lane === "events" && locale !== "en" ? null : lane.newestParked.type;
    lines.push(
      type
        ? t("delivery.lane.gaveUpType", { n: lane.parked, when, type })
        : t("delivery.lane.gaveUp", { n: lane.parked, when })
    );
  }
  return lines.length > 0 ? lines : [t("delivery.lane.clear")];
}
