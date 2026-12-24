/**
 * What the pod FORECASTS: each measured trend the health tick fits, today its
 * disks (design 427051bd §6, ui-design 2b7e9075; frame contract 14).
 *
 * Pure, over ONE evaluation (`readPodHealth`): the disk reading the tick marks
 * (its level, its `daysLeft` from `diskForecast`) and the history the fit
 * read (`state.diskHistory`). Nothing here fits a second trend or judges a
 * second level, so the Storage page's forecast cell, the bell notice and the
 * owner's disk card (pod-care, backend #1644) always say the same days.
 *
 * The value is df's USED bytes (what the history holds and the growth is
 * fitted on); the limit is used + free, so "full" is the moment the free
 * space the fit divides runs out. A disk the host did not report this time is
 * `unavailable` with `gap: "unread"`, never 0 and never "fine".
 */

import type {
  PodForecast,
  PodForecastsAnswer,
} from "@synap-core/types/cell-bridge";
import { diskSteps, type Evaluation, type ReadingMark } from "./evaluate.js";
import { DISK_FORECAST_MIN_SPAN_MS } from "./thresholds.js";

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function levelOf(mark: ReadingMark): PodForecast["level"] {
  return mark === "ok" || mark === "warning" || mark === "critical"
    ? mark
    : "unavailable";
}

/** The forecasts of one evaluation: one per disk the tick reads, in its order. */
export function podForecasts(evaluation: Evaluation): PodForecastsAnswer {
  const forecasts: PodForecast[] = evaluation.readings
    .filter((r) => r.kind === "disk" && r.label)
    .map((r) => {
      const label = r.label as string;
      const d = r.detail;
      const history = evaluation.state.diskHistory[label] ?? [];
      const value = num(d.usedBytes);
      const free = num(d.availBytes);
      const daysLeft = num(d.daysLeft);
      const historyDays = num(d.historyDays);
      const unread = r.value === null || value === null;
      return {
        subject: r.key,
        kind: "disk" as const,
        label,
        unit: "bytes" as const,
        level: levelOf(r.mark),
        since: r.since,
        value: unread ? null : value,
        limit: unread || free === null ? null : (value as number) + free,
        free: unread ? null : free,
        percent: num(r.value),
        growthPerDay: num(d.growthBytesPerDay),
        daysLeft,
        historyDays,
        gap: unread
          ? "unread"
          : daysLeft !== null
            ? null
            : historyDays === null
              ? "history"
              : "not-growing",
        history: history.map((p) => ({ at: p.at, value: p.usedBytes })),
        // The steps the growth left out (the same reading of the same
        // history as the tick's fit, never a second one).
        events: diskSteps(history).steps.map((x) => ({
          at: x.at,
          change: x.bytes,
        })),
      };
    });
  return {
    sampledAt: evaluation.hostSampledAt,
    hostState: evaluation.hostState,
    minHistoryDays: DISK_FORECAST_MIN_SPAN_MS / 86_400_000,
    forecasts,
  };
}
