/**
 * The scheduled queues read's rows → readings. Pure (no database): the
 * period comes from the schedule's cron (the gap between its next two runs,
 * `nextCronRunAt`, the clock pg-boss and the automations read).
 */
import { nextCronRunAt } from "@synap/shared-utils";
import type { ScheduledQueueReading } from "./evaluate.js";
import { num } from "./timescale-rows.js";

/** A cron's period at `now`: the gap between its next two runs; null = not told. */
export function cronPeriodMs(
  cron: string,
  timezone: string | null,
  now: Date
): number | null {
  const first = nextCronRunAt(cron, now, timezone);
  if (!first) return null;
  const second = nextCronRunAt(cron, first, timezone);
  if (!second) return null;
  const gap = second.getTime() - first.getTime();
  return gap > 0 ? gap : null;
}

const iso = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString();

export function scheduledQueuesFromRows(
  rows: Array<Record<string, unknown>>,
  now: Date
): ScheduledQueueReading[] {
  return rows.flatMap((r): ScheduledQueueReading[] => {
    if (typeof r.queue !== "string" || typeof r.cron !== "string") return [];
    return [
      {
        queue: r.queue,
        periodMs: cronPeriodMs(
          r.cron,
          typeof r.timezone === "string" ? r.timezone : null,
          now
        ),
        lastSuccessAt: iso(num(r.last_success_ms)),
        lastFailureAt: iso(num(r.last_failure_ms)),
        consecutiveFailures: num(r.consecutive_failures) ?? 0,
        lastError: typeof r.last_error === "string" ? r.last_error : null,
      },
    ];
  });
}
