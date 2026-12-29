/**
 * The resource alert evaluator — PURE. One sample in, the next durable state
 * and the readings (each with its mark) out. The cron persists the state; the
 * Pod health page and diagnose run the same function as a dry run, so a mark
 * on the page and an alert in the bell come from ONE derivation.
 *
 * Rules (plan P3, decision 8d8c2fef):
 *   - an alert is raised after SAMPLES_TO_RAISE consecutive samples over its
 *     threshold (~5 min at the host's 2-min tick);
 *   - it clears HYSTERESIS_POINTS below the threshold it crossed (so a value
 *     hovering at the line does not flap);
 *   - a host file older than STALE_AFTER_MS, or one that cannot be read, is
 *     its own warning ("readings stopped"), and the host metrics keep their
 *     last level: an old reading is never re-counted as a new sample and never
 *     read as "all fine";
 *   - a block the host did not report is `unavailable`, never 0;
 *   - a disk also alerts on its free space (a fixed floor) and on its days
 *     left, forecast from a small growth history kept in the same durable
 *     state (finding 6af16beb: 83% full, ~2 months left, nothing said when).
 *
 * Host metrics advance only on a NEW host sample (`sampledAt` changed); the
 * pod's own numbers (Postgres connections) advance on every evaluation.
 *
 * Failures the pod already JUDGED (no threshold, no hold: the judgement is
 * the evidence) alert too, so they raise the level, the bell and a pod-care
 * card instead of ending in a log line (findings e59b8323, b5cac3b8):
 *   - the last backup (`backup`): failed or suspect is critical, stale a
 *     warning; `never` (no backup run was ever recorded: none configured) is
 *     not an alert, and an unreadable status keeps the level it had;
 *   - each TimescaleDB background job (`job:timescaledb:<id>`) that failed
 *     its last run and has not succeeded in JOB_FAILING_PERIODS of its
 *     periods (or never, after that many runs): a warning;
 *   - the TimescaleDB extension behind what the postgres image ships
 *     (`extension:timescaledb`): a warning;
 *   - the event log at 80% of 5 million rows or 3 GB (`events:size`): a
 *     warning, to decide again how long events are kept;
 *   - each scheduled pg-boss queue (`job:queue:<name>`, from the run ledger
 *     0532) on the same evidence rule as a TimescaleDB job: a warning;
 *   - inbound webhook secrets still in plain text on a pod with no vault key
 *     (`vaultKey:webhookSecrets`): a warning, one for the pod, not per row;
 *   - files that left their space and whose titles search still shows there
 *     (`closedFiles:search`): a warning.
 */

import type { BackupHealth } from "@synap/database";
import type { ConsoleReading } from "./console-reading.js";
import type { HostReadingsRead, HostResources } from "./host-readings.js";
import {
  EVENT_LOG_BYTES_LIMIT,
  EVENT_LOG_ROWS_LIMIT,
  EVENT_LOG_WARN_PCT,
  DISK_CRITICAL_DAYS_LEFT,
  DISK_CRITICAL_FREE_BYTES,
  DISK_DAYS_LEFT_HYSTERESIS,
  DISK_FORECAST_MIN_SPAN_MS,
  DISK_FREE_HYSTERESIS_BYTES,
  DISK_HISTORY_INTERVAL_MS,
  DISK_HISTORY_WINDOW_MS,
  DISK_WARN_DAYS_LEFT,
  DISK_WARN_FREE_BYTES,
  HYSTERESIS_POINTS,
  SAMPLES_TO_RAISE,
  STALE_AFTER_MS,
  type MetricThreshold,
  type ResourceAlertThresholds,
} from "./thresholds.js";

export type AlertLevel = "ok" | "warning" | "critical";
/** A reading's mark: an alert level, `unavailable`, or `neutral` (shown, not judged). */
export type ReadingMark = AlertLevel | "unavailable" | "neutral";

const RANK: Record<AlertLevel, number> = { ok: 0, warning: 1, critical: 2 };

export function worseLevel(a: AlertLevel, b: AlertLevel): AlertLevel {
  return RANK[a] >= RANK[b] ? a : b;
}

export function levelRank(level: AlertLevel): number {
  return RANK[level];
}

/** One alerting metric's durable state. */
export interface MetricAlertState {
  level: AlertLevel;
  /** When this episode left `ok`; null while ok. */
  since: string | null;
  /** Consecutive samples at or over the warn line (critical samples count). */
  overWarn: number;
  overCritical: number;
  /** The highest level already notified in this episode; null when none. */
  notified: Exclude<AlertLevel, "ok"> | null;
  /** The last value seen (null = unavailable). */
  value: number | null;
}

/** One point of a disk's growth history: its used bytes at a host sample. */
export interface DiskHistoryPoint {
  at: string;
  usedBytes: number;
}

export interface ResourceAlertState {
  version: 1;
  /** The host sample the host metrics last advanced on. */
  hostSampledAt: string | null;
  evaluatedAt: string | null;
  metrics: Record<string, MetricAlertState>;
  /**
   * Per disk label, its used bytes every DISK_HISTORY_INTERVAL_MS over the
   * last DISK_HISTORY_WINDOW_MS (at most ~57 points each): what the days-left
   * forecast reads. Absent in a blob written before it existed = no history.
   */
  diskHistory: Record<string, DiskHistoryPoint[]>;
}

export const RESOURCE_ALERT_STATE_SETTING = "resourceAlertState" as const;

export function emptyAlertState(): ResourceAlertState {
  return {
    version: 1,
    hostSampledAt: null,
    evaluatedAt: null,
    metrics: {},
    diskHistory: {},
  };
}

function isLevel(v: unknown): v is AlertLevel {
  return v === "ok" || v === "warning" || v === "critical";
}

function count(v: unknown): number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0;
}

