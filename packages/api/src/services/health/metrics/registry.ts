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
  MetricTrendPoint,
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

/** The words of a section where nothing is measured. */
export const NOTHING_MEASURED_REASON = "Nothing is measured here yet.";

/**
 * PURE: the ONE rule for a section's mark, over what each reading says (its
 * value and its mark): the worst JUDGED mark (neutral never counts). No
 * reading at all, or no reading with a value, is `attention`, never ok: an
 * unmeasured metric is `neutral` (`work/stuck.ts`), so a section where
 * nothing is measured would otherwise read "All good". `sectionMark` (the
 * section now) and `sectionTrend` (the section each day) both judge by it.
 */
export function judgeSection(
  readings: ReadonlyArray<Pick<MetricReading, "value" | "mark">>
): { status: HealthStatus; measured: number } {
  let status: HealthStatus = "ok";
  let measured = 0;
  for (const r of readings) {
    if (r.value !== null) measured += 1;
    if (isJudged(r.mark) && RANK[r.mark] > RANK[status]) status = r.mark;
  }
  if (measured === 0 && status === "ok") status = "attention";
  return { status, measured };
}

/**
 * PURE: a section's mark is the worst JUDGED mark of its readings (neutral
 * never counts); its reason names the readings that set it. No reading at
 * all, or none with a value, is `attention` ("nothing measured yet"), never
 * ok (`judgeSection`).
 */
export function sectionMark(readings: readonly MetricReading[]): {
  status: HealthStatus;
  reason: string;
} {
  const { status, measured } = judgeSection(readings);
  if (status === "ok") {
    return { status, reason: "Every measured number is within its range." };
  }
  const worst = readings.filter((r) => r.mark === status);
  // Nothing measured and nothing judged worse: no reading set the mark.
  if (measured === 0 && worst.length === 0) {
    return { status, reason: NOTHING_MEASURED_REASON };
  }
  return { status, reason: worst.map((r) => r.reason).join(" ") };
}

/**
 * PURE: the section's mark on each of the last `days` UTC days ending on
 * `now`'s day, oldest first, judged by the same rule as the section now
 * (`judgeSection`) over that day's readings (each metric's trend point of
 * the day). A day with no reading of any metric is null: not measured, never
 * a mark.
 */
export function sectionTrend(
  trends: ReadonlyArray<readonly MetricTrendPoint[]>,
  now: Date,
  days: number
): Array<{ day: string; mark: HealthStatus | null }> {
  const byDay = new Map<string, MetricTrendPoint[]>();
  for (const points of trends) {
    for (const p of points) {
      const list = byDay.get(p.day) ?? [];
      list.push(p);
      byDay.set(p.day, list);
    }
  }
  const out: Array<{ day: string; mark: HealthStatus | null }> = [];
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  );
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(today - i * 86_400_000).toISOString().slice(0, 10);
    const points = byDay.get(day);
    out.push({
      day,
      mark: points && points.length > 0 ? judgeSection(points).status : null,
    });
  }
  return out;
}
