/**
 * diagnose `type: "work"` / `type: "reactions"` — a pod health SECTION
 * (plan 8e355eba §2.1, wave W1): the newest stored reading of each metric
 * the registry lists for the section (`services/health/metrics/registry.ts`,
 * the ONE registry), each with its daily trend, and the section's mark
 * (`sectionMark`: the worst judged mark, neutral never counts; founder
 * decision 565e991e: a mark per section, no single score).
 *
 * Readings come from `health_snapshots`, written by the 15-min health tick.
 * A metric with no stored reading yet (a fresh pod, a metric added since the
 * last tick), or whose newest one is STALE (older than `STORED_FRESH_MS` of
 * its cadence: the tick stopped), is read LIVE here through `readMetric`,
 * never stored by this read, and the report says `source: "live"`. Its
 * `prepare` is never called (a read path writes nothing). A live read that
 * has not answered after `LIVE_READ_TIMEOUT_MS` says so.
 *
 * Pod health is pod-wide: only the pod's owner and admins read it (plan Q4,
 * the same floor as type `usage`). A key the grant fences is refused before
 * this (`fenced-modes.ts`).
 */

import { db as defaultDb } from "@synap/database";
import { isPodAdmin } from "../../utils/workspace-role.js";
import {
  metricsOf,
  readMetric,
  sectionMark,
} from "../health/metrics/registry.js";
import type {
  HealthSectionKey,
  HealthSectionReport,
  MetricDefinition,
  MetricReading,
} from "../health/metrics/types.js";
import {
  isFresh,
  readLatestReadings,
  readTrends,
  TREND_DAYS,
} from "../health/snapshots.js";
import type { ClassReport, HealthStatus } from "./types.js";

type Database = typeof defaultDb;

/** A live read on this door gives up after this (a default, INFER). */
export const LIVE_READ_TIMEOUT_MS = 20_000;

export const HEALTH_FORBIDDEN_MESSAGE =
  "Pod health is pod-wide: only the pod's owner and admins can read it.";

/** A section's name, in the person's words. */
export const HEALTH_SECTION_NAMES: Record<HealthSectionKey, string> = {
  work: "Work",
  reactions: "Reactions and automations",
};

/**
 * A section mark in words, lower case for a sentence. The same words as pod
 * admin's status pill (`HEALTH_PILL`: All good / Worth a look / Act now);
 * there is no shared door for `HealthStatus` words yet.
 */
export const HEALTH_MARK_WORDS: Record<HealthStatus, string> = {
  ok: "all good",
  attention: "worth a look",
  degraded: "act now",
};

export interface HealthSectionDeps {
  isPodAdmin?: (userId: string) => Promise<boolean>;
  /** Default: the registry's metrics of the section. */
  metrics?: readonly MetricDefinition[];
  database?: Database;
  now?: Date;
}

/** PURE: the report's one-line summary ("Work: worth a look. <reason>"). */
export function healthSectionSummary(
  section: HealthSectionKey,
  status: HealthStatus,
  reason: string
): string {
  return `${HEALTH_SECTION_NAMES[section]}: ${HEALTH_MARK_WORDS[status]}. ${reason}`;
}

export async function diagnoseHealthSection(
  userId: string,
  section: HealthSectionKey,
  deps: HealthSectionDeps = {}
): Promise<ClassReport | { error: string }> {
  if (!(await (deps.isPodAdmin ?? isPodAdmin)(userId))) {
    return { error: HEALTH_FORBIDDEN_MESSAGE };
  }
  const now = deps.now ?? new Date();
  const database = deps.database ?? defaultDb;
  const metrics = (deps.metrics ?? metricsOf(section)).filter(
    (m) => m.section === section
  );
  const keys = metrics.map((m) => m.key);

  const [latest, trends] = await Promise.all([
    readLatestReadings(keys, now, database),
    readTrends(keys, now, TREND_DAYS, database),
  ]);
  // No stored reading, or a stale one: read it live.
  const missing = metrics.filter((m) => {
    const stored = latest.get(m.key);
    return !stored || !isFresh(m.cadence, stored, now);
  });
  const live = new Map<string, MetricReading>(
    (
      await Promise.all(
        missing.map((m) =>
          readMetric(m, { now }, { timeoutMs: LIVE_READ_TIMEOUT_MS })
        )
      )
    ).map((r) => [r.key, r])
  );

  const readings = metrics.map((m) => live.get(m.key) ?? latest.get(m.key)!);
  const { status, reason } = sectionMark(readings);
  const checkedAt = readings.reduce<string | null>(
    (newest, r) => (newest === null || r.at > newest ? r.at : newest),
    null
  );
  const report: HealthSectionReport = {
    section,
    status,
    reason,
    checkedAt,
    source: missing.length > 0 ? "live" : "stored",
    metrics: readings.map((r) => ({ ...r, trend: trends.get(r.key) ?? [] })),
  };
  return {
    mode: "class",
    type: section,
    summary: healthSectionSummary(section, status, reason),
    detail: report as unknown as Record<string, unknown>,
  };
}