/** The durable state from its stored blob; a malformed blob starts over. */
export function parseAlertState(raw: unknown): ResourceAlertState {
  const r =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (!r || r.version !== 1) return emptyAlertState();
  const metrics: Record<string, MetricAlertState> = {};
  const m =
    r.metrics && typeof r.metrics === "object"
      ? (r.metrics as Record<string, unknown>)
      : {};
  for (const [key, value] of Object.entries(m)) {
    const s =
      value && typeof value === "object"
        ? (value as Record<string, unknown>)
        : null;
    if (!s || !isLevel(s.level)) continue;
    metrics[key] = {
      level: s.level,
      since: typeof s.since === "string" ? s.since : null,
      overWarn: count(s.overWarn),
      overCritical: count(s.overCritical),
      notified:
        s.notified === "warning" || s.notified === "critical"
          ? s.notified
          : null,
      value:
        typeof s.value === "number" && Number.isFinite(s.value)
          ? s.value
          : null,
    };
  }
  const diskHistory: Record<string, DiskHistoryPoint[]> = {};
  const h =
    r.diskHistory && typeof r.diskHistory === "object"
      ? (r.diskHistory as Record<string, unknown>)
      : {};
  for (const [label, points] of Object.entries(h)) {
    if (!Array.isArray(points)) continue;
    const kept = points.flatMap((p): DiskHistoryPoint[] => {
      const o =
        p && typeof p === "object" ? (p as Record<string, unknown>) : null;
      return o &&
        typeof o.at === "string" &&
        !Number.isNaN(Date.parse(o.at)) &&
        typeof o.usedBytes === "number" &&
        Number.isFinite(o.usedBytes) &&
        o.usedBytes >= 0
        ? [{ at: o.at, usedBytes: o.usedBytes }]
        : [];
    });
    if (kept.length > 0) diskHistory[label] = kept;
  }
  return {
    version: 1,
    hostSampledAt: typeof r.hostSampledAt === "string" ? r.hostSampledAt : null,
    evaluatedAt: typeof r.evaluatedAt === "string" ? r.evaluatedAt : null,
    metrics,
    diskHistory,
  };
}

function freshMetric(): MetricAlertState {
  return {
    level: "ok",
    since: null,
    overWarn: 0,
    overCritical: 0,
    notified: null,
    value: null,
  };
}

/** How a sample compares to its thresholds, raising and holding. */
export interface SampleTest {
  overWarn: boolean;
  overCritical: boolean;
  /** Still inside the hysteresis band of each line (clears below it). */
  holdsWarn: boolean;
  holdsCritical: boolean;
}

export function percentTest(value: number, t: MetricThreshold): SampleTest {
  return {
    overWarn: value >= t.warn,
    overCritical: value >= t.critical,
    holdsWarn: value >= t.warn - HYSTERESIS_POINTS,
    holdsCritical: value >= t.critical - HYSTERESIS_POINTS,
  };
}

/**
 * A yes/no reading (search is not ready): every "down" sample counts toward
 * both lines, and the first "up" sample clears (no band to hover in).
 */
export function downTest(down: boolean): SampleTest {
  return {
    overWarn: down,
    overCritical: down,
    holdsWarn: down,
    holdsCritical: down,
  };
}

/**
 * A disk: its percentage; critical whenever under 5 GB is free and a warning
 * under 10 GB; and its forecast: a warning when it fills within 30 days at
 * its recent rate, critical within 7 (`daysLeft` null = no forecast).
 */
export function diskTest(
  usedPct: number,
  availBytes: number | null,
  t: MetricThreshold,
  daysLeft: number | null = null
): SampleTest {
  const p = percentTest(usedPct, t);
  const under = (floor: number) => availBytes !== null && availBytes < floor;
  const low = under(DISK_CRITICAL_FREE_BYTES);
  const holdsLow = under(DISK_CRITICAL_FREE_BYTES + DISK_FREE_HYSTERESIS_BYTES);
  const floor = under(DISK_WARN_FREE_BYTES);
  const holdsFloor = under(DISK_WARN_FREE_BYTES + DISK_FREE_HYSTERESIS_BYTES);
  const within = (days: number) => daysLeft !== null && daysLeft < days;
  return {
    overWarn: p.overWarn || low || floor || within(DISK_WARN_DAYS_LEFT),
    overCritical: p.overCritical || low || within(DISK_CRITICAL_DAYS_LEFT),
    holdsWarn:
      p.holdsWarn ||
      holdsLow ||
      holdsFloor ||
      within(DISK_WARN_DAYS_LEFT + DISK_DAYS_LEFT_HYSTERESIS),
    holdsCritical:
      p.holdsCritical ||
      holdsLow ||
      within(DISK_CRITICAL_DAYS_LEFT + DISK_DAYS_LEFT_HYSTERESIS),
  };
}

/**
 * A disk's history with one host sample added: a point is kept at most every
 * DISK_HISTORY_INTERVAL_MS, and points older than DISK_HISTORY_WINDOW_MS
 * before the sample are dropped. Pure; never mutates `points`.
 */
export function appendDiskHistory(
  points: readonly DiskHistoryPoint[],
  at: string,
  usedBytes: number | null
): DiskHistoryPoint[] {
  const t = Date.parse(at);
  const kept = points.filter(
    (p) => t - Date.parse(p.at) <= DISK_HISTORY_WINDOW_MS
  );
  const last = kept[kept.length - 1];
  if (
    usedBytes === null ||
    (last && t - Date.parse(last.at) < DISK_HISTORY_INTERVAL_MS)
  )
    return kept;
  return [...kept, { at, usedBytes }];
}

/** What a disk's history says about its future. */
export interface DiskForecast {
  /**
   * Bytes per day over the history, its steps left out (`diskSteps`);
   * negative = shrinking.
   */
  growthBytesPerDay: number;
  /** Days until full at that rate; null when the disk is not growing. */
  daysLeft: number | null;
  /** How many days the history spans. */
  historyDays: number;
}

/**
 * One step in a disk's history too big and too sudden to be growth: a
 * cleanup, a move to another disk, a restore. `bytes` < 0 = freed.
 */
export interface DiskStep {
  /** The reading after the step. */
  at: string;
  bytes: number;
}

/** A change under this is never a step (6 h of ordinary use can move this much). */
export const DISK_STEP_MIN_BYTES = 2 * 1024 ** 3;
/** A change this many times the history's median pace (bytes a day) over its interval is a step. */
export const DISK_STEP_PACE_FACTOR = 8;

