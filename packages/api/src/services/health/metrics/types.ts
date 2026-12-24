/**
 * POD HEALTH — the metric registry's contract (plan 8e355eba §2.1, wave W1).
 *
 * ONE number, ONE source: every health KPI is a named metric function
 * registered here. The health tick (`../tick.ts`) evaluates the due metrics
 * and stores each reading in `health_snapshots`; `diagnose` types `work` and
 * `reactions` read the stored readings (with a trend), and later the frame
 * read op and `measure.check` read the same rows. No surface computes a KPI
 * on its own (finding aa8cde47: screens that count apart disagree).
 *
 * Founder decisions this shape keeps:
 *   - a mark per section, NO single score (565e991e);
 *   - KPIs are rates and trends;
 *   - pod health is a product feature on every pod; code health (5xx, CI)
 *     is not here (12860f93);
 *   - owner and admins read it in v1 (plan Q4).
 *
 * The marks are diagnose's own (`HealthStatus`: ok / attention / degraded),
 * plus `neutral` for a number that is shown and not judged (the pod-health
 * evaluator's `ReadingMark` word for the same thing).
 */

import type { HealthStatus } from "../../diagnose/types.js";

/**
 * The health sections. W1 ships `work` and `reactions`; W4 adds `data`,
 * `config` and `external`. A new section is a new member here, a folder
 * under `./`, and a diagnose class of the same name.
 */
export const HEALTH_SECTIONS = ["work", "reactions"] as const;
export type HealthSectionKey = (typeof HEALTH_SECTIONS)[number];

/** A metric's mark: a judged mark, or `neutral` (shown, never judged). */
export type MetricMark = HealthStatus | "neutral";

/**
 * How often the tick reads a metric. `live`: every tick (cheap, indexed
 * reads). `daily`: once its newest snapshot is older than a day (a costly
 * read, or a number that moves slowly).
 */
export type MetricCadence = "live" | "daily";

/** What the value counts. A `rate` is a share in [0, 1]. */
export type MetricUnit = "rate" | "count" | "hours";

/** One object a reading points at (the drill-down; at most 10). */
export interface MetricSampleRef {
  kind:
    | "session"
    | "playbook"
    | "automation"
    | "reaction"
    | "proposal"
    | "entity"
    | "track";
  id: string;
  /** The object's name, in the person's words (never a bare id). */
  label: string;
  /** Why this object is in the sample ("in stage Review for 6 days"). */
  note?: string;
}

/** What a metric function returns. */
export interface MetricValue {
  /** `null` = could not be measured (no population, or no source yet), never 0. */
  value: number | null;
  /** For a rate: the counts it is made of (`value = numerator / denominator`). */
  numerator?: number;
  denominator?: number;
  /**
   * False when a read was capped and the value is a floor ("100+"). Default
   * true. A capped count is always said, never shown as exact.
   */
  exact?: boolean;
  mark: MetricMark;
  /** ONE sentence in the person's words: what the number is and why the mark. */
  reason: string;
  /** Small named numbers a reader may show beside the value (JSON, flat). */
  breakdown?: Record<string, number>;
  /** The objects behind the number, worst first, at most 10. */
  sample?: MetricSampleRef[];
}

/** What every metric function is called with. */
export interface MetricContext {
  /** The evaluation time: every window is `[now - windowDays, now)`. */
  now: Date;
}

/** A registered KPI. */
export interface MetricDefinition {
  /** `<section>.<name>`, stable forever (it keys the snapshots): `work.stuck`. */
  key: `${HealthSectionKey}.${string}`;
  section: HealthSectionKey;
  /** A short name in the person's words: "Sessions closed properly". */
  label: string;
  unit: MetricUnit;
  cadence: MetricCadence;
  /** The period the value covers, in days (0 = a reading of now). */
  windowDays: number;
  /**
   * The grant subject a scoped key would need to read this metric
   * (`session`, `proposal`, `automation`, `event`...). W1 metrics are
   * pod-wide, so a key the grant fences is told the section is withheld.
   */
  subject: string;
  /**
   * Optional bounded BACKGROUND write the tick runs before `read` when the
   * metric is due (e.g. stamping how recently closed sessions closed). Never
   * called on a read path (diagnose, frames).
   */
  prepare?(ctx: MetricContext): Promise<void>;
  /** The read: pure SQL over the pod (pod-wide), bounded by its window. */
  read(ctx: MetricContext): Promise<MetricValue>;
}

/** A metric's reading as stored and served (`health_snapshots` row). */
export interface MetricReading extends MetricValue {
  key: string;
  section: HealthSectionKey;
  label: string;
  unit: MetricUnit;
  windowDays: number;
  /** When it was measured, ISO. */
  at: string;
  /**
   * Set when `read` threw: `value` is null and the mark is `attention`
   * ("could not be read"). A failed read is never an empty result.
   */
  error?: string;
}

/** One point of a metric's trend: the last reading of a UTC day. */
export interface MetricTrendPoint {
  /** `YYYY-MM-DD` (UTC). */
  day: string;
  value: number | null;
  mark: MetricMark;
}

/** A section as served by diagnose (`type: "work"` / `"reactions"`). */
export interface HealthSectionReport {
  section: HealthSectionKey;
  /** The worst judged mark of its metrics (neutral never counts). */
  status: HealthStatus;
  /** One sentence: why the section has this mark. */
  reason: string;
  /** The newest reading's time; null when nothing was ever measured. */
  checkedAt: string | null;
  /**
   * `stored`: every metric came from `health_snapshots`. `live`: at least
   * one had no stored reading yet (a fresh pod) and was read now.
   */
  source: "stored" | "live";
  /** How many metrics have a value (non-null). 0 = nothing measured: never ok. */
  measured: number;
  /**
   * The section's mark on each of the last `TREND_DAYS` UTC days, oldest
   * first, by the same rule as `status` (`sectionTrend`); null on a day with
   * no reading.
   */
  trend: Array<{ day: string; mark: HealthStatus | null }>;
  metrics: Array<MetricReading & { trend: MetricTrendPoint[] }>;
}
