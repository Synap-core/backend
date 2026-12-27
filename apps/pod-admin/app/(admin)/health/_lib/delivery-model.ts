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

/**
 * The one sentence. Given up on comes first; what waits or will be tried
 * again is counted together, and follows as a second line when both exist.
 */
export function deliverySentence(
  t: T,
  delivery: Delivery,
  locale: Locale,
  now: number
): { sentence: string; more: string | null } {
  if (delivery.state === "on_time")
    return { sentence: t("delivery.onTime"), more: null };
  if (delivery.state === "unknown")
    return { sentence: t("delivery.unknown"), more: null };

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
  const parked = lanes.reduce((sum, l) => sum + l.parked, 0);
  if (parked > 0)
    return { sentence: t("delivery.gaveUp", { n: parked }), more: waiting };
  return { sentence: waiting ?? t("delivery.unknown"), more: null };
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
    lines.push(
      lane.newestParked.type
        ? t("delivery.lane.gaveUpType", {
            n: lane.parked,
            when,
            type: lane.newestParked.type,
          })
        : t("delivery.lane.gaveUp", { n: lane.parked, when })
    );
  }
  return lines.length > 0 ? lines : [t("delivery.lane.clear")];
}