function median(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * The history read interval by interval: the steps (a change over both
 * DISK_STEP_MIN_BYTES and DISK_STEP_PACE_FACTOR times the median pace for
 * its interval), and the growth a day over every other interval (their
 * change over their time). A one-off cleanup is then an event, never a
 * slope: fitted as a trend it read as "not filling, 13 GB less a day" for
 * two weeks (pod a6efaaf1, the 5 Dec 2026 move to the HDD volume).
 * `growthBytesPerDay` null when no interval is left to read.
 */
export function diskSteps(points: readonly DiskHistoryPoint[]): {
  steps: DiskStep[];
  growthBytesPerDay: number | null;
} {
  const intervals: { at: string; bytes: number; days: number }[] = [];
  for (let i = 1; i < points.length; i++) {
    const days =
      (Date.parse(points[i].at) - Date.parse(points[i - 1].at)) / 86_400_000;
    if (!(days > 0)) continue;
    intervals.push({
      at: points[i].at,
      bytes: points[i].usedBytes - points[i - 1].usedBytes,
      days,
    });
  }
  const pace = median(intervals.map((x) => Math.abs(x.bytes) / x.days));
  const steps: DiskStep[] = [];
  let bytes = 0;
  let days = 0;
  for (const x of intervals) {
    const limit = Math.max(
      DISK_STEP_MIN_BYTES,
      DISK_STEP_PACE_FACTOR * pace * x.days
    );
    if (Math.abs(x.bytes) > limit) {
      steps.push({ at: x.at, bytes: x.bytes });
    } else {
      bytes += x.bytes;
      days += x.days;
    }
  }
  return { steps, growthBytesPerDay: days > 0 ? bytes / days : null };
}

/**
 * The days-left forecast: free bytes over the growth a day the history
 * shows, its steps left out (`diskSteps`). Null (no forecast, never "fine")
 * when the history spans under DISK_FORECAST_MIN_SPAN_MS, the free space is
 * unknown, or no ordinary interval is left to read.
 */
export function diskForecast(
  points: readonly DiskHistoryPoint[],
  availBytes: number | null
): DiskForecast | null {
  if (availBytes === null || points.length < 3) return null;
  const span =
    (Date.parse(points[points.length - 1].at) - Date.parse(points[0].at)) /
    86_400_000;
  if (span * 86_400_000 < DISK_FORECAST_MIN_SPAN_MS) return null;
  const growth = diskSteps(points).growthBytesPerDay;
  if (growth === null) return null;
  return {
    growthBytesPerDay: Math.round(growth),
    daysLeft: growth > 0 ? availBytes / growth : null,
    historyDays: Math.round(span * 10) / 10,
  };
}

/**
 * One metric, one sample. `test` null = the value is unavailable this sample:
 * the streaks reset and the level is kept (an unknown is not a recovery).
 */
export function advanceMetric(
  prev: MetricAlertState | undefined,
  value: number | null,
  test: SampleTest | null,
  now: string
): MetricAlertState {
  const s = prev ?? freshMetric();
  if (value === null || test === null) {
    return { ...s, overWarn: 0, overCritical: 0, value: null };
  }
  const overWarn = test.overWarn ? s.overWarn + 1 : 0;
  const overCritical = test.overCritical ? s.overCritical + 1 : 0;
  const held: AlertLevel =
    s.level === "critical" && test.holdsCritical
      ? "critical"
      : s.level !== "ok" && test.holdsWarn
        ? "warning"
        : "ok";
  const raised: AlertLevel =
    overCritical >= SAMPLES_TO_RAISE
      ? "critical"
      : overWarn >= SAMPLES_TO_RAISE
        ? "warning"
        : "ok";
  const level = worseLevel(held, raised);
  return {
    level,
    since: level === "ok" ? null : s.level === "ok" ? now : s.since,
    overWarn,
    overCritical,
    notified: s.notified,
    value,
  };
}

/** Whether the host readings can be believed right now. */
export type HostReadingsState = "fresh" | "stale" | "unreadable" | "absent";

export function hostReadingsState(
  host: HostReadingsRead,
  now: Date
): HostReadingsState {
  if (host.read === "absent") return "absent";
  if (host.read === "unreadable") return "unreadable";
  const age = now.getTime() - Date.parse(host.resources.sampledAt);
  return age > STALE_AFTER_MS ? "stale" : "fresh";
}

/** The pod's own numbers, read by the backend itself. Null = unavailable. */
export interface PodOwnReadings {
  postgresConnections: { used: number; max: number } | null;
  databaseSizeBytes: number | null;
  /** Event-loop delay p99 over the rolling window (ms), from /health. */
  eventLoopP99Ms: number | null;
  backup: { status: BackupHealth; lastSuccessAt: string | null } | null;
  /**
   * The search engine's readiness (Typesense /health, `checkSearchReadiness`).
   * Null = this pod has no search engine to ask, or the read itself threw:
   * unavailable, never "ready". A failed /health read is `not_ready`.
   * `degraded` = the engine answers but REFUSED documents of the collections
   * in `rejected` at their last full reindex (`searchIndexRejected`, finding
   * 2d40acc3): search runs, and cannot hold those records.
   */
  search: {
    status: "ready" | "not_ready" | "degraded";
    error?: string;
    rejected?: Record<string, { rejected: number; error: string; at: string }>;
  } | null;
  /**
   * The console's own health (pod admin's `/api/health`, `console-reading.ts`
   * holds the mapping). Absent = not read (a caller that predates it): no
   * reading is drawn. `not_applicable` = this pod has no console: none drawn
   * either. `cannot_tell` and null (the read threw) are `unavailable`, never ok.
   */
  console?: ConsoleReading | null;
  /**
   * The TimescaleDB background jobs (`timescaledb_information.jobs` with their
   * stats). Absent = not read (a caller that predates it): the job alerts
   * are left as they are. Null = the read failed: kept as they are too (an
   * unknown is not a recovery). [] = no job (or no TimescaleDB).
   */
  timescaleJobs?: TimescaleJobReading[] | null;
  /**
   * The TimescaleDB extension: the version the database runs and the newest
   * the postgres image ships (`pg_available_extensions.default_version`).
   * Absent = not read; null = the read failed (both keep the alert as it
   * is); `installed: null` = this database has no TimescaleDB.
   */
  timescaleExtension?: {
    installed: string | null;
    available: string | null;
  } | null;
  /**
   * The scheduled pg-boss queues that failed since their last success (the
   * run ledger, 0532, joined to `pgboss.schedule`). Absent = not read; null =
   * the read failed (both keep the alerts as they are). A queue not listed
   * has not failed since its last success.
   */
  scheduledQueues?: ScheduledQueueReading[] | null;
  /**
   * Inbound webhook sources that still keep a plain signing secret because the
   * pod's vault has no server key (with a key, the boot move takes them, so
   * `plain` is 0). Absent = not read; null = the read failed (both keep the
   * alert as it is).
   */
  webhookSecrets?: { vaultKey: boolean; plain: number } | null;
  /**
   * Files that left their space (0595) and that search, though it answers, still
   * shows there after a quarter of an hour (`lateClosedFiles`). Absent = not
   * read; null = not known, or search does not answer (the alert stays as it is).
   */
  closedFiles?: number | null;
  /**
   * The event log's size: an estimated row count and its bytes (cheap reads,
   * never a count over `events`). Absent = not read; null = the read failed
   * (both keep the alert as it is).
   */
  eventLog?: { rows: number; bytes: number } | null;
}

/** One scheduled pg-boss queue that failed since its last success. */
export interface ScheduledQueueReading {
  queue: string;
  /** Its schedule's period (from its cron); null = could not be told. */
  periodMs: number | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
  lastError: string | null;
}

/**
 * Whether a scheduled queue is failing, on EVIDENCE only (the TimescaleDB
 * job rule): runs failed since its last success, and either it never
 * succeeded after JOB_FAILING_PERIODS runs, or it has had no success in
 * JOB_FAILING_PERIODS of its periods AND a run failed inside that window. A
 * queue that has not run, or that stopped running (no failure in the
 * window), is not failing.
 */
export function scheduledQueueFailing(
  q: ScheduledQueueReading,
  now: Date
): boolean {
  if (q.consecutiveFailures < 1 || q.lastFailureAt === null) return false;
  if (q.lastSuccessAt === null)
    return q.consecutiveFailures >= JOB_FAILING_PERIODS;
  const ok = Date.parse(q.lastSuccessAt);
  const failed = Date.parse(q.lastFailureAt);
  if (Number.isNaN(ok) || Number.isNaN(failed)) return false;
  if (q.periodMs === null || !(q.periodMs > 0)) return false;
  const window = JOB_FAILING_PERIODS * q.periodMs;
  return now.getTime() - ok > window && now.getTime() - failed <= window;
}

/** One TimescaleDB background job, as its stats say it. */
export interface TimescaleJobReading {
  jobId: number;
  /** `policy_compression`, `policy_retention`, … */
  proc: string;
  hypertable: string | null;
  /** Its schedule interval. */
  intervalMs: number;
  /** Its last successful finish; null = never. */
  lastSuccessAt: string | null;
  /** Its last run failed. */
  lastRunFailed: boolean;
  totalRuns: number;
  totalFailures: number;
  /** Its newest recorded error (`job_errors`, last 7 days); null = none. */
  lastError: string | null;
}

/** How many of its periods a job may go without a success, on evidence. */
export const JOB_FAILING_PERIODS = 3;

/**
 * Whether a job is failing, on EVIDENCE only: its last run failed, and it
 * has not succeeded in JOB_FAILING_PERIODS of its periods, or never after
 * that many runs. A job that has not run yet, or whose last run succeeded,
 * is not failing.
 */
export function timescaleJobFailing(
  job: TimescaleJobReading,
  now: Date
): boolean {
  if (!job.lastRunFailed) return false;
  if (job.lastSuccessAt === null) return job.totalRuns >= JOB_FAILING_PERIODS;
  const since = Date.parse(job.lastSuccessAt);
  if (Number.isNaN(since) || !(job.intervalMs > 0)) return false;
  return now.getTime() - since > JOB_FAILING_PERIODS * job.intervalMs;
}

/** Compares two dotted versions (`2.28.3` < `2.28.5`); non-numbers as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export const TIMESCALE_JOB_METRIC_PREFIX = "job:timescaledb:";
export const TIMESCALE_EXTENSION_METRIC = "extension:timescaledb";
export const SCHEDULED_QUEUE_METRIC_PREFIX = "job:queue:";
export const VAULT_KEY_METRIC = "vaultKey:webhookSecrets";
export const CLOSED_FILES_METRIC = "closedFiles:search";
export const EVENT_LOG_METRIC = "events:size";

/**
 * How full the event log is against the nearer of its two limits, in percent
 * (rows of 5 million, bytes of 3 GB: whichever is higher). Pure.
 */
export function eventLogUsedPct(log: { rows: number; bytes: number }): number {
  return Math.max(
    (log.rows / EVENT_LOG_ROWS_LIMIT) * 100,
    (log.bytes / EVENT_LOG_BYTES_LIMIT) * 100
  );
}

export type ReadingKind =
  | "readings"
  | "memory"
  | "swap"
  | "memoryPressure"
  | "disk"
  | "postgresConnections"
  | "cpuPressure"
  | "ioPressure"
  | "load"
  | "databaseSize"
  | "eventLoop"
  | "backup"
  | "search"
  | "console"
  | "scheduledJob"
  | "extension"
  | "vaultKey"
  | "closedFiles"
  | "eventLog";

export type ReadingUnit = "percent" | "bytes" | "ratio" | "ms" | "none";

export interface ResourceReading {
  /** Stable key: the alert metric key (`disk:data`) or the reading kind. */
  key: string;
  kind: ReadingKind;
  /** The disk's label (`data`, `docker`); absent elsewhere. */
  label?: string;
  value: number | null;
  unit: ReadingUnit;
  mark: ReadingMark;
  /** When an alert on it began (null when not alerting). */
  since: string | null;
  /** Whether a threshold judges it (and so whether it can raise an alert). */
  alerting: boolean;
  /** Reading-specific facts (bytes free, cores, backup status…). */
  detail: Record<string, unknown>;
}

export interface EvaluationInput {
  now: Date;
  host: HostReadingsRead;
  pod: PodOwnReadings;
  thresholds: ResourceAlertThresholds;
  previous: ResourceAlertState;
}

export interface Evaluation {
  state: ResourceAlertState;
  hostState: HostReadingsState;
  hostSampledAt: string | null;
  readings: ResourceReading[];
  /** The worst alert level across alerting metrics. */
  level: AlertLevel;
  /**
   * What the host actions would free (Docker build cache, unused release
   * images), from a FRESH sample only; null = unknown, never 0.
   */
  reclaimable: {
    buildCacheBytes: number | null;
    imagesReclaimableBytes: number | null;
    sampledAt: string | null;
  } | null;
}

const BACKUP_MARK: Record<BackupHealth, ReadingMark> = {
  ok: "ok",
  stale: "warning",
  failed: "critical",
  suspect: "critical",
  never: "unavailable",
};

/**
 * The backup's alert level. `never` = no backup run was ever recorded (no
 * backup configured on this pod): not an alert, so a pod without backups
 * never carries a permanent critical card.
 */
const BACKUP_LEVEL: Record<BackupHealth, AlertLevel> = {
  ok: "ok",
  stale: "warning",
  failed: "critical",
  suspect: "critical",
  never: "ok",
};

/**
 * A metric whose level was already JUDGED (a backup's status, a job's
 * stats): no streak and no hold. `level` null = unknown this time: the level
 * is kept (an unknown is not a recovery).
 */
export function judgedMetric(
  prev: MetricAlertState | undefined,
  level: AlertLevel | null,
  value: number | null,
  now: string
): MetricAlertState {
  const s = prev ?? freshMetric();
  if (level === null) return { ...s, overWarn: 0, overCritical: 0, value };
  return {
    ...s,
    level,
    since: level === "ok" ? null : s.level === "ok" ? now : s.since,
    overWarn: 0,
    overCritical: 0,
    value,
  };
}

function alertReading(
  key: string,
  kind: ReadingKind,
  s: MetricAlertState | undefined,
  value: number | null,
  unit: ReadingUnit,
  detail: Record<string, unknown> = {},
  label?: string
): ResourceReading {
  return {
    key,
    kind,
    ...(label ? { label } : {}),
    value,
    unit,
    mark: value === null ? "unavailable" : (s?.level ?? "ok"),
    since: s?.since ?? null,
    alerting: true,
    detail,
  };
}

function neutralReading(
  kind: ReadingKind,
  value: number | null,
  unit: ReadingUnit,
  detail: Record<string, unknown> = {}
): ResourceReading {
  return {
    key: kind,
    kind,
    value,
    unit,
    mark: value === null ? "unavailable" : "neutral",
    since: null,
    alerting: false,
    detail,
  };
}

/**
 * The search reading's mark: a DEGRADED index (the engine answers, refused
 * documents) is at least a warning, never "ok", whatever the engine-down
 * alert says. It raises no alert of its own: the reindex retries it.
 */
function searchReading(
  r: ResourceReading,
  search: PodOwnReadings["search"]
): ResourceReading {
  if (search?.status !== "degraded" || r.mark !== "ok") return r;
  return { ...r, mark: "warning" };
}

function consoleReading(
  c: Exclude<ConsoleReading, { state: "not_applicable" }> | null
): ResourceReading {
  const base = { key: "console", kind: "console" as const, since: null };
  if (c === null || c.state === "cannot_tell") {
    return {
      ...base,
      value: null,
      unit: "none",
      mark: "unavailable",
      alerting: false,
      detail: {
        state: "cannot_tell",
        ...(c ? { reason: c.reason } : { reason: "unreachable" }),
        ...(c?.status !== undefined ? { status: c.status } : {}),
      },
    };
  }
  return {
    ...base,
    value: c.renderLast60s,
    unit: "none",
    mark: c.state === "degraded" ? "warning" : "ok",
    alerting: false,
    detail: {
      state: c.state,
      renderLast60s: c.renderLast60s,
      lastDigest: c.lastDigest,
      lastAt: c.lastAt,
    },
  };
}

/** One evaluation. Pure: the caller persists `state` (the cron) or not (a read). */
export function evaluateResources(input: EvaluationInput): Evaluation {
  const { now, host, pod, thresholds, previous } = input;
  const nowIso = now.toISOString();
  const metrics: Record<string, MetricAlertState> = { ...previous.metrics };
  const diskHistory: Record<string, DiskHistoryPoint[]> = {
    ...previous.diskHistory,
  };
  const hostState = hostReadingsState(host, now);
  const res: HostResources | null = host.read === "ok" ? host.resources : null;

  // ── Readings stopped: its own warning, no hold (10 min IS the hold). ──
  const stopped = hostState === "stale" || hostState === "unreadable";
  const prevReadings = metrics.readings ?? freshMetric();
  metrics.readings = {
    ...prevReadings,
    level: stopped ? "warning" : "ok",
    since: stopped ? (prevReadings.since ?? nowIso) : null,
    overWarn: 0,
    overCritical: 0,
    value: null,
  };

  // ── Host metrics: only on a NEW, fresh sample. ──
  let hostSampledAt = previous.hostSampledAt;
  if (
    res &&
    hostState === "fresh" &&
    res.sampledAt !== previous.hostSampledAt
  ) {
    hostSampledAt = res.sampledAt;
    const mem = res.memory?.usedPct ?? null;
    metrics.memory = advanceMetric(
      metrics.memory,
      mem,
      mem === null ? null : percentTest(mem, thresholds.memory),
      nowIso
    );
    const swap = res.swap?.usedPct ?? null;
    metrics.swap = advanceMetric(
      metrics.swap,
      swap,
      swap === null ? null : percentTest(swap, thresholds.swap),
      nowIso
    );
    const psi = res.pressure.memory?.fullAvg60 ?? null;
    metrics.memoryPressure = advanceMetric(
      metrics.memoryPressure,
      psi,
      psi === null ? null : percentTest(psi, thresholds.memoryPressure),
      nowIso
    );
    const seen = new Set<string>();
    for (const d of res.disks) {
      const key = `disk:${d.label}`;
      seen.add(key);
      diskHistory[d.label] = appendDiskHistory(
        diskHistory[d.label] ?? [],
        res.sampledAt,
        d.usedBytes
      );
      const forecast = diskForecast(diskHistory[d.label], d.availBytes);
      metrics[key] = advanceMetric(
        metrics[key],
        d.usedPct,
        diskTest(
          d.usedPct,
          d.availBytes,
          thresholds.disk,
          forecast?.daysLeft ?? null
        ),
        nowIso
      );
    }
    // A label the host now lists as the same filesystem as a kept disk: its
    // alert is that disk's. Cleared once (the notice is dismissed), then gone.
    for (const label of res.mergedLabels) {
      const key = `disk:${label}`;
      seen.add(key);
      delete diskHistory[label];
      const m = metrics[key];
      if (!m) continue;
      if (m.level === "ok" && !m.notified) delete metrics[key];
      else metrics[key] = { ...freshMetric(), notified: m.notified };
    }
    // A disk the host stopped reporting: unavailable, its level kept.
    for (const key of Object.keys(metrics)) {
      if (key.startsWith("disk:") && !seen.has(key)) {
        metrics[key] = advanceMetric(metrics[key], null, null, nowIso);
      }
    }
    // Its history ages out like any other (no point is added).
    for (const label of Object.keys(diskHistory)) {
      if (seen.has(`disk:${label}`)) continue;
      const kept = appendDiskHistory(diskHistory[label], res.sampledAt, null);
      if (kept.length > 0) diskHistory[label] = kept;
      else delete diskHistory[label];
    }
  }

  // ── The pod's own numbers: every evaluation is a sample. ──
  const pg = pod.postgresConnections;
  const pgPct =
    pg && pg.max > 0 ? Math.round((pg.used / pg.max) * 1000) / 10 : null;
  metrics.postgresConnections = advanceMetric(
    metrics.postgresConnections,
    pgPct,
    pgPct === null ? null : percentTest(pgPct, thresholds.postgresConnections),
    nowIso
  );

  // ── Search: down for SAMPLES_TO_RAISE ticks in a row (~6 min) raises a
  // critical alert; `synap heal` has had time to restart it by then (a
  // readiness healthcheck, 3 min, then its 2-min tick), so an alert means it
  // did not, or could not (finding 31554d20: two silent days on 1-3 Dec 2026).
  const searchDown =
    pod.search === null ? null : pod.search.status === "not_ready" ? 1 : 0;
  metrics.search = advanceMetric(
    metrics.search,
    searchDown,
    searchDown === null ? null : downTest(searchDown === 1),
    nowIso
  );

  // ── Judged failures: the backup, TimescaleDB's jobs and its extension. ──
  const backupAge = pod.backup?.lastSuccessAt
    ? Math.max(0, now.getTime() - Date.parse(pod.backup.lastSuccessAt))
    : null;
  metrics.backup = judgedMetric(
    metrics.backup,
    pod.backup ? BACKUP_LEVEL[pod.backup.status] : null,
    backupAge,
    nowIso
  );
  const jobs = pod.timescaleJobs;
  const failingJobs: TimescaleJobReading[] = [];
  if (jobs) {
    const seen = new Set<string>();
    for (const job of jobs) {
      const key = `${TIMESCALE_JOB_METRIC_PREFIX}${job.jobId}`;
      seen.add(key);
      const failing = timescaleJobFailing(job, now);
      if (failing) failingJobs.push(job);
      // A job that never alerted keeps no state: only an episode is kept.
      if (!failing && !metrics[key]) continue;
      const lastOk = job.lastSuccessAt ? Date.parse(job.lastSuccessAt) : NaN;
      metrics[key] = judgedMetric(
        metrics[key],
        failing ? "warning" : "ok",
        Number.isNaN(lastOk) ? null : Math.max(0, now.getTime() - lastOk),
        nowIso
      );
    }
    // A job that is gone (deleted, or the extension dropped): cleared once
    // (its notice is dismissed), then forgotten.
    for (const key of Object.keys(metrics)) {
      if (!key.startsWith(TIMESCALE_JOB_METRIC_PREFIX) || seen.has(key))
        continue;
      const m = metrics[key]!;
      if (m.level === "ok" && !m.notified) delete metrics[key];
      else metrics[key] = judgedMetric(m, "ok", null, nowIso);
    }
  }
  // Unreadable (null) or not read: every job alert is kept as it was.
  const queues = pod.scheduledQueues;
  const failingQueues: ScheduledQueueReading[] = [];
  if (queues) {
    const seen = new Set<string>();
    for (const q of queues) {
      const key = `${SCHEDULED_QUEUE_METRIC_PREFIX}${q.queue}`;
      seen.add(key);
      const failing = scheduledQueueFailing(q, now);
      if (failing) failingQueues.push(q);
      if (!failing && !metrics[key]) continue;
      const lastOk = q.lastSuccessAt ? Date.parse(q.lastSuccessAt) : NaN;
      metrics[key] = judgedMetric(
        metrics[key],
        failing ? "warning" : "ok",
        Number.isNaN(lastOk) ? null : Math.max(0, now.getTime() - lastOk),
        nowIso
      );
    }
    // A queue no longer listed succeeded since (or lost its schedule):
    // cleared once, then forgotten.
    for (const key of Object.keys(metrics)) {
      if (!key.startsWith(SCHEDULED_QUEUE_METRIC_PREFIX) || seen.has(key))
        continue;
      const m = metrics[key]!;
      if (m.level === "ok" && !m.notified) delete metrics[key];
      else metrics[key] = judgedMetric(m, "ok", null, nowIso);
    }
  }
  const ext = pod.timescaleExtension;
  const extBehind =
    ext && ext.installed !== null && ext.available !== null
      ? compareVersions(ext.installed, ext.available) < 0
      : null;
  if (ext !== undefined) {
    // Known: no TimescaleDB here (ok), or both versions read. Unknown (the
    // read failed, or the image's version is missing) keeps the level.
    const level: AlertLevel | null =
      ext === null
        ? null
        : ext.installed === null
          ? "ok"
          : extBehind === null
            ? null
            : extBehind
              ? "warning"
              : "ok";
    // Only an episode keeps state: a pod that never lagged writes none.
    if (level === "warning" || metrics[TIMESCALE_EXTENSION_METRIC]) {
      metrics[TIMESCALE_EXTENSION_METRIC] = judgedMetric(
        metrics[TIMESCALE_EXTENSION_METRIC],
        level,
        null,
        nowIso
      );
    }
  }

  const vault = pod.webhookSecrets;
  if (vault !== undefined) {
    const level: AlertLevel | null =
      vault === null
        ? null
        : !vault.vaultKey && vault.plain > 0
          ? "warning"
          : "ok";
    // Only an episode keeps state, as for the extension.
    if (level === "warning" || metrics[VAULT_KEY_METRIC]) {
      metrics[VAULT_KEY_METRIC] = judgedMetric(
        metrics[VAULT_KEY_METRIC],
        level,
        vault?.plain ?? null,
        nowIso
      );
    }
  }

  const closedFiles = pod.closedFiles;
  // Only an episode keeps state, as above.
  if (closedFiles || metrics[CLOSED_FILES_METRIC]) {
    metrics[CLOSED_FILES_METRIC] = judgedMetric(
      metrics[CLOSED_FILES_METRIC],
      closedFiles == null ? null : closedFiles > 0 ? "warning" : "ok",
      closedFiles ?? null,
      nowIso
    );
  }

  const eventLog = pod.eventLog;
  const eventLogPct = eventLog ? eventLogUsedPct(eventLog) : null;
  if (eventLog !== undefined) {
    // Warning only. Once raised it holds until HYSTERESIS_POINTS below the
    // line; unreadable keeps the level; only an episode keeps state.
    const prevLevel = metrics[EVENT_LOG_METRIC]?.level ?? "ok";
    const level: AlertLevel | null =
      eventLogPct === null
        ? null
        : eventLogPct >= EVENT_LOG_WARN_PCT ||
            (prevLevel !== "ok" &&
              eventLogPct >= EVENT_LOG_WARN_PCT - HYSTERESIS_POINTS)
          ? "warning"
          : "ok";
    if (level === "warning" || metrics[EVENT_LOG_METRIC]) {
      metrics[EVENT_LOG_METRIC] = judgedMetric(
        metrics[EVENT_LOG_METRIC],
        level,
        eventLogPct === null ? null : Math.round(eventLogPct),
        nowIso
      );
    }
  }

  // ── The readings, each with its mark. ──
  const fresh = hostState === "fresh" ? res : null;
  const readings: ResourceReading[] = [];
  readings.push({
    key: "readings",
    kind: "readings",
    value: null,
    unit: "none",
    mark: hostState === "absent" ? "unavailable" : stopped ? "warning" : "ok",
    since: metrics.readings.since,
    alerting: true,
    detail: {
      state: hostState,
      sampledAt: res?.sampledAt ?? null,
      hostKind: res?.hostKind ?? null,
      ...(host.read === "unreadable" ? { error: host.error } : {}),
    },
  });
  readings.push(
    alertReading(
      "memory",
      "memory",
      metrics.memory,
      fresh?.memory?.usedPct ?? null,
      "percent",
      {
        totalBytes: fresh?.memory?.totalBytes ?? null,
        availableBytes: fresh?.memory?.availableBytes ?? null,
      }
    ),
    alertReading(
      "memoryPressure",
      "memoryPressure",
      metrics.memoryPressure,
      fresh?.pressure.memory?.fullAvg60 ?? null,
      "percent",
      { someAvg60: fresh?.pressure.memory?.someAvg60 ?? null }
    ),
    alertReading(
      "swap",
      "swap",
      metrics.swap,
      fresh?.swap?.usedPct ?? null,
      "percent",
      {
        totalBytes: fresh?.swap?.totalBytes ?? null,
      }
    )
  );
  const diskLabels = new Set<string>([
    ...(fresh?.disks.map((d) => d.label) ?? []),
    ...Object.keys(metrics)
      .filter((k) => k.startsWith("disk:") && metrics[k]?.level !== "ok")
      .map((k) => k.slice(5)),
  ]);
  for (const label of diskLabels) {
    const d = fresh?.disks.find((x) => x.label === label) ?? null;
    const forecast = d
      ? diskForecast(diskHistory[label] ?? [], d.availBytes)
      : null;
    readings.push(
      alertReading(
        `disk:${label}`,
        "disk",
        metrics[`disk:${label}`],
        d?.usedPct ?? null,
        "percent",
        {
          availBytes: d?.availBytes ?? null,
          totalBytes: d?.totalBytes ?? null,
          // What the history and the growth fit read (df's used): the
          // forecast's value (`forecast.ts`).
          usedBytes: d?.usedBytes ?? null,
          // Whole days (floor), null = not filling or no forecast yet.
          daysLeft:
            forecast?.daysLeft != null
              ? Math.max(0, Math.floor(forecast.daysLeft))
              : null,
          growthBytesPerDay: forecast?.growthBytesPerDay ?? null,
          historyDays: forecast?.historyDays ?? null,
        },
        label
      )
    );
  }
  readings.push(
    alertReading(
      "postgresConnections",
      "postgresConnections",
      metrics.postgresConnections,
      pgPct,
      "percent",
      { used: pg?.used ?? null, max: pg?.max ?? null }
    ),
    neutralReading(
      "cpuPressure",
      fresh?.pressure.cpu?.someAvg60 ?? null,
      "percent"
    ),
    neutralReading(
      "ioPressure",
      fresh?.pressure.io?.someAvg60 ?? null,
      "percent"
    ),
    neutralReading(
      "load",
      fresh?.load
        ? Math.round((fresh.load.avg1 / fresh.load.cores) * 100) / 100
        : null,
      "ratio",
      { avg1: fresh?.load?.avg1 ?? null, cores: fresh?.load?.cores ?? null }
    ),
    neutralReading("databaseSize", pod.databaseSizeBytes, "bytes"),
    neutralReading("eventLoop", pod.eventLoopP99Ms, "ms")
  );
  readings.push(
    searchReading(
      alertReading("search", "search", metrics.search, searchDown, "none", {
        status: pod.search?.status ?? null,
        ...(pod.search?.error ? { error: pod.search.error } : {}),
        ...(pod.search?.rejected ? { rejected: pod.search.rejected } : {}),
      }),
      pod.search
    )
  );
  // The console: judged, never alerting (no bell, no heal). A console that
  // fails renders is a warning; one that cannot be read is unavailable. A pod
  // without a console draws no row at all.
  const cons = pod.console;
  if (
    cons === null ||
    (cons !== undefined && cons.state !== "not_applicable")
  ) {
    readings.push(consoleReading(cons));
  }
  readings.push({
    key: "backup",
    kind: "backup",
    value: backupAge,
    unit: "ms",
    mark: pod.backup ? BACKUP_MARK[pod.backup.status] : "unavailable",
    since: metrics.backup.since,
    alerting: true,
    detail: {
      status: pod.backup?.status ?? null,
      lastSuccessAt: pod.backup?.lastSuccessAt ?? null,
    },
  });
  // A row per FAILING job only: a job that runs is not news on the page.
  for (const job of failingJobs) {
    const key = `${TIMESCALE_JOB_METRIC_PREFIX}${job.jobId}`;
    readings.push({
      key,
      kind: "scheduledJob",
      label: String(job.jobId),
      value: metrics[key]?.value ?? null,
      unit: "ms",
      mark: metrics[key]?.level ?? "warning",
      since: metrics[key]?.since ?? null,
      alerting: true,
      detail: {
        engine: "timescaledb",
        jobId: job.jobId,
        proc: job.proc,
        hypertable: job.hypertable,
        intervalMs: job.intervalMs,
        lastSuccessAt: job.lastSuccessAt,
        totalRuns: job.totalRuns,
        totalFailures: job.totalFailures,
        lastError: job.lastError,
      },
    });
  }
  for (const q of failingQueues) {
    const key = `${SCHEDULED_QUEUE_METRIC_PREFIX}${q.queue}`;
    readings.push({
      key,
      kind: "scheduledJob",
      label: q.queue,
      value: metrics[key]?.value ?? null,
      unit: "ms",
      mark: metrics[key]?.level ?? "warning",
      since: metrics[key]?.since ?? null,
      alerting: true,
      detail: {
        engine: "pg-boss",
        queue: q.queue,
        periodMs: q.periodMs,
        lastSuccessAt: q.lastSuccessAt,
        lastFailureAt: q.lastFailureAt,
        consecutiveFailures: q.consecutiveFailures,
        lastError: q.lastError,
      },
    });
  }
  if (ext && ext.installed !== null) {
    const m = metrics[TIMESCALE_EXTENSION_METRIC];
    readings.push({
      key: TIMESCALE_EXTENSION_METRIC,
      kind: "extension",
      label: "timescaledb",
      value: null,
      unit: "none",
      mark: extBehind === null ? "unavailable" : (m?.level ?? "ok"),
      since: m?.since ?? null,
      alerting: true,
      detail: {
        name: "timescaledb",
        installed: ext.installed,
        available: ext.available,
      },
    });
  }

  const eventLogState = metrics[EVENT_LOG_METRIC];
  if (eventLogState && eventLogState.level !== "ok") {
    readings.push({
      key: EVENT_LOG_METRIC,
      kind: "eventLog",
      value: eventLog?.bytes ?? null,
      unit: "bytes",
      mark: eventLogState.level,
      since: eventLogState.since,
      alerting: true,
      detail: {
        rows: eventLog?.rows ?? null,
        rowsLimit: EVENT_LOG_ROWS_LIMIT,
        bytesLimit: EVENT_LOG_BYTES_LIMIT,
        usedPct: eventLogPct === null ? null : Math.round(eventLogPct),
      },
    });
  }

  const vaultState = metrics[VAULT_KEY_METRIC];
  if (vaultState && vaultState.level !== "ok") {
    readings.push({
      key: VAULT_KEY_METRIC,
      kind: "vaultKey",
      value: null,
      unit: "none",
      mark: vaultState.level,
      since: vaultState.since,
      alerting: true,
      detail: { plain: vault?.plain ?? null },
    });
  }

  const filesState = metrics[CLOSED_FILES_METRIC];
  if (filesState && filesState.level !== "ok") {
    readings.push({
      key: CLOSED_FILES_METRIC,
      kind: "closedFiles",
      value: null,
      unit: "none",
      mark: filesState.level,
      since: filesState.since,
      alerting: true,
      detail: { files: closedFiles ?? null },
    });
  }

  const level = Object.values(metrics).reduce<AlertLevel>(
    (worst, m) => worseLevel(worst, m.level),
    "ok"
  );

  return {
    state: {
      version: 1,
      hostSampledAt,
      evaluatedAt: nowIso,
      metrics,
      diskHistory,
    },
    hostState,
    hostSampledAt: res?.sampledAt ?? null,
    readings,
    level,
    reclaimable: fresh?.docker
      ? {
          buildCacheBytes: fresh.docker.buildCacheBytes,
          imagesReclaimableBytes: fresh.docker.imagesReclaimableBytes,
          sampledAt: fresh.docker.sampledAt,
        }
      : null,
  };
}

// ── Notifications: once per metric and level, cleared when resolved. ──

export interface NotificationPlan {
  raise: Array<{
    metric: string;
    level: Exclude<AlertLevel, "ok">;
    value: number | null;
    since: string | null;
  }>;
  clear: string[];
  /** The state with `notified` advanced: persist it after sending. */
  state: ResourceAlertState;
}

/**
 * Which alerts to send and which to clear. An episode notifies once per
 * level it reaches (warning, then critical); going back down to warning
 * sends nothing; back to ok clears its notice and resets the episode.
 */
export function planNotifications(state: ResourceAlertState): NotificationPlan {
  const raise: NotificationPlan["raise"] = [];
  const clear: string[] = [];
  const metrics: Record<string, MetricAlertState> = {};
  for (const [key, m] of Object.entries(state.metrics)) {
    if (m.level === "ok") {
      if (m.notified) clear.push(key);
      metrics[key] = { ...m, notified: null };
      continue;
    }
    const already = m.notified ? RANK[m.notified] : 0;
    if (RANK[m.level] > already) {
      raise.push({
        metric: key,
        level: m.level,
        value: m.value,
        since: m.since,
      });
      metrics[key] = { ...m, notified: m.level };
    } else {
      metrics[key] = m;
    }
  }
  return { raise, clear, state: { ...state, metrics } };
}
