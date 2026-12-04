/**
 * POD HEALTH — the ONE metric registry (plan 8e355eba §2.1, wave W1).
 *
 * Every KPI is registered here through its section's list; nothing else
 * computes a health number. `readMetric` is the one place a metric's read
 * is called, so a failed read is caught once and becomes a reading that
 * SAYS it failed (value null, mark attention), never a 0 or an "ok".
 */

import type { HealthStatus } from "../../diagnose/types.js";
import { REACTION_METRICS } from "./reactions/index.js";
import type {
  HealthSectionKey,
  MetricContext,
  MetricDefinition,
  MetricMark,
  MetricReading,
} from "./types.js";
import { WORK_METRICS } from "./work/index.js";

/** Every registered metric, section by section. */
export const HEALTH_METRICS: readonly MetricDefinition[] = [
  ...WORK_METRICS,
  ...REACTION_METRICS,
];

/** The metrics of one section, in their registered order. */
export function metricsOf(section: HealthSectionKey): MetricDefinition[] {
  return HEALTH_METRICS.filter((m) => m.section === section);
}

/** A registered metric by key; undefined when none has it. */
export function metricByKey(key: string): MetricDefinition | undefined {
  return HEALTH_METRICS.find((m) => m.key === key);
}

/**
 * `work` settled within `timeoutMs`, or a rejection "timed out after N s".
 * The work itself is not cancelled (a query cannot be, from here): the
 * caller stops waiting for it, so one hung read never holds a tick or a
 * diagnose call.
 */
export async function withTimeout<T>(
  work: Promise<T>,
  timeoutMs: number | undefined
): Promise<T> {
  if (timeoutMs === undefined) return work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`timed out after ${timeoutMs / 1000} s`)),
      timeoutMs
    );
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read one metric. A read that throws, or does not answer within
 * `opts.timeoutMs`, becomes a reading that says so (`error`, value null,
 * mark attention): one failed metric never hides the others and never reads
 * as healthy.
 */
export async function readMetric(
  def: MetricDefinition,
  ctx: MetricContext,
  opts: { timeoutMs?: number } = {}
): Promise<MetricReading> {
  const base = {
    key: def.key,
    section: def.section,
    label: def.label,
    unit: def.unit,
    windowDays: def.windowDays,
    at: ctx.now.toISOString(),
  };
  try {
    const v = await withTimeout(def.read(ctx), opts.timeoutMs);
    return { ...base, ...v };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ...base,
      value: null,
      mark: "attention",
      reason: `${def.label} could not be read.`,
      error: message.slice(0, 300),
    };
  }
}

const RANK: Record<HealthStatus, number> = {
  ok: 0,
  attention: 1,
  degraded: 2,
};

const isJudged = (m: MetricMark): m is HealthStatus => m !== "neutral";

/**
 * PURE: a section's mark is the worst JUDGED mark of its readings (neutral
 * never counts); its reason names the readings that set it. No reading at
 * all is `attention` ("nothing measured yet"), never ok.
 */
export function sectionMark(readings: readonly MetricReading[]): {
  status: HealthStatus;
  reason: string;
} {
  if (readings.length === 0) {
    return { status: "attention", reason: "Nothing is measured here yet." };
  }
  let status: HealthStatus = "ok";
  for (const r of readings) {
    if (isJudged(r.mark) && RANK[r.mark] > RANK[status]) status = r.mark;
  }
  if (status === "ok") {
    return { status, reason: "Every measured number is within its range." };
  }
  const worst = readings.filter((r) => r.mark === status);
  return { status, reason: worst.map((r) => r.reason).join(" ") };
}
